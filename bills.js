// Bills and paydays: what is left after the bills due before payday, then the calendar of what is due, which account it pulls from, and what has been paid.
const DAYS_AHEAD = 35;
const DAYS_BACK = 14;

const addDays = (day, n) => { const d = localDay(day); d.setDate(d.getDate() + n); return dayKey(d); };
const daysBetween = (a, b) => Math.round((localDay(b) - localDay(a)) / 864e5);
const shortDay = s => localDay(s).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const cents = n => Math.round(Number(n || 0) * 100);
const dollars = c => money(c / 100);

// Every due date from one day through another. A due day of 31 falls on the last day of a shorter month.
function dueDates(b, from, to) {
  const out = [];
  if (b.frequency === 'every 2 weeks') {
    if (!b.anchor_date) return out;
    for (let d = addDays(b.anchor_date, Math.ceil(daysBetween(b.anchor_date, from) / 14) * 14); d <= to; d = addDays(d, 14)) out.push(d);
    return out;
  }
  const yearly = b.frequency === 'yearly';
  const dom = !yearly && b.due_day || (b.anchor_date && Number(b.anchor_date.slice(8)));
  if (!dom || (yearly && !b.anchor_date)) return out;
  const [y, m] = from.split('-').map(Number);
  for (let i = 0; ; i++) {
    const first = new Date(y, m - 1 + i, 1, 12);
    if (dayKey(first) > to) return out;
    if (yearly && first.getMonth() + 1 !== Number(b.anchor_date.slice(5, 7))) continue;
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const day = dayKey(new Date(first.getFullYear(), first.getMonth(), Math.min(dom, last), 12));
    if (day >= from && day <= to) out.push(day);
  }
}

// A bill can be pushed to a later day, more than once. Each due date keeps the days it was pushed to, and the last one counts.
const pushesOf = (x, due) => (x.pushed || {})[due] || [];
const movedTo = (x, due) => pushesOf(x, due).slice(-1)[0] || due;

// The due date a payment belongs to. One that was pushed off can be paid near its new day, or near the old one if autopay took it anyway.
function dueFor(b, dates, date) {
  const off = d => Math.min(Math.abs(daysBetween(date, d)), Math.abs(daysBetween(date, movedTo(b, d))));
  return dates.reduce((best, d, n) => off(d) < off(dates[best]) ? n : best, 0);
}

// Matches payments to due dates, so rent paid a week early or a bill paid late lands on the right month.
function paidDates(b, payments, dates) {
  const got = {};
  const full = day => cents(b.amount) > 0 ? (got[day] ? got[day].cents : 0) >= cents(b.amount) / 2 : !!got[day];
  // Money the bank sent back did not pay anything.
  payments.filter(p => !p.returned_on).sort((x, y) => x.date < y.date ? -1 : 1).forEach(p => {
    if (!dates.length) return;
    let i = dueFor(b, dates, p.date);
    const each = cents(p.amount) / p.periods_covered;
    // This one is already paid, so a second full payment is for the next.
    if (full(dates[i]) && each >= cents(b.amount) / 2 && i < dates.length - 1 && dates[i] < p.date) i++;
    for (let n = 0; n < p.periods_covered && i - n >= 0; n++) {
      const g = got[dates[i - n]] = got[dates[i - n]] || { cents: 0 };
      g.cents += each; g.date = p.date;
    }
  });
  return day => full(day) ? got[day].date : '';
}

