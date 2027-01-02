// Reminds the family to move money before a bill pulls, and learns due dates and paycheck amounts from the bank activity itself.
// Runs every morning after the bank sync. It only reads balances and sends notifications; it never moves money.
// No secrets to set: the notification keys are made on the first run and kept where only the server can read them.
// This function checks every caller itself, so the platform's own JWT check stays off for it.

const env = (name: string) => Deno.env.get(name) ?? '';
const URL_BASE = env('SUPABASE_URL');
const APP_ORIGIN = 'https://troyaddington.github.io';
const APP_URL = APP_ORIGIN + '/addington-app/';
const TIME_ZONE = 'America/Boise';

const cors = {
  'Access-Control-Allow-Origin': APP_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST',
};

class Fail extends Error {
  constructor(public code: string, public status = 400) { super(code); }
}

function serverKey(): string {
  try { const k = JSON.parse(env('SUPABASE_SECRET_KEYS')).default; if (k) return k; } catch { /* older projects have only the key below */ }
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

// deno-lint-ignore no-explicit-any
type Json = any;

async function db(path: string, method = 'GET', body?: unknown, prefer = 'return=representation'): Promise<Json> {
  const key = serverKey();
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', Prefer: prefer };
  if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
  const res = await fetch(URL_BASE + '/rest/v1/' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) { console.error('database', res.status, path.split('?')[0], (await res.json().catch(() => ({}))).code); throw new Fail('server', 500); }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function signedInMember(req: Request): Promise<string> {
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) throw new Fail('auth', 401);
  const res = await fetch(URL_BASE + '/auth/v1/user', { headers: { apikey: serverKey(), Authorization: auth } });
  if (res.status >= 500) throw new Fail('server', 503);
  const user = res.ok ? await res.json() : null;
  if (!user?.id) throw new Fail('auth', 401);
  if (!(await db('members?select=user_id&user_id=eq.' + encodeURIComponent(user.id))).length) throw new Fail('not_member', 403);
  return user.id;
}

const config = async () => (await db('server_config?select=*'))[0];

async function isDailyJob(req: Request): Promise<boolean> {
  const given = req.headers.get('x-cron-secret');
  if (!given) return false;
  if (given !== (await config())?.cron_secret) throw new Fail('auth', 401);
  return true;
}

// ---- Days and due dates. These follow bills.js in the app. ----

const utc = (day: string) => Date.parse(day + 'T00:00:00Z');
export const addDays = (day: string, n: number) => new Date(utc(day) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((utc(b) - utc(a)) / 864e5);
const cents = (n: unknown) => Math.round(Number(n || 0) * 100);
const cleanText = (t: unknown) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hasWords = (text: string, words: string) => !!words && (' ' + text).includes(' ' + words);

export function dueDates(b: Json, from: string, to: string): string[] {
  const out: string[] = [];
  if (b.frequency === 'every 2 weeks') {
    if (!b.anchor_date) return out;
    for (let d = addDays(b.anchor_date, Math.ceil(daysBetween(b.anchor_date, from) / 14) * 14); d <= to; d = addDays(d, 14)) out.push(d);
    return out;
  }
  const yearly = b.frequency === 'yearly';
  const dom = (!yearly && b.due_day) || (b.anchor_date && Number(b.anchor_date.slice(8)));
  if (!dom || (yearly && !b.anchor_date)) return out;
  const [y, m] = from.split('-').map(Number);
  for (let i = 0; ; i++) {
    const first = new Date(Date.UTC(y, m - 1 + i, 1));
    if (first.toISOString().slice(0, 10) > to) return out;
    if (yearly && first.getUTCMonth() + 1 !== Number(b.anchor_date.slice(5, 7))) continue;
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    const day = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(dom, last))).toISOString().slice(0, 10);
    if (day >= from && day <= to) out.push(day);
  }
}

// A bill pushed off in the app keeps the days it was pushed to under its due date. The last one is when it will be paid.
const movedTo = (row: Json, due: string): string => (row.pushed?.[due] ?? []).slice(-1)[0] ?? due;

