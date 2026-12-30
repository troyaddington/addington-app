// Bills and paydays calendar: what is due, which account it pulls from, and what has been paid.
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

// Matches payments to due dates, so rent paid a week early or a bill paid late lands on the right month.
function paidDates(b, payments, dates) {
  const got = {};
  const full = day => cents(b.amount) > 0 ? (got[day] ? got[day].cents : 0) >= cents(b.amount) / 2 : !!got[day];
  [...payments].sort((x, y) => x.date < y.date ? -1 : 1).forEach(p => {
    if (!dates.length) return;
    let i = dates.reduce((best, d, n) => Math.abs(daysBetween(p.date, d)) < Math.abs(daysBetween(p.date, dates[best])) ? n : best, 0);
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
    const paid = paidDates(b, seen[b.id] || [], wide);
    wide.filter(d => d >= from && d <= to).forEach(day => {
      const paidOn = paid(day);
      // Without its bank wording the app can't tell whether a past bill was paid, so it only looks ahead.
      if (day < today && (paidOn || !b.match_text || day < b.anchor_date)) return;
      events.push({ kind: 'bill', bill: b, name: b.name, day, cents: cents(b.amount), account: b.account_id, paidOn, missed: day < today });
    });
  });

  data.subs.forEach(s => {
    if (s.status !== 'keep' || s.price === null) return;
    if (!s.renewal_date) { undated.push(s.name); return; }
    dueDates({ frequency: s.frequency, anchor_date: s.renewal_date }, today, to).filter(d => d >= s.renewal_date)
      .forEach(day => events.push({ kind: 'sub', sub: s, name: s.name, day, cents: cents(s.price), account: s.account_id }));
  });

  data.paychecks.forEach(p => dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, addDays(today, -4), to).forEach(day => paydayLines(p, day, data.payments).forEach(l => {
    if (day < today && l.paidOn) return;
    const added = l.paidOn ? '' : l.extras.map(x => 'includes ' + money(x.amount) + ' for ' + ((byId(data.cats || [], x.category_id) || {}).name || 'the month\'s last check')).join(', ');
    events.push({ kind: 'pay', pay: p, split: l.split, name: p.who + '\'s paycheck', day, cents: l.cents, account: l.split.account_id, paidOn: l.paidOn, missed: day < today, added });
  })));

  events.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (b.kind === 'pay') - (a.kind === 'pay') || b.cents - a.cents);
  return { events, undated };
}

async function loadBills() {
  const [accounts, bills, subs, paychecks, payments, cats, members] = await Promise.all([
    budgetApi('accounts?select=id,name,last4,type,owner,duplicate_of,balance_at&order=created_at,name'),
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

async function billsCalendar(notice) {
  budgetGo('Bills & paydays', showHome, 'bills');
  const msg = savedNote(notice);
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(msg, err, box);
  try {
    const data = await loadBills();
    if (box.isConnected) renderBills(box, data);
  } catch (e) {
    if (!box.isConnected) return;
    box.replaceChildren();
    budgetFailed(e, err);
  }
}

function renderBills(box, data) {
  const today = dayKey(new Date());
  const s = buildSchedule(data, today);
  const moves = el('div', {}), nodes = [];
  const soon = s.events.filter(e => !e.missed && !e.paidOn && e.day <= addDays(today, 14));
  const sum = pay => dollars(soon.filter(e => (e.kind === 'pay') === pay).reduce((n, e) => n + e.cents, 0));
  nodes.push(el('section', { className: 'hero' }, el('p', { textContent: 'Next 2 weeks', style: 'margin-bottom:6px' }), el('div', { className: 'two num' },
    el('div', {}, el('b', { textContent: sum(false) }), el('p', { textContent: 'still to pay' })), el('div', {}, el('b', { textContent: sum(true) }), el('p', { textContent: 'coming in' })))));
  nodes.push(moves, el('div', { className: 'rowbtns' }, button('soft', 'Add a bill', () => billForm(null, data)), button('soft', 'Paychecks', () => paychecks(billsCalendar))));

  const late = s.events.filter(e => e.missed);
  if (late.length) nodes.push(group('Not seen yet', late.map(e => eventRow(e, data)), '', 'The date has passed and the bank has not shown these.'));
  let last = '', list = null;
  s.events.filter(e => !e.missed).forEach(e => {
    if (e.day !== last) { last = e.day; list = listOf([]); nodes.push(el('p', { className: 'day', textContent: fmtDay(e.day) }), list); }
    list.append(eventRow(e, data));
  });
  if (s.undated.length) nodes.push(el('p', { className: 'filenote', textContent: 'No due date yet: ' + s.undated.join(', ') + '. Each gets a date when its first charge comes in.' }));
  box.replaceChildren(...nodes);
  movesCard(moves, data.accounts);
}

const learnedNote = x => x.due_learned ? 'Date learned from the ' + localDay(x.due_learned).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' charge' : '';
const amountNote = s => s.amount_learned ? 'Amount learned from deposits up to ' + localDay(s.amount_learned).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
// Saved with a due date typed in by hand, so older charges do not change it back.
const dueByHand = (was, now) => was && Object.keys(now).every(k => (was[k] || null) === now[k]) ? {} : { due_set_on: Object.values(now).some(Boolean) ? dayKey(new Date()) : null, due_learned: null };

// `brief` is the short form on the Budget screen, where the day is on the line itself.
function eventRow(e, data, brief) {
  const a = byId(data.accounts, e.account);
  const pay = e.kind === 'pay';
  let state = '';
  if (e.paidOn) state = (pay ? 'Arrived ' : 'Paid ') + shortDay(e.paidOn);
  else if (e.missed) state = (pay ? 'Expected ' : 'Was due ') + shortDay(e.day);
  else if (!a) state = 'No paying account chosen';
  const open = brief ? () => billsCalendar() : pay ? () => paycheckForm(e.pay, data, billsCalendar) : e.bill ? () => billForm(e.bill, data) : () => subForm(e.sub, data, billsCalendar);
  return row({ title: e.name, icon: pay ? 'pay' : e.sub ? 'repeat' : catIcon(byId(data.cats, e.bill.category_id) || { name: e.name }), tone: pay ? 'green' : e.missed ? 'red' : '',
    small: brief ? [fmtDay(e.day), e.added] : [a && (pay ? 'into ' : 'from ') + acctText(a), e.added, state, !e.paidOn && (pay ? amountNote(e.split) : learnedNote(e.bill || e.sub))], right: (pay ? '+' : '') + dollars(e.cents), rightCls: pay ? 'in' : '', cls: e.paidOn ? 'done' : '', go: open });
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
  const ahead = pickList(v.paid_ahead ? 'yes' : 'no', [['no', 'The month it is paid'], ['yes', 'The month before it is due']]);
  const aheadField = field('Counts in', ahead, 'Choose the month before for a bill like rent that is paid with last month\'s money.');
  const swap = () => { dayField.hidden = often.value !== 'monthly'; dateField.hidden = !dayField.hidden; aheadField.hidden = dayField.hidden; };
  often.addEventListener('change', swap);
  swap();
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Name', name), el('label', {}, 'Amount', amount), el('label', {}, 'How often', often), dayField, dateField,
    el('label', {}, 'Category', cat), el('label', {}, 'Pulls from', account),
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
      account_id: account.value || null, type: type.value, paid_ahead: monthly && !!d && ahead.value === 'yes', category_id: cat.value || null, match_text: match.value.trim() || name.value.trim() };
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