// What one payday puts in each account: what really came in, or what is expected until then.
function paydayLines(p, day, payments) {
  const usual = p.paycheck_splits.filter(s => !s.month_end);
  // The month's last paycheck is the one whose next falls in another month. Its extra is part of the same deposit, so it joins that account's line.
  const extras = addDays(day, 14).slice(0, 7) !== day.slice(0, 7) ? p.paycheck_splits.filter(s => s.month_end && Number(s.amount)) : [];
  const joins = x => usual.find(s => s.account_id === x.account_id);
  return [...usual, ...extras.filter(x => !joins(x))].map(split => {
    const came = payments.filter(d => d.source_id === split.id && Math.abs(daysBetween(d.date, day)) <= 5);
    const inside = split.month_end ? [] : extras.filter(x => joins(x) === split);
    return { split, extras: inside, paidOn: came.map(d => d.date).sort()[0] || '', cents: (came.length ? came : [split, ...inside]).reduce((n, x) => n + cents(x.amount), 0) };
  });
}

// Everything on the calendar, in order.
function buildSchedule(data, today) {
  const from = addDays(today, -DAYS_BACK), to = addDays(today, DAYS_AHEAD);
  const seen = {};
  data.payments.forEach(p => (seen[p.source_id] = seen[p.source_id] || []).push(p));
  const events = [], undated = [];

  data.bills.forEach(b => {
    const wide = dueDates(b, addDays(today, -95), addDays(to, 31));
    // An item without a due day belongs only to the plan.
    if (!wide.length) return;
    const paid = paidDates(b, seen[b.id] || [], wide), back = (seen[b.id] || []).filter(p => p.returned_on).map(p => ({ due: wide[dueFor(b, wide, p.date)], on: p.returned_on }));
    wide.forEach(due => {
      const paidOn = paid(due), day = paidOn ? due : movedTo(b, due);
      if (day < from || day > to) return;
      // Without its bank wording the app can't tell whether a past bill was paid, so it only looks ahead.
      if (day < today && (paidOn || !b.match_text || day < b.anchor_date)) return;
      events.push({ kind: 'bill', bill: b, name: b.name, due, pushes: pushesOf(b, due), returned: paidOn ? '' : back.filter(x => x.due === due).map(x => x.on).sort().pop() || '', day, cents: cents(b.amount), account: b.account_id, paidOn, missed: day < today });
    });
  });

  data.subs.forEach(s => {
    if (s.status !== 'keep' || s.price === null) return;
    if (!s.renewal_date) { undated.push(s.name); return; }
    // One that can be paid late is still owed after its date, until its charge shows up.
    const wait = s.can_wait_days || 0, wide = dueDates({ frequency: s.frequency, anchor_date: s.renewal_date }, addDays(today, -95), addDays(to, 31)), paid = wait || Object.keys(s.pushed || {}).length ? paidDates({ amount: s.price, pushed: s.pushed }, seen[s.id] || [], wide) : () => '';
    wide.filter(d => d >= s.renewal_date).forEach(due => {
      const paidOn = paid(due), day = paidOn ? due : movedTo(s, due);
      if (day > to || (day < today && (day === due ? due < addDays(today, -wait) : day < from))) return;
      if (day < today && paidOn) return;
      events.push({ kind: 'sub', sub: s, name: s.name, due, pushes: pushesOf(s, due), day, cents: cents(s.price), account: s.account_id, paidOn, missed: day < today });
    });
  });

  data.paychecks.forEach(p => dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, addDays(today, -4), to).forEach(day => paydayLines(p, day, data.payments).forEach(l => {
    if (day < today && l.paidOn) return;
    const added = l.paidOn ? '' : l.extras.map(x => 'includes ' + money(x.amount) + ' for ' + ((byId(data.cats || [], x.category_id) || {}).name || 'the month\'s last check')).join(', ');
    events.push({ kind: 'pay', pay: p, split: l.split, name: p.who + '\'s paycheck', day, cents: l.cents, account: l.split.account_id, paidOn: l.paidOn, missed: day < today, added });
  })));

  events.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (b.kind === 'pay') - (a.kind === 'pay') || b.cents - a.cents);
  return { events, undated };
}

// A bill this many days late can still pull, so its money is still spoken for.
const LATE_DAYS = 4;

