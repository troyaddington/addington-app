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

// Everything on the calendar, in order.
function buildSchedule(data, today) {
  const from = addDays(today, -DAYS_BACK), to = addDays(today, DAYS_AHEAD);
  const seen = {};
  data.payments.forEach(p => (seen[p.source_id] = seen[p.source_id] || []).push(p));
  const events = [], undated = [];

  data.bills.forEach(b => {
    const wide = dueDates(b, addDays(today, -95), addDays(to, 31));
    if (!wide.length) { undated.push(b.name); return; }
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

  data.paychecks.forEach(p => {
    const days = dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, addDays(today, -4), to);
    p.paycheck_splits.forEach(s => days.forEach(day => {
      const paidOn = ((seen[s.id] || []).find(d => Math.abs(daysBetween(d.date, day)) <= 5) || {}).date || '';
      if (day < today && paidOn) return;
      events.push({ kind: 'pay', name: p.who + '\'s paycheck', day, cents: cents(s.amount), account: s.account_id, paidOn, missed: day < today });
    }));
  });

  events.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (b.kind === 'pay') - (a.kind === 'pay') || b.cents - a.cents);
  return { events, undated };
}

async function loadBills() {
  const [accounts, bills, subs, paychecks, payments, cats, members] = await Promise.all([
    budgetApi('accounts?select=id,name,last4,type,owner,duplicate_of&order=created_at,name'),
    budgetApi('bills?select=*&active=is.true&order=name'),
    budgetApi('subscriptions?select=*&order=name'),
    budgetApi('paychecks?select=*,paycheck_splits(*)'),
    budgetApi('schedule_payments?select=*'),
    budgetApi('budget_categories?select=id,name&order=sort_order'),
    budgetApi('members?select=name&order=name')
  ]);
  return { accounts, bills, subs, paychecks, payments, cats, members };
}

const acctText = a => a ? a.name + (a.last4 ? ' ••' + a.last4 : '') : '';

async function billsCalendar(notice) {
  hubGo('Bills & paydays', budgetHome);
  const msg = el('p', { className: 'note', role: 'status', textContent: notice || '', hidden: !notice });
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
  const nodes = [];
  const add = el('button', { className: 'btn soft', textContent: 'Add a bill' });
  add.addEventListener('click', () => billForm(null, data));
  nodes.push(add);

  const late = s.events.filter(e => e.missed);
  if (late.length) nodes.push(el('p', { className: 'day', textContent: 'Not seen yet' }), el('ul', {}, ...late.map(e => eventRow(e, data))));
  let last = '', ul = null;
  s.events.filter(e => !e.missed).forEach(e => {
    if (e.day !== last) { last = e.day; ul = el('ul'); nodes.push(el('p', { className: 'day', textContent: fmtDay(e.day) }), ul); }
    ul.append(eventRow(e, data));
  });
  if (s.undated.length) nodes.push(el('p', { className: 'filenote', textContent: 'No due date yet: ' + s.undated.join(', ') + '.' }));
  box.replaceChildren(...nodes);
}

function eventRow(e, data) {
  const a = byId(data.accounts, e.account);
  const pay = e.kind === 'pay';
  let state = '';
  if (e.paidOn) state = (pay ? 'Arrived ' : 'Paid ') + shortDay(e.paidOn);
  else if (e.missed) state = (pay ? 'Expected ' : 'Was due ') + shortDay(e.day);
  else if (!a) state = 'No paying account chosen';
  const kids = [el('span', { className: 'txt' }, el('b', { textContent: e.name }),
    el('small', { textContent: [a && (pay ? 'into ' : 'from ') + acctText(a), state].filter(Boolean).join(' · ') })),
    el('b', { textContent: (pay ? '+' : '') + dollars(e.cents) })];
  const li = el('li', { className: 'evrow' });
  // Paychecks have nothing to edit here.
  const row = el(pay ? 'div' : 'button', { className: 'ev money' + (pay ? ' payday' : '') + (e.paidOn ? ' settled' : '') }, ...kids);
  if (e.bill) row.addEventListener('click', () => billForm(e.bill, data));
  if (e.sub) row.addEventListener('click', () => subForm(e.sub, data, billsCalendar));
  li.append(row);
  return li;
}