// ---- Which charge belongs to which bill or subscription ----

const CYCLE: Record<string, number> = { monthly: 30, 'every 2 weeks': 14, yearly: 365 };

// Bills and subscriptions in one shape. `when` is what dueDates() needs.
function things(data: Json): Json[] {
  const bills = data.bills.map((b: Json) => ({ table: 'bills', row: b, name: b.name, words: cleanText(b.match_text || b.name), cents: cents(b.amount), when: b }));
  const subs = data.subs.filter((s: Json) => s.status === 'keep').map((s: Json) => ({ table: 'subscriptions', row: s, name: s.name, words: cleanText((s.match_text || s.name).replace(/\([^)]*\)/g, '')),
    cents: s.price === null ? 0 : cents(s.price), when: { frequency: s.frequency, anchor_date: s.renewal_date } }));
  return [...bills, ...subs].map((t) => ({ ...t, charges: [] }));
}

// One bank charge can hold several subscriptions, such as a combined Apple charge.
function chargeLines(t: Json) {
  const day = t.purchase_date ?? t.date;
  if (t.parts?.length) return t.parts.map((p: Json) => ({ day, account: t.account_id, cents: cents(p.amount), texts: [cleanText(p.name)], periods: 1 }));
  return [{ day, account: t.account_id, cents: cents(t.amount) / t.periods_covered, texts: [cleanText(t.merchant), cleanText(t.raw_merchant)], periods: t.periods_covered }];
}

// A payment the bank sent back did not pay the bill. The latest one still standing when the money came back is the one returned, so a retry after that counts.
function dropReturned(t: Json, transactions: Json[]) {
  const back = transactions.filter((x) => x.amount < 0).flatMap(chargeLines).filter((x: Json) => x.texts.some((text: string) => hasWords(text, t.words))).sort((a: Json, b: Json) => a.day < b.day ? -1 : 1);
  for (const x of back) {
    const hit = t.charges.filter((c: Json) => c.account === x.account && c.cents * c.periods === -x.cents * x.periods && c.day <= x.day && daysBetween(c.day, x.day) <= 30).pop();
    if (hit) { t.charges = t.charges.filter((c: Json) => c !== hit); t.returned = [...(t.returned ?? []), hit.day]; }
  }
}

export function matchCharges(data: Json): Json[] {
  const list = things(data);
  for (const c of data.transactions.filter((t: Json) => t.amount > 0).flatMap(chargeLines)) {
    const off = (t: Json) => Math.abs(t.cents - c.cents);
    // Two that share a name, like tuition and lunch, are told apart by price and then by account.
    // A shorter bank name, like "Claude" for "Claude Pro", counts only near the right price.
    const named = list.filter((t) => c.texts.some((x: string) => hasWords(x, t.words)));
    const hit = (named.length ? named : list.filter((t) => t.cents && off(t) <= t.cents / 4 && c.texts.some((x: string) => x.length >= 4 && t.words.startsWith(x + ' '))))
      .sort((a, b) => b.words.length - a.words.length || off(a) - off(b) || Number(b.row.account_id === c.account) - Number(a.row.account_id === c.account))[0];
    if (hit) hit.charges.push(c);
  }
  for (const t of list) {
    t.charges.sort((a: Json, b: Json) => a.day < b.day ? -1 : 1);
    if (t.table === 'bills') dropReturned(t, data.transactions);
    // A store we also shop at, like Walmart for Walmart+, has far more charges than one bill would. Then only the exact price counts.
    const span = t.charges.length ? daysBetween(t.charges[0].day, t.charges[t.charges.length - 1].day) : 0;
    if (t.charges.length > 2 * (span / CYCLE[t.when.frequency] + 1)) t.charges = t.charges.filter((c: Json) => c.cents === t.cents);
  }
  return list;
}

// ---- Learning due dates ----

