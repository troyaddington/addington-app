// The only code that talks to Plaid. Runs on Supabase's servers; the app never sees Plaid keys or bank tokens.
// Secrets, set in the Supabase dashboard: PLAID_CLIENT_ID, PLAID_SANDBOX_SECRET, PLAID_PRODUCTION_SECRET, BANK_DATA_KEY.
// PLAID_ENV is "sandbox" (Plaid's fake bank) until it is set to "production".
// This function checks every caller itself, so the platform's own JWT check stays off for it.

const env = (name: string) => Deno.env.get(name) ?? '';
const URL_BASE = env('SUPABASE_URL');
const PLAID_ENV = env('PLAID_ENV') === 'production' ? 'production' : 'sandbox';
const APP_ORIGIN = 'https://troyaddington.github.io';
const BALANCE_MINUTES = 15;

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

async function db(path: string, method = 'GET', body?: unknown): Promise<Json> {
  const key = serverKey();
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
  const res = await fetch(URL_BASE + '/rest/v1/' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) { console.error('database', res.status, path.split('?')[0], (await res.json().catch(() => ({}))).code); throw new Fail('server', 500); }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function plaid(path: string, body: Record<string, unknown>): Promise<Json> {
  const secret = env(PLAID_ENV === 'production' ? 'PLAID_PRODUCTION_SECRET' : 'PLAID_SANDBOX_SECRET');
  if (!env('PLAID_CLIENT_ID') || !secret) throw new Fail('not_set_up', 503);
  const res = await fetch(`https://${PLAID_ENV}.plaid.com${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'PLAID-CLIENT-ID': env('PLAID_CLIENT_ID'), 'PLAID-SECRET': secret },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { console.error('plaid', path, out.error_code, out.request_id); throw new Fail(out.error_code || 'plaid_unavailable', 502); }
  return out;
}

// Bank tokens are encrypted with a key that is kept outside the database.
async function cryptoKey(): Promise<CryptoKey> {
  const secret = env('BANK_DATA_KEY');
  if (secret.length < 20) throw new Fail('not_set_up', 503);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function encrypt(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), new TextEncoder().encode(text));
  return toB64(iv) + '.' + toB64(new Uint8Array(data));
}
async function decrypt(stored: string): Promise<string> {
  const [iv, data] = stored.split('.').map(fromB64);
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await cryptoKey(), data)); }
  catch (e) { if (e instanceof Fail) throw e; throw new Fail('wrong_data_key', 500); }
}

async function signedInMember(req: Request): Promise<string> {
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) throw new Fail('auth', 401);
  const res = await fetch(URL_BASE + '/auth/v1/user', { headers: { apikey: serverKey(), Authorization: auth } });
  if (res.status >= 500) throw new Fail('server', 503);
  const user = res.ok ? await res.json() : null;
  if (!user?.id) throw new Fail('auth', 401);
  const rows = await db('members?select=user_id&user_id=eq.' + encodeURIComponent(user.id));
  if (!rows.length) throw new Fail('not_member', 403);
  return user.id;
}

async function isDailyJob(req: Request): Promise<boolean> {
  const given = req.headers.get('x-cron-secret');
  if (!given) return false;
  const [row] = await db('server_config?select=cron_secret');
  if (given !== row?.cron_secret) throw new Fail('auth', 401);
  return true;
}

const items = () => db(`plaid_items?select=*&env=eq.${PLAID_ENV}&order=created_at`);
const itemById = async (id: unknown) => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Fail('bad_request');
  const [item] = await db(`plaid_items?select=*&env=eq.${PLAID_ENV}&id=eq.${id}`);
  if (!item) throw new Fail('not_found', 404);
  return item;
};

async function linkToken(userId: string, itemId?: unknown) {
  const base = { user: { client_user_id: userId }, client_name: 'Addington Hub', language: 'en', country_codes: ['US'] };
  // With an item, Plaid repairs that connection instead of using up another one.
  const body = itemId
    ? { ...base, access_token: await decrypt((await itemById(itemId)).access_token_encrypted) }
    : { ...base, products: ['transactions'], transactions: { days_requested: 730 } };
  await cryptoKey(); // Refuse now, not after a connection has been used up.
  return { link_token: (await plaid('/link/token/create', body)).link_token };
}

async function exchange(publicToken: unknown, owner: unknown) {
  if (typeof publicToken !== 'string' || typeof owner !== 'string' || !owner || owner.length > 40) throw new Fail('bad_request');
  const { access_token, item_id } = await plaid('/item/public_token/exchange', { public_token: publicToken });
  // Save the token first: losing it would waste one of the ten connections.
  const [item] = await db('plaid_items', 'POST', { item_id, env: PLAID_ENV, owner, access_token_encrypted: await encrypt(access_token) });
  const info = (await plaid('/item/get', { access_token })).item;
  await db('plaid_items?id=eq.' + item.id, 'PATCH', { institution_id: info.institution_id, institution_name: info.institution_name });
  return { item: item.id };
}

const accountRow = (a: Json) => ({ account_id: a.account_id, persistent_id: a.persistent_account_id ?? null, name: a.name, last4: a.mask, type: a.subtype ?? a.type });

const balanceRow = (a: Json) => ({ account_id: a.account_id, available: a.balances.available, current: a.balances.current });

function transactionRow(t: Json) {
  const raw = t.original_description && t.original_description !== t.name ? t.original_description + ' | ' + t.name : t.name;
  return { id: t.transaction_id, pending_id: t.pending_transaction_id, account_id: t.account_id, date: t.date, amount: t.amount, raw,
    merchant: t.merchant_name || t.name, category: t.personal_finance_category?.detailed ?? null, pending: t.pending, purchase_date: t.authorized_date ?? null };
}

async function syncItem(item: Json) {
  const access_token = await decrypt(item.access_token_encrypted);
  if (!item.institution_id) {
    const info = (await plaid('/item/get', { access_token })).item;
    await db('plaid_items?id=eq.' + item.id, 'PATCH', { institution_id: info.institution_id, institution_name: info.institution_name });
  }
  const found = (await plaid('/accounts/get', { access_token })).accounts, accounts = found.map(accountRow);
  for (let attempt = 1; ; attempt++) {
    const changed = new Map<string, Json>();
    const removed = new Set<string>();
    let cursor = item.sync_cursor ?? undefined, page: Json;
    try {
      do {
        page = await plaid('/transactions/sync', { access_token, cursor, count: 500, options: { include_original_description: true } });
        for (const t of [...page.added, ...page.modified]) { changed.set(t.transaction_id, transactionRow(t)); removed.delete(t.transaction_id); }
        for (const t of page.removed) { removed.add(t.transaction_id); changed.delete(t.transaction_id); }
        cursor = page.next_cursor || undefined;
      } while (page.has_more);
    } catch (e) {
      // The bank's data changed between pages. Plaid says to start this round over.
      if (e instanceof Fail && e.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt < 3) continue;
      throw e;
    }
    await db('rpc/apply_bank_sync', 'POST', { p_item: item.id, p_accounts: accounts, p_transactions: [...changed.values()], p_removed: [...removed], p_cursor: cursor ?? null });
    await db('rpc/save_synced_balances', 'POST', { p_item: item.id, p_balances: found.map(balanceRow) });
    return { ready: page.transactions_update_status !== 'NOT_READY', changed: changed.size };
  }
}

// One bank failing never stops the others.
async function eachItem(list: Json[], work: (item: Json) => Promise<Json>) {
  return await Promise.all(list.map(async (item) => {
    try { return { item: item.id, ok: true, ...await work(item) }; }
    catch (e) {
      const code = e instanceof Fail ? e.code : 'server';
      if (!(e instanceof Fail)) console.error(e);
      await db('plaid_items?id=eq.' + item.id, 'PATCH', { last_error: code }).catch(() => {});
      return { item: item.id, ok: false, error: code };
    }
  }));
}

async function balances() {
  const cutoff = Date.now() - BALANCE_MINUTES * 60000;
  const due = (await items()).filter((i: Json) => !i.balances_at || Date.parse(i.balances_at) < cutoff);
  return { results: await eachItem(due, async (item) => {
    const out = await plaid('/accounts/balance/get', { access_token: await decrypt(item.access_token_encrypted) });
    await db('rpc/apply_bank_balances', 'POST', { p_item: item.id, p_balances: out.accounts.map(balanceRow) });
    return {};
  }) };
}

async function handle(req: Request): Promise<Json> {
  const body = await req.json().catch(() => ({}));
  if (await isDailyJob(req)) {
    // The reminders ask for live balances only when a bill looks short.
    if (body.action === 'balances') return await balances();
    if (body.action !== 'sync') throw new Fail('bad_request');
    return { results: await eachItem(await items(), syncItem) };
  }
  const userId = await signedInMember(req);
  switch (body.action) {
    case 'status':
      return { env: PLAID_ENV, items: (await items()).map((i: Json) => ({ id: i.id, institution: i.institution_name, owner: i.owner, last_synced_at: i.last_synced_at, last_error: i.last_error })) };
    case 'link_token': return await linkToken(userId, body.item);
    case 'exchange': return await exchange(body.public_token, body.owner);
    case 'sync': return { results: await eachItem(body.item ? [await itemById(body.item)] : await items(), syncItem) };
    case 'balances': return await balances();
    default: throw new Fail('bad_request');
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const reply = (status: number, out: Json) => new Response(JSON.stringify(out), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'bad_request' });
  try { return reply(200, { ok: true, ...await handle(req) }); }
  catch (e) {
    if (e instanceof Fail) return reply(e.status, { ok: false, error: e.code });
    console.error(e);
    return reply(500, { ok: false, error: 'server' });
  }
});