// How late a bill or subscription can be paid with no trouble, and the last day for one on the calendar.
const waitDays = e => (e.bill || e.sub || {}).can_wait_days || 0;
const waitsUntil = e => addDays(e.due, waitDays(e));
const waitPick = v => pickList(String(v.can_wait_days || 0), [['0', 'No, pay it on time'], ['7', 'Yes, about a week'], ['14', 'Yes, up to 2 weeks']]);
const waitField = pick => field('Can it be late?', pick, 'For when money is tight. Autopay still charges on its usual day.');

// The money on hand and the bills that come out of it before the next payday. Paychecks count only once they are in the bank.
// Money set aside for something is not ours to spend, so it counts only toward the bills that pull from it.
function untilPayday(data, events, today) {
  const next = events.find(e => e.kind === 'pay' && e.day > today && !e.paidOn), to = next ? next.day : addDays(today, 14);
  const due = events.filter(e => e.kind !== 'pay' && !e.paidOn && (e.day >= addDays(today, -LATE_DAYS) || waitsUntil(e) >= today || e.pushes.length || e.returned) && e.day < to);
  // Pushed off from before this payday, so the next paycheck pays them.
  const pushed = events.filter(e => e.kind !== 'pay' && !e.paidOn && e.pushes.length && e.day >= to && (e.pushes[e.pushes.length - 2] || e.due) < to);
  const cash = data.accounts.filter(a => !a.duplicate_of && a.owner !== 'business' && ['checking', 'savings'].includes(a.type)).map(a => {
    const held = a.balance_available === null ? a.balance_current : a.balance_available;
    const bills = sumOf(due.filter(e => e.account === a.id), e => e.cents);
    return { a, known: held !== null, now: cents(held), bills, left: cents(held) - bills };
  });
  const free = cash.filter(c => !c.a.set_aside_for), aside = cash.filter(c => c.a.set_aside_for);
  const have = sumOf(free, c => c.now);
  // A bill with no account chosen still has to be paid, and so does any part the set-aside money does not cover.
  const owed = sumOf(free, c => c.bills) + sumOf(due.filter(e => !e.account), e => e.cents) + sumOf(aside.filter(c => c.known), c => Math.max(0, -c.left));
  const covered = sumOf(aside.filter(c => c.known), c => Math.min(c.bills, Math.max(0, c.now)));
  // These are still owed. They could only come out of the next paycheck instead.
  const wait = due.filter(e => waitDays(e) && waitsUntil(e) >= to), must = due.filter(e => !wait.includes(e));
  const canWait = sumOf(wait.filter(e => !e.account || free.some(c => c.a.id === e.account)), e => e.cents);
  return { next: afterPayday(data, events, to, sumOf(free, c => c.left), aside), payday: next ? to : '', to, due, must, wait, canWait, pushed, free, aside, have, owed, covered, left: have - owed, payToday: events.some(e => e.kind === 'pay' && e.day === today && !e.paidOn),
    asOf: cash.map(c => c.a.balance_at).filter(Boolean).sort()[0] || '' };
}

// What the paycheck on the next payday leaves once it has paid its own bills, with the ones pushed onto it. Cash left from before is not counted, because it can be spent by then.
function afterPayday(data, events, day, left, aside) {
  const later = events.find(e => e.kind === 'pay' && e.day > day), to = later ? later.day : addDays(day, 14);
  const inside = events.filter(e => e.day >= day && e.day < to && !e.paidOn), pay = inside.filter(e => e.kind === 'pay'), bills = inside.filter(e => e.kind !== 'pay');
  const held = id => aside.some(c => c.a.id === id), total = (list, id) => sumOf(list.filter(e => e.account === id), e => e.cents);
  // Set-aside accounts pay their own bills, and only what they can't cover comes out of the rest.
  const gap = sumOf(aside, c => Math.max(0, total(bills, c.a.id) - total(pay, c.a.id) - Math.max(0, c.left)));
  return { to, left: Math.min(0, left) + sumOf(pay.filter(e => !held(e.account)), e => e.cents) - sumOf(bills.filter(e => !held(e.account)), e => e.cents) - gap };
}