// A missing date comes from the first charge. A date on file moves only after two charges in a row agree on a different day.
export function learn(list: Json[], today: string): Json[] {
  const out: Json[] = [];
  for (const t of list) {
    if (t.row.paid_ahead) continue; // Rent goes out early on purpose, so its charges do not show the due date.
    const cycle = CYCLE[t.when.frequency];
    const seen = t.charges.filter((c: Json) => c.day >= addDays(today, -cycle * 2 - 10) && c.day <= today && (!t.row.due_set_on || c.day > t.row.due_set_on)
      && (!t.cents || Math.abs(c.cents - t.cents) <= t.cents / 2));
    const last = seen[seen.length - 1];
    if (!last) continue;
    if (dueDates(t.when, addDays(today, -400), addDays(today, 400)).length) {
      const before = seen.filter((c: Json) => daysBetween(c.day, last.day) >= cycle * 0.6).pop();
      if (!before) continue;
      const off = (c: Json) => dueDates(t.when, addDays(c.day, -400), addDays(c.day, 400)).map((d) => movedTo(t.row, d) === d ? daysBetween(d, c.day) : Math.min(0, daysBetween(d, c.day))).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
      const a = off(before), b = off(last), apart = Math.abs(a - b), slack = cycle === 14 ? 2 : 4;
      // Paying late on purpose, when that is fine for this bill or it was pushed off, does not move its date.
      const onTime = (x: number) => x >= -slack && x <= Math.max(slack, t.row.can_wait_days ?? 0);
      if (onTime(a) || onTime(b) || Math.min(apart, Math.abs(cycle - apart)) > slack) continue;
    }
    const change = t.table === 'bills'
      ? t.when.frequency === 'monthly' ? { due_day: Number(last.day.slice(8)) } : { anchor_date: last.day }
      : { renewal_date: dueDates({ frequency: t.when.frequency, anchor_date: last.day }, addDays(last.day, 1), addDays(last.day, 400))[0] };
    out.push({ table: t.table, id: t.row.id, name: t.name, change: { ...change, ...(t.row.account_id ? {} : { account_id: last.account }), due_learned: last.day } });
  }
  return out;
}

// ---- Learning paycheck amounts ----

// What a paycheck really put in an account around one payday, in cents. Null when nothing has come in.
function deposit(data: Json, p: Json, s: Json, payday: string, after = '') {
  const words = cleanText(p.match_text);
  const came = data.transactions.filter((t: Json) => t.amount < 0 && t.account_id === s.account_id && t.date > after && Math.abs(daysBetween(t.date, payday)) <= 5 && (hasWords(cleanText(t.merchant), words) || hasWords(cleanText(t.raw_merchant), words)));
  return came.length ? { cents: came.reduce((n: number, t: Json) => n - cents(t.amount), 0), day: came.map((t: Json) => t.date).sort().pop() } : null;
}
const monthsLast = (payday: string) => addDays(payday, 14).slice(0, 7) !== payday.slice(0, 7);