function billForm(b, data) {
  hubGo(b ? b.name : 'Add a bill', () => billsCalendar());
  const v = b || { name: '', amount: '', frequency: 'monthly', due_day: '', anchor_date: '', account_id: '', type: 'bill', category_id: '', match_text: '' };
  const name = el('input', { value: v.name, maxLength: 80, required: true });
  const amount = el('input', { value: v.amount === null ? '' : v.amount, inputMode: 'decimal', maxLength: 12, required: true });
  const often = pickList(v.frequency, [['monthly', 'Every month'], ['every 2 weeks', 'Every 2 weeks'], ['yearly', 'Every year']]);
  const day = el('input', { type: 'number', inputMode: 'numeric', min: 1, max: 31, value: v.due_day || '' });
  const date = el('input', { type: 'date', value: v.anchor_date || '' });
  const account = pickList(v.account_id, [['', 'Choose'], ...data.accounts.filter(a => !a.duplicate_of && !['brokerage', 'roth'].includes(a.type)).map(a => [a.id, acctText(a) + (a.owner ? ' (' + a.owner + ')' : '')])]);
  const type = pickList(v.type, [['bill', 'Bill'], ['debt payment', 'Debt payment']]);
  const cat = pickList(v.category_id, [['', 'No category'], ...data.cats.map(c => [c.id, c.name])]);
  const match = el('input', { value: v.match_text || '', maxLength: 80, placeholder: 'Same as the name' });
  const dayField = el('label', {}, 'Day of the month', day), dateField = el('label', {}, 'Any date it is due', date);
  const swap = () => { dayField.hidden = often.value !== 'monthly'; dateField.hidden = !dayField.hidden; };
  often.addEventListener('change', swap);
  swap();
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Name', name), el('label', {}, 'Amount', amount), el('label', {}, 'How often', often), dayField, dateField,
    el('label', {}, 'Pulls from', account), el('label', {}, 'Type', type), el('label', {}, 'Category', cat),
    el('label', {}, 'Name in Transactions', match), el('p', { className: 'filenote', textContent: 'The app uses that name to see when the bill has been paid.' }), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = amount.value.replace(/[$,\s]/g, ''), monthly = often.value === 'monthly', d = Number(day.value);
    if (!name.value.trim()) { err.textContent = 'Add a name.'; return; }
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) { err.textContent = 'Enter an amount, like 250.'; return; }
    if (monthly ? !(Number.isInteger(d) && d >= 1 && d <= 31) : !date.value) { err.textContent = monthly ? 'The day has to be from 1 to 31.' : 'Choose a date it is due.'; return; }
    if (!account.value) { err.textContent = 'Choose the account it pulls from.'; return; }
    const body = { name: name.value.trim(), amount: Number(text), frequency: often.value, due_day: monthly ? d : null, anchor_date: monthly ? null : date.value,
      account_id: account.value, type: type.value, category_id: cat.value || null, match_text: match.value.trim() || name.value.trim() };
    const rows = await busy(save, 'Saving…', () => budgetApi(b ? 'bills?id=eq.' + b.id : 'bills', { method: b ? 'PATCH' : 'POST', body }));
    if (!rows || !form.isConnected) return;
    if (rows.length) billsCalendar('Saved.'); else err.textContent = 'That did not save. Go back and open it again.';
  });
  main.append(form);
  if (!b) return;
  const stop = el('button', { className: 'btn quiet', textContent: 'Remove this bill' });
  let armed = false;
  stop.addEventListener('click', async () => {
    if (!armed) { armed = true; stop.textContent = 'Tap again to remove'; return; }
    const rows = await busy(stop, 'Removing…', () => budgetApi('bills?id=eq.' + b.id, { method: 'PATCH', body: { active: false } }));
    if (rows && stop.isConnected) billsCalendar('Removed.');
  });
  main.append(stop);
}