// The same card on top of Budget and of Bills: the cash that can be spent until payday.
function cashHero(u, need, ...more) {
  const days = daysBetween(dayKey(new Date()), u.to), short = u.left < 0, pushed = sumOf(u.pushed, e => e.cents), until = u.payday ? 'payday, ' + shortDay(u.payday) : shortDay(u.to);
  const say = t => t ? el('p', { textContent: t, style: 'margin-top:12px' }) : '';
  return el('section', { className: 'hero' + (short ? ' over' : '') }, el('p', { textContent: short ? 'Short before ' + until : 'You can spend' }), el('h2', { className: 'num', textContent: dollars(Math.abs(u.left)) }),
    el('p', { textContent: short ? 'more is due than you have' : 'until ' + until + (days > 7 ? ', about ' + whole(Math.floor(u.left * 7 / days / 100)) + ' a week' : days === 1 ? ' (tomorrow)' : ''), style: 'margin-bottom:12px' }),
    el('div', { className: 'two num' }, el('div', {}, el('b', { textContent: dollars(u.have) }), el('p', { textContent: 'you have' })), el('div', {}, el('b', { textContent: dollars(u.owed) }), el('p', { textContent: 'bills due by then' }))),
    say(pushed && u.next.left >= Math.max(0, need) && 'The ' + dollars(pushed) + ' you pushed comes out of the next pay, which has ' + dollars(u.next.left) + ' left after its bills.'), ...more.map(say));
}

// Only when pushed bills would leave the next pay period short. `need` is the everyday plan for that period.
function pushWarning(u, need) {
  const pushed = sumOf(u.pushed, e => e.cents), { left, to } = u.next;
  if (!pushed || left >= need) return '';
  return el('div', { className: 'list pad stop', role: 'status' }, el('b', { textContent: 'The next pay would run short' }), el('p', { textContent: left < 0 ? 'With the ' + dollars(pushed) + ' you pushed, its bills are ' + dollars(-left) + ' more than the pay coming in.'
    : 'With the ' + dollars(pushed) + ' you pushed, it has ' + dollars(left) + ' left after bills until ' + shortDay(to) + '. Your everyday plan for those days is ' + whole(need / 100) + '.' }));
}

async function loadBills() {
  const [accounts, bills, subs, paychecks, payments, cats, members] = await Promise.all([
    budgetApi('accounts?select=id,name,last4,type,owner,duplicate_of,set_aside_for,balance_available,balance_current,balance_at&order=created_at,name'),
    budgetApi('bills?select=*&active=is.true&order=name'),
    budgetApi('subscriptions?select=*&order=name'),
    budgetApi('paychecks?select=*,paycheck_splits(*)'),
    budgetApi('schedule_payments?select=*'),
    budgetApi('budget_categories?select=*&order=sort_order,name'),
    budgetApi('members?select=name&order=name')
  ]);
  return { accounts, bills, subs, paychecks, payments, cats, members };
}

const acctText = a => a ? a.name + (a.last4 ? ' ••' + a.last4 : '') : '';

// Balances older than this are asked for again when Bills opens.
const FRESH_MINUTES = 60;

// Gets new charges and balances, and says whether every bank answered. New charges come first, so a bill that was just paid is not also counted as due.
async function refreshBanks() {
  let ok = true;
  try {
    for (const action of ['sync', 'balances']) ok = (await bankApi(action)).results.every(x => x.ok) && ok;
  } catch (e) {
    if (e.message === 'auth') throw e;
    ok = false;
  }
  return ok;
}