// Two checks in a row that agree set the amount. When they vary, it is the middle of the last five, so one big or small check does not throw it off.
export function learnIncome(data: Json, today: string): Json[] {
  const out: Json[] = [];
  for (const p of data.paychecks) {
    if (!p.anchor_date || !cleanText(p.match_text)) continue;
    const paydays = dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, addDays(today, -160), addDays(today, 5));
    const came = (s: Json, days: string[]) => days.map((d) => deposit(data, p, s, d, s.amount_set_on ?? '')).filter(Boolean) as Json[];
    const usualNow: Record<string, number> = {}, extras = p.paycheck_splits.filter((s: Json) => s.month_end);
    // A change under a dollar is not worth making.
    const learned = (s: Json, amount: number, from: Json) => {
      if (Math.abs(amount - cents(s.amount)) < 100) return;
      out.push({ id: s.id, change: { amount: amount / 100, amount_learned: from.day } });
      if (!s.month_end) usualNow[s.account_id] = amount;
    };
    for (const s of p.paycheck_splits.filter((s: Json) => !s.month_end)) {
      usualNow[s.account_id] = cents(s.amount);
      // The month's last check has the extra in it, so it says nothing about the usual ones.
      const seen = came(s, extras.some((x: Json) => x.account_id === s.account_id) ? paydays.filter((d) => !monthsLast(d)) : paydays);
      if (seen.length < 2) continue;
      const [before, last] = seen.slice(-2), sorted = seen.slice(-5).map((c) => c.cents).sort((a, b) => a - b);
      learned(s, Math.abs(last.cents - before.cents) <= last.cents / 100 ? last.cents : sorted[Math.floor((sorted.length - 1) / 2)], last);
    }
    // The extra comes once a month. A smaller one counts right away, so bills are never planned on money that did not come. A bigger one has to come twice.
    for (const s of extras) {
      const seen = came(s, paydays.filter(monthsLast)).map((c) => ({ ...c, cents: Math.max(0, c.cents - (usualNow[s.account_id] ?? 0)) }));
      const last = seen[seen.length - 1], before = seen[seen.length - 2];
      if (last && last.cents < cents(s.amount)) learned(s, last.cents, last);
      else if (before && before.cents > cents(s.amount)) learned(s, Math.min(before.cents, last.cents), last);
    }
  }
  return out;
}

// ---- What is coming, and which account runs short ----

// Matches payments to due dates, so a bill paid early or late lands on the right one.
function paidDates(t: Json, dates: string[]) {
  const got: Record<string, number> = {};
  const full = (d: string) => d in got && got[d] >= t.cents / 2;
  for (const p of t.charges) {
    if (!dates.length) break;
    const off = (d: string) => Math.min(Math.abs(daysBetween(p.day, d)), Math.abs(daysBetween(p.day, movedTo(t.row, d))));
    let i = dates.reduce((best, d, n) => off(d) < off(dates[best]) ? n : best, 0);
    if (full(dates[i]) && p.cents >= t.cents / 2 && i < dates.length - 1 && dates[i] < p.day) i++;
    for (let n = 0; n < p.periods && i - n >= 0; n++) got[dates[i - n]] = (got[dates[i - n]] ?? 0) + p.cents;
  }
  return full;
}

function comingUp(data: Json, list: Json[], today: string, to: string) {
  const events: Json[] = [];
  for (const t of list) {
    if (!t.row.account_id || !t.cents) continue;
    const wide = dueDates(t.when, addDays(today, -95), addDays(to, 31)), paid = paidDates(t, wide);
    // One that is a few days late can still pull any day, and one that can wait is owed until it is paid.
    const waits = t.row.can_wait_days ?? 0, late = Math.max(t.table === 'bills' ? 4 : 0, waits);
    for (const d of wide) {
      const day = movedTo(t.row, d), limit = waits ? addDays(d, waits) : '';
      // One whose payment came back is known to be unpaid, so it stays owed longer.
      const known = day !== d || t.returned?.some((r: string) => Math.abs(daysBetween(r, d)) <= 14);
      if (paid(d) || day > to || day < addDays(today, known ? -14 : -late) || (d < today && t.table !== 'bills' && d < t.when.anchor_date)) continue;
      events.push({ waits: limit, name: t.name, day: day < today ? today : day, due: day, cents: -t.cents, account: t.row.account_id });
    }
  }
  for (const p of data.paychecks) {
    if (!p.anchor_date) continue;
    const splits = p.paycheck_splits.filter((s: Json) => !s.month_end), extras = p.paycheck_splits.filter((s: Json) => s.month_end);
    for (const day of dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, today, to)) {
      // An extra alone in its account comes on its own. Otherwise it is inside that account's deposit.
      for (const s of [...splits, ...(monthsLast(day) ? extras : [])]) {
        if (!cleanText(p.match_text) || !deposit(data, p, s, day)) events.push({ pay: true, day, cents: cents(s.amount), account: s.account_id });
      }
    }
  }
  return events.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : Number(!!b.pay) - Number(!!a.pay));
}

// Money sent between banks takes about 3 business days.
function businessDaysBefore(day: string, n: number) {
  while (n > 0) { day = addDays(day, -1); if (![0, 6].includes(new Date(utc(day)).getUTCDay())) n--; }
  return day;
}

export function findMoves(data: Json, list: Json[], today: string): Json[] {
  const paydays = data.paychecks.filter((p: Json) => p.anchor_date).flatMap((p: Json) => dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, addDays(today, 1), addDays(today, 14))).sort();
  // Look as far as the next payday, and always far enough ahead for a transfer between banks.
  const to = [addDays(paydays[0] ?? addDays(today, 14), -1), addDays(today, 7)].sort().pop()!;
  const events = comingUp(data, list, today, to);
  const accounts = data.accounts.filter((a: Json) => !a.duplicate_of && a.owner !== 'business' && ['checking', 'savings'].includes(a.type) && (a.balance_available ?? a.balance_current) !== null)
    .map((a: Json) => ({ ...a, now: cents(a.balance_available ?? a.balance_current), events: events.filter((e) => e.account === a.id) }));
  // The least an account holds from a day on.
  const lowest = (a: Json, from: string) => {
    let held = a.now, low = Infinity;
    for (const e of a.events) { if (e.day > from) low = Math.min(low, held); held += e.cents; }
    return Math.min(low, held);
  };
  const short = accounts.map((a: Json) => {
    let held = a.now, low = 0, first: Json = null;
    for (const e of a.events) { held += e.cents; if (held < 0 && !e.pay && !first) first = e; low = Math.min(low, held); }
    // The same again without the bills that can wait for the next payday.
    let kept = a.now, least = 0;
    for (const e of a.events) if (!paydays[0] || !e.waits || e.day >= paydays[0] || e.waits < paydays[0]) { kept += e.cents; least = Math.min(least, kept); }
    return first && { a, first, need: Math.ceil(-low / 500) * 500, must: Math.ceil(-least / 500) * 500, more: a.events.filter((e: Json) => !e.pay && e !== first && e.day >= first.day).length };
  }).filter(Boolean).sort((x: Json, y: Json) => x.first.day < y.first.day ? -1 : 1);
  const taken: Record<string, number> = {};
  return short.map(({ a, first, need, must, more }: Json) => {
    // Money set aside for something stays put, unless it is needed for that same thing.
    const options = accounts.filter((s: Json) => s.id !== a.id && (!s.set_aside_for || cleanText(s.set_aside_for) === cleanText(a.set_aside_for)) && !short.some((x: Json) => x.a.id === s.id)).map((s: Json) => {
      const near = s.plaid_item_id === a.plaid_item_id;
      const by = [near ? addDays(first.day, -1) : businessDaysBefore(first.day, 3), today].sort().pop()!;
      return { s, by, spare: Math.max(0, lowest(s, by) - (taken[s.id] ?? 0)) };
    }).sort((x: Json, y: Json) => Number(y.spare >= need) - Number(x.spare >= need) || y.spare - x.spare);
    const best = options[0]?.spare > 0 ? options[0] : null, by = best?.by ?? today;
    if (best) taken[best.s.id] = (taken[best.s.id] ?? 0) + Math.min(need, best.spare);
    return { account: a.id, to: accountName(a), from: best ? accountName(best.s) : '', need, must, spare: best?.spare ?? 0, by, bill: first.name, bill_cents: -first.cents, bill_day: first.due, more, until: to };
  });
}

function accountName(a: Json) {
  const name = a.name.replace(/\s+account$/i, ''), full = name.toLowerCase().startsWith(a.institution.toLowerCase()) ? name : a.institution + ' ' + name;
  return a.owner && a.owner !== 'joint' ? a.owner + '\'s ' + full : full;
}