async function billsCalendar(notice) {
  budgetGo('Bills & paydays', showHome, 'bills');
  const msg = savedNote(notice);
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(msg, err, box);
  const show = async () => {
    const data = await loadBills();
    if (!box.isConnected) return '';
    const at = window.scrollY, asOf = renderBills(box, data, refresh);
    window.scrollTo(0, at);
    return asOf;
  };
  const refresh = async () => {
    err.textContent = '';
    const label = box.querySelector('.fresh');
    if (label) { label.disabled = true; label.textContent = 'Updating…'; }
    let bad = false;
    try { bad = !await refreshBanks(); } catch (e) { if (box.isConnected) budgetFailed(e, err); return; }
    if (!box.isConnected) return;
    try { await show(); } catch (e) { if (box.isConnected) budgetFailed(e, err); return; }
    if (bad && box.isConnected) err.textContent = 'Not every bank could be updated, so some balances may be older. Bank accounts, under More, shows which one.';
  };
  try {
    const asOf = await show();
    if (box.isConnected && asOf && Date.now() - new Date(asOf) > FRESH_MINUTES * 60000) refresh();
  } catch (e) {
    if (!box.isConnected) return;
    box.replaceChildren();
    budgetFailed(e, err);
  }
}

function accountLeft(c) {
  const short = c.left < 0;
  return row({ title: acctText(c.a), icon: 'bank', tone: short ? 'red' : '', small: [c.a.set_aside_for && 'Set aside for ' + c.a.set_aside_for + ', not counted', !c.known ? 'No balance yet' : dollars(c.now) + ' now' + (c.bills ? ', ' + dollars(c.bills) + ' in bills' : ', no bills')],
    right: c.known ? dollars(Math.abs(c.left)) : '', rightSmall: !c.known ? '' : short ? 'short' : c.a.set_aside_for ? 'set aside' : 'left' });
}

// Returns when the oldest balance on the screen is from.
function renderBills(box, data, refresh) {
  const today = dayKey(new Date());
  const s = buildSchedule(data, today), u = untilPayday(data, s.events, today);
  const moves = el('div', {}), nodes = [];
  nodes.push(cashHero(u, 0, u.canWait && dollars(u.canWait) + ' of the bills due can wait until ' + (u.payday ? 'payday' : 'later') + '.', u.covered && 'Set-aside money covers another ' + dollars(u.covered) + ' in bills.'), pushWarning(u, 0));
  nodes.push(pushRow(u, billsCalendar), moves);
  const fresh = linkBtn('Refresh', refresh);
  fresh.classList.add('fresh');
  if (u.free.length + u.aside.length) nodes.push(group('What you have', [...u.free, ...u.aside].map(accountLeft), fresh, 'Balances from ' + agoText(u.asOf) + '.' + (u.payToday ? ' Today\'s paycheck is not in the bank yet, so it is not counted.' : '')));
  // The bills still to pay come first, then the ones already paid early.
  const paid = s.events.filter(e => e.kind !== 'pay' && !e.missed && e.paidOn && e.day < u.to);
  const total = list => el('b', { className: 'num', textContent: dollars(sumOf(list, e => e.cents)) }), lines = list => list.map(e => eventRow(e, data, 'dated'));
  const when = u.payday ? 'before payday' : 'in the next 2 weeks';
  nodes.push(group((u.wait.length ? 'Must be paid ' : 'Due ') + when, lines([...u.must, ...paid]), u.must.length ? total(u.must) : '', u.must.length ? '' : u.wait.length ? 'Nothing has to be paid by then.' : 'Nothing left to pay.'));
  if (u.wait.length) nodes.push(group('Can wait', lines(u.wait), total(u.wait), 'Still owed, so still counted as due. Autopay will try on the usual day unless you change it.'));
  nodes.push(el('div', { className: 'rowbtns', style: 'margin-top:16px' }, button('soft', 'Add a bill', () => billForm(null, data)), button('soft', 'Paychecks', () => paychecks(billsCalendar))));

  const late = s.events.filter(e => e.missed && !u.due.includes(e));
  if (late.length) nodes.push(group('Not seen yet', late.map(e => eventRow(e, data)), '', 'The date has passed and the bank has not shown these.'));
  const after = s.events.filter(e => !e.missed && e.day >= u.to);
  if (after.length) nodes.push(el('h2', { className: 'alltx', textContent: u.payday ? 'Payday and after' : 'Later' }));
  let last = '', list = null;
  after.forEach(e => {
    if (e.day !== last) { last = e.day; list = listOf([]); nodes.push(el('p', { className: 'day', textContent: fmtDay(e.day) }), list); }
    list.append(eventRow(e, data));
  });
  if (s.undated.length) nodes.push(el('p', { className: 'filenote', textContent: 'No due date yet: ' + s.undated.join(', ') + '. Each gets a date when its first charge comes in.' }));
  box.replaceChildren(...nodes);
  movesCard(moves);
  return u.asOf;
}