const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: c % 100 ? 2 : 0 });
const dayText = (day: string) => new Date(utc(day)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function wording(m: Json, today: string) {
  const when = m.by <= today ? 'today' : 'by ' + dayText(m.by);
  const why = `${m.bill} takes ${money(m.bill_cents)} on ${dayText(m.bill_day)}` + (m.more ? `, and ${m.more} more ${m.more === 1 ? 'payment comes' : 'payments come'} out by ${dayText(m.until)}.` : '.');
  const source = !m.from ? 'No other account has money to spare.' : m.spare < m.need ? `${m.from} can spare only about ${money(Math.floor(m.spare / 100) * 100)}.` : '';
  // Autopay still tries on the usual day, so the full amount stays the main advice.
  const flex = m.must >= m.need ? '' : m.must ? `If money is tight, ${money(m.must)} is enough: the rest is for bills that can wait until payday.` : 'If money is tight, the bills that can wait could be paid after payday instead, but autopay will still try.';
  return { title: `Move ${money(m.need)} to ${m.to}`, body: [m.from ? `From ${m.from}, ${when}.` : `Needed ${when}.`, why, source, flex, 'Skip this if it is already on the way.'].filter(Boolean).join(' ') };
}

// Once the day before it has to go, and once more on the last day.
export const stage = (m: Json, today: string) => today >= m.by ? 'last' : today >= addDays(m.by, -1) ? 'first' : '';

// ---- Notifications ----

type Bytes = Uint8Array<ArrayBuffer>;
const bytes = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string): Bytes => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]): Bytes => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

export async function newKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  return { push_public: b64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), push_private: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)) };
}
async function pushKeys() {
  const now = await config();
  if (now.push_private) return now;
  // If two calls get here together, only the first one's keys are kept.
  await db('server_config?push_private=is.null', 'PATCH', await newKeys(), 'return=minimal');
  return await config();
}

async function hkdf(salt: Bytes, secret: Bytes, info: Bytes, length: number) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// Encrypts the text so only the phone can read it (RFC 8291).
export async function seal(device: Json, text: string): Promise<Bytes> {
  const theirs = unb64(device.p256dh), curve = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']) as CryptoKeyPair;
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, curve, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(unb64(device.auth), shared, join(bytes('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, bytes('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, bytes('Content-Encoding: nonce\0'), 12) }, key, join(bytes(text), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, new Uint8Array(data));
}

export async function signature(keys: Json, endpoint: string) {
  const part = (o: unknown) => b64(bytes(JSON.stringify(o)));
  const text = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: APP_URL });
  const key = await crypto.subtle.importKey('jwk', JSON.parse(keys.push_private), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return `vapid t=${text}.${b64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, bytes(text))))}, k=${keys.push_public}`;
}