const learnedNote = x => x.due_learned ? 'Date learned from the ' + localDay(x.due_learned).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' charge' : '';
const amountNote = s => s.amount_learned ? 'Amount learned from deposits up to ' + localDay(s.amount_learned).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
// Saved with a due date typed in by hand, so older charges do not change it back.
const dueByHand = (was, now) => was && Object.keys(now).every(k => (was[k] || null) === now[k]) ? {} : { due_set_on: Object.values(now).some(Boolean) ? dayKey(new Date()) : null, due_learned: null };

const returnedNote = e => e.returned && !e.paidOn && el('small', { className: 'overtext', textContent: 'The payment came back ' + shortDay(e.returned) + ', so it is still owed' });

// `form` is 'dated' for a list with no day headings, or true for the short form on the Budget screen.
function eventRow(e, data, form) {
  const brief = form === true, listed = form === 'dated' && !e.paidOn, dated = listed && !e.missed;
  const a = byId(data.accounts, e.account);
  const pay = e.kind === 'pay';
  let state = '';
  if (e.paidOn) state = (pay ? 'Arrived ' : 'Paid ') + shortDay(e.paidOn);
  else if (e.missed) state = (pay ? 'Expected ' : 'Was due ') + shortDay(e.day);
  else if (!a) state = 'No paying account chosen';
  const open = brief ? () => billsCalendar() : pay ? () => paycheckForm(e.pay, data, billsCalendar) : e.bill ? () => billForm(e.bill, data) : () => subForm(e.sub, data, billsCalendar);
  return row({ title: e.name, icon: pay ? 'pay' : e.sub ? 'repeat' : catIcon(byId(data.cats, e.bill.category_id) || { name: e.name }), tone: pay ? 'green' : e.missed || e.returned ? 'red' : '',
    small: brief ? [fmtDay(e.day), e.added, returnedNote(e), !pay && !e.paidOn && e.pushes.length && 'Pushed off from ' + shortDay(e.due)] : [dated && (e.day === dayKey(new Date()) ? 'Today' : shortDay(e.day)), a && (pay ? 'into ' : 'from ') + acctText(a), e.added, state, returnedNote(e), !e.paidOn && !pay && e.pushes.length && 'Pushed off from ' + shortDay(e.due), listed && waitDays(e) && 'Can wait until ' + shortDay(waitsUntil(e)), !e.paidOn && (pay ? amountNote(e.split) : learnedNote(e.bill || e.sub))], right: (pay ? '+' : '') + dollars(e.cents), rightCls: pay ? 'in' : '', cls: e.paidOn ? 'done' : '', go: open });
}