// Sends to each phone and says how many took it. A phone that turned notifications off is forgotten.
async function send(devices: Json[], note: Json): Promise<number> {
  const keys = await pushKeys();
  const sent = await Promise.all(devices.map(async (d) => {
    try {
      const res = await fetch(d.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000), body: await seal(d, JSON.stringify(note)),
        headers: { Authorization: await signature(keys, d.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' } });
      if (res.status === 404 || res.status === 410) await db('push_devices?id=eq.' + d.id, 'DELETE');
      else if (!res.ok) console.error('push', res.status, new URL(d.endpoint).host);
      return res.ok;
    } catch (e) { console.error('push', e instanceof Error ? e.name : 'failed'); return false; }
  }));
  return sent.filter(Boolean).length;
}

// Only the phone makers' own notification services.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
function deviceRow(userId: string, s: Json) {
  let url: URL;
  try { url = new URL(s.endpoint); if (unb64(s.keys.p256dh).length !== 65 || unb64(s.keys.auth).length !== 16) throw 0; } catch { throw new Fail('bad_request'); }
  if (url.protocol !== 'https:' || url.port || !PUSH_HOSTS.test(url.hostname)) throw new Fail('bad_request');
  return { user_id: userId, endpoint: url.href, p256dh: s.keys.p256dh, auth: s.keys.auth };
}

// ---- What the app and the daily job ask for ----

async function load(today: string) {
  const [accounts, bills, subs, paychecks] = await Promise.all([db('accounts?select=*'), db('bills?select=*&active=is.true'), db('subscriptions?select=*'), db('paychecks?select=*,paycheck_splits(*)')]);
  const transactions: Json[] = [], counted = accounts.filter((a: Json) => !a.duplicate_of).map((a: Json) => a.id);
  for (let page = 0; ; page++) {
    const rows = await db(`transactions?select=date,purchase_date,amount,merchant,raw_merchant,account_id,periods_covered,parts&is_transfer=is.false&flag=eq.Normal&date=gte.${addDays(today, -800)}&order=date,id&limit=1000&offset=${page * 1000}`);
    transactions.push(...rows.filter((t: Json) => counted.includes(t.account_id)));
    if (rows.length < 1000) return { accounts, bills, subs, paychecks, transactions };
  }
}

async function run(today: string) {
  let data = await load(today);
  const learned = learn(matchCharges(data), today);
  for (const l of learned) await db(`${l.table}?id=eq.${l.id}`, 'PATCH', l.change, 'return=minimal');
  const income = learnIncome(data, today);
  for (const l of income) await db('paycheck_splits?id=eq.' + l.id, 'PATCH', l.change, 'return=minimal');
  if (learned.length || income.length) data = await load(today);
  const devices = await db('push_devices?select=*');
  const result = { learned: learned.length, income: income.length, sent: 0 };
  if (!devices.length) return result;
  const due = async (d: Json) => {
    const old = (await db(`reminders_sent?select=key&sent_at=gte.${addDays(today, -40)}`)).map((r: Json) => r.key);
    return findMoves(d, matchCharges(d), today).map((m) => ({ m, key: `${m.account}:${m.bill_day}:${stage(m, today)}` })).filter((x) => stage(x.m, today) && !old.includes(x.key));
  };
  if (!(await due(data)).length) return result;
  // Something looks short, so check against live balances before bothering anyone.
  const res = await fetch(URL_BASE + '/functions/v1/bank', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': (await config()).cron_secret }, body: '{"action":"balances"}' });
  if (!res.ok) console.error('balances', res.status);
  for (const { m, key } of await due(await load(today))) {
    const count = await send(devices, { ...wording(m, today), tag: m.account, open: 'bills' });
    // If no phone took it, the next run tries again.
    if (count) { await db('reminders_sent', 'POST', { key }, 'resolution=ignore-duplicates,return=minimal'); result.sent++; }
  }
  return result;
}

async function handle(req: Request): Promise<Json> {
  const body = await req.json().catch(() => ({}));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
  if (await isDailyJob(req)) {
    if (body.action !== 'run') throw new Fail('bad_request');
    return await run(today);
  }
  const userId = await signedInMember(req);
  switch (body.action) {
    case 'key': return { key: (await pushKeys()).push_public };
    case 'moves': { const data = await load(today); return { moves: findMoves(data, matchCharges(data), today).map((m) => ({ account: m.account, ...wording(m, today) })) }; }
    case 'on': await db('push_devices?on_conflict=endpoint', 'POST', deviceRow(userId, body.device), 'resolution=merge-duplicates,return=minimal'); return {};
    case 'off': await db('push_devices?endpoint=eq.' + encodeURIComponent(String(body.endpoint)) + '&user_id=eq.' + userId, 'DELETE'); return {};
    case 'test': {
      const mine = await db('push_devices?select=*&endpoint=eq.' + encodeURIComponent(String(body.endpoint)) + '&user_id=eq.' + userId);
      if (!mine.length || !await send(mine, { title: 'Reminders are on', body: 'This is how a reminder to move money will look.', tag: 'test', open: 'bills' })) throw new Fail('not_sent', 502);
      return {};
    }
    default: throw new Fail('bad_request');
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  let status = 200, out: Json;
  try { out = { ok: true, ...await handle(req) }; }
  catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    status = e instanceof Fail ? e.status : 500;
    out = { ok: false, error: e instanceof Fail ? e.code : 'server' };
  }
  return new Response(JSON.stringify(out), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
});