// `back` is where to go afterward. A new one can start with a category and other values. Without a due day it is only an item in the plan.
function billForm(b, data, back, category, start) {
  const leave = back || billsCalendar;
  budgetGo(b ? b.name : category ? 'Add an item' : 'Add a bill', () => leave());
  const v = b || Object.assign({ name: '', amount: '', frequency: 'monthly', due_day: '', anchor_date: '', account_id: '', type: 'bill', category_id: category || '', match_text: '' }, start);
  const name = el('input', { value: v.name, maxLength: 80, required: true });
  const amount = el('input', { value: v.amount === null ? '' : v.amount, inputMode: 'decimal', maxLength: 12, required: true });
  const often = pickList(v.frequency, [['monthly', 'Every month'], ['every 2 weeks', 'Every 2 weeks'], ['yearly', 'Every year']]);
  const day = el('input', { type: 'number', inputMode: 'numeric', min: 1, max: 31, value: v.due_day || '' });
  const date = el('input', { type: 'date', value: v.anchor_date || '' });
  const account = pickList(v.account_id, [['', 'Not set'], ...data.accounts.filter(a => !a.duplicate_of && !['brokerage', 'roth'].includes(a.type)).map(a => [a.id, acctText(a) + (a.owner ? ' (' + a.owner + ')' : '')])]);
  const type = pickList(v.type, [['bill', 'Bill'], ['debt payment', 'Debt payment']]);
  const cat = pickList(v.category_id, [['', 'No category'], ...data.cats.map(c => [c.id, c.name])]);
  const match = el('input', { value: v.match_text || '', maxLength: 80, placeholder: 'Same as the name' });
  const dayField = el('label', {}, 'Day it is due (optional)', day, learnedNote(v) ? el('small', { className: 'filenote', textContent: learnedNote(v) + '.' }) : ''), dateField = el('label', {}, 'Any date it is due (optional)', date);
  const wait = waitPick(v);
  const ahead = pickList(v.paid_ahead ? 'yes' : 'no', [['no', 'The month it is paid'], ['yes', 'The month before it is due']]);
  const aheadField = field('Counts in', ahead, 'Choose the month before for a bill like rent that is paid with last month\'s money.');
  const swap = () => { dayField.hidden = often.value !== 'monthly'; dateField.hidden = !dayField.hidden; aheadField.hidden = dayField.hidden; };
  often.addEventListener('change', swap);
  swap();
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Name', name), el('label', {}, 'Amount', amount), el('label', {}, 'How often', often), dayField, dateField,
    el('label', {}, 'Category', cat), el('label', {}, 'Pulls from', account), waitField(wait),
    field('Name in Transactions', match, 'The app uses that name to see when it has been paid.'), moreOptions(v.type !== 'bill' || v.paid_ahead, aheadField, el('label', {}, 'Type', type)), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = amount.value.replace(/[$,\s]/g, ''), monthly = often.value === 'monthly', d = Number(day.value);
    if (!name.value.trim()) { err.textContent = 'Add a name.'; return; }
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) { err.textContent = 'Enter an amount, like 250.'; return; }
    if (monthly && day.value && !(Number.isInteger(d) && d >= 1 && d <= 31)) { err.textContent = 'The day has to be from 1 to 31.'; return; }
    if (!account.value && (monthly ? day.value : date.value)) { err.textContent = 'Choose the account it pulls from.'; return; }
    const body = { name: name.value.trim(), amount: Number(text), frequency: often.value, due_day: monthly ? d || null : null, anchor_date: monthly ? null : date.value || null,
      account_id: account.value || null, type: type.value, can_wait_days: Number(wait.value), paid_ahead: monthly && !!d && ahead.value === 'yes', category_id: cat.value || null, match_text: match.value.trim() || name.value.trim() };
    Object.assign(body, dueByHand(b, { due_day: body.due_day, anchor_date: body.anchor_date }));
    const rows = await busy(save, 'Saving…', () => budgetApi(b ? 'bills?id=eq.' + b.id : 'bills', { method: b ? 'PATCH' : 'POST', body }));
    if (!rows || !form.isConnected) return;
    if (rows.length) leave('Saved.'); else err.textContent = 'That did not save. Go back and open it again.';
  });
  main.append(form);
  if (!b) return;
  main.append(deleteButton('Remove this', async () => {
    const rows = await budgetApi('bills?id=eq.' + b.id, { method: 'PATCH', body: { active: false } });
    if (rows && form.isConnected) leave('Removed.');
  }));
}
