// Subscriptions and debts.
const SUB_STATUS = { keep: 'Keeping', 'ends on date': 'Ending', cancelled: 'Cancelled' };
const BILLED_BY = { direct: 'Billed direct', Apple: 'Through Apple', Amazon: 'Through Amazon', other: 'Through another service' };
const perMonth = s => Number(s.price || 0) / (s.frequency === 'yearly' ? 12 : 1);

// The saved date is one known renewal; later ones follow from it.
function nextRenewal(s, today) {
  if (!s.renewal_date || s.renewal_date >= today) return s.renewal_date || '';
  return dueDates({ frequency: s.frequency, anchor_date: s.renewal_date }, today, addDays(today, 366))[0] || '';
}

function pickList(value, options) {
  const s = el('select', {}, ...options.map(([k, t]) => el('option', { value: k, textContent: t })));
  s.value = value || '';
  return s;
}

const dollarText = input => input.value.replace(/[$,\s]/g, '');
const isDollars = text => /^\d{1,8}(\.\d{1,2})?$/.test(text);

// A screen that loads its data, then draws it, with the usual messages.
async function budgetScreen(title, back, notice, load, draw, tab) {
  budgetGo(title, back, tab);
  const msg = savedNote(notice);
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(msg, err, box);
  try {
    const data = await load();
    if (box.isConnected) box.replaceChildren(...draw(data));
  } catch (e) {
    if (!box.isConnected) return;
    box.replaceChildren();
    budgetFailed(e, err);
  }
}

function subscriptions(notice) {
  return budgetScreen('Subscriptions', showHome, notice, async () => {
    const [subs, accounts, members, alerts] = await Promise.all([budgetApi('subscriptions?select=*&order=name'),
      budgetApi('accounts?select=id,name,last4,owner,type,duplicate_of&order=created_at,name'), budgetApi('members?select=name&order=name'), loadSubAlerts()]);
    return { subs, accounts, members, alerts };
  }, data => {
    const today = dayKey(new Date());
    const open = s => () => subForm(s, data, subscriptions);
    // A subscription whose end date has passed is over, even if nobody changed its status.
    const ended = s => s.status === 'cancelled' || (s.status === 'ends on date' && s.ends_on && s.ends_on < today);
    const card = s => {
      const next = nextRenewal(s, today);
      const when = s.status === 'keep' ? (next ? 'renews ' + fmtDate(next) : 'no renewal date') : s.status === 'ends on date' && s.ends_on ? (s.ends_on < today ? 'ended ' : 'ends ') + fmtDate(s.ends_on) : '';
      return row({ title: s.name, small: [[BILLED_BY[s.billing_service], s.whose].filter(Boolean).join(' · '), when && when[0].toUpperCase() + when.slice(1), s.status === 'keep' && learnedNote(s), s.note],
        right: s.price === null ? '' : money(s.price), rightSmall: s.price === null ? '' : s.frequency === 'yearly' ? 'a year' : 'a month', go: open(s) });
    };
    const keep = data.subs.filter(s => s.status === 'keep');
    const total = list => list.reduce((sum, s) => sum + perMonth(s), 0);
    const home = keep.filter(s => !s.is_business), business = keep.filter(s => s.is_business);
    const byDate = (a, b) => (nextRenewal(a, today) || '9') < (nextRenewal(b, today) || '9') ? -1 : 1;
    const ending = data.subs.filter(s => s.status === 'ends on date' && !ended(s)).sort((a, b) => (a.ends_on || '9') < (b.ends_on || '9') ? -1 : 1);
    const gone = data.subs.filter(ended);
    const some = (title, list) => list.length ? [group(title, list.map(card))] : [];
    return [el('section', { className: 'hero' }, el('p', { textContent: 'Household subscriptions' }), el('h2', { textContent: money(total(home)) }),
      el('p', { textContent: 'a month' + (business.length ? ', plus ' + money(total(business)) + ' for business' : '') })),
    ...(data.alerts.length ? [listOf(subAlertRows(data.alerts, () => { TX.filter = 'all'; TX.search = 'needs review'; transactions(); }))] : []),
    button('soft', 'Add a subscription', open(null)),
    ...some('Keeping', home.sort(byDate)), ...some('Business', business.sort(byDate)), ...some('Ending soon', ending),
    ...(gone.length ? [el('details', { className: 'hist' }, el('summary', { textContent: 'Cancelled (' + gone.length + ')' }), listOf(gone.map(card)))] : [])];
  }, 'subs');
}

function subForm(s, data, back, isBusiness) {
  budgetGo(s ? s.name : 'Add a subscription', () => back());
  const v = s || { name: '', price: '', frequency: 'monthly', billing_service: 'direct', status: 'keep', is_business: isBusiness };
  const name = el('input', { value: v.name, maxLength: 80, required: true });
  const price = el('input', { value: v.price === null ? '' : v.price, inputMode: 'decimal', maxLength: 12 });
  const often = pickList(v.frequency, [['monthly', 'Every month'], ['yearly', 'Every year']]);
  const service = pickList(v.billing_service, Object.entries(BILLED_BY));
  const names = [...new Set([...data.members.map(m => m.name), v.whose].filter(Boolean))];
  const whose = pickList(v.whose, [['', 'Not set'], ...names.map(n => [n, n])]);
  const account = pickList(v.account_id, [['', 'Not set'], ...data.accounts.filter(a => !a.duplicate_of && !['brokerage', 'roth'].includes(a.type)).map(a => [a.id, acctText(a)])]);
  const status = pickList(v.status, [['keep', 'Keep'], ['ends on date', 'Ends on a date'], ['cancelled', 'Cancelled']]);
  const renews = el('input', { type: 'date', value: v.renewal_date || '' });
  const ends = el('input', { type: 'date', value: v.ends_on || '' });
  const business = el('input', { type: 'checkbox', checked: !!v.is_business });
  const wait = waitPick(v);
  const note = el('textarea', { value: v.note || '', maxLength: 500 });
  const match = el('input', { value: v.match_text || '', maxLength: 80, placeholder: 'Same as the name' });
  const renewField = el('label', {}, 'Next renewal', renews), endField = el('label', {}, 'Ends on', ends);
  const swap = () => { renewField.hidden = status.value !== 'keep'; endField.hidden = status.value !== 'ends on date'; };
  status.addEventListener('change', swap);
  swap();
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Name', name), el('label', {}, 'Price', price), el('label', {}, 'How often', often),
    el('label', {}, 'Status', status), renewField, endField, el('label', {}, 'Billed through', service), el('label', {}, 'Whose account', whose),
    el('label', {}, 'Paid from', account), waitField(wait), el('label', { className: 'check' }, business, 'Business'), field('Name in Transactions', match, 'The app uses that name to find its charges.'), el('label', {}, 'Note', note), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = dollarText(price);
    if (!name.value.trim()) { err.textContent = 'Add a name.'; return; }
    if (text && !isDollars(text)) { err.textContent = 'Enter a price, like 9.99.'; return; }
    if (status.value === 'ends on date' && !ends.value) { err.textContent = 'Choose the date it ends.'; return; }
    const body = { name: name.value.trim(), price: text ? Number(text) : null, frequency: often.value, billing_service: service.value, whose: whose.value || null,
      account_id: account.value || null, status: status.value, renewal_date: renews.value || null, ends_on: status.value === 'ends on date' ? ends.value : null,
      is_business: business.checked, can_wait_days: Number(wait.value), note: note.value.trim() || null, match_text: match.value.trim() || null };
    Object.assign(body, dueByHand(s, { renewal_date: body.renewal_date }));
    // After a new name, its charges are still found by the old one.
    if (s && !body.match_text && body.name !== s.name) body.match_text = s.name;
    const rows = await busy(save, 'Saving…', () => budgetApi(s ? 'subscriptions?id=eq.' + s.id : 'subscriptions', { method: s ? 'PATCH' : 'POST', body }));
    if (!rows || !form.isConnected) return;
    if (rows.length) back('Saved.'); else err.textContent = 'That did not save. Go back and open it again.';
  });
  main.append(form);
  if (!s) return;
  main.append(deleteButton('Delete this subscription', async () => {
    // A rule that watches for this subscription's charge would keep warning about it.
    await budgetApi('dated_rules?subscription_id=eq.' + s.id, { method: 'PATCH', body: { watch: false } });
    await budgetApi('subscriptions?id=eq.' + s.id, { method: 'DELETE' });
    if (form.isConnected) back('Deleted.');
  }), el('p', { className: 'hint', textContent: 'To keep a record of it, set the status to Cancelled instead.' }));
}

function debts(notice) {
  return budgetScreen('Debts', moreMenu, notice, loadDebts, data => {
    const s = debtSummary(data), list = data.list;
    const line = d => {
      const left = Number(d.current_balance), pay = Number(d.payment || 0), start = Math.max(Number(d.start_balance), left), done = s.plain.done[d.id], sooner = s.rolled.done[d.id];
      const early = done && sooner && sooner.slice(0, 7) < done.slice(0, 7);
      const text = left <= 0 ? 'Paid off' : !pay ? 'Add a payment to see its date' : money(pay) + ' a payment' + (done ? ', done ' + monthName(done) : '');
      const b = el('button', { className: 'row', type: 'button' }, el('span', { className: 'txt num' }, el('span', { className: 'catline' }, el('b', { textContent: d.name }), el('b', { textContent: money(left) })), bar(start - left, start),
        ...[text, early && monthName(sooner) + ' if finished payments roll in', start - left >= 1 && whole(start - left) + ' paid of ' + whole(start), d.last_paid && 'Last payment ' + fmtDate(d.last_paid), d.note].filter(Boolean).map(t => el('small', { textContent: t }))));
      b.addEventListener('click', () => debtForm(d));
      return b;
    };
    const nodes = [el('section', { className: 'hero' }, ...(s.plain.last ? [el('p', { textContent: 'Debt-free in' }), el('h2', { textContent: monthName(s.plain.last) })] : [el('p', { textContent: 'Still owed' }), el('h2', { textContent: whole(s.total) })]),
      bar(s.start - s.total, s.start), el('p', { className: 'num', textContent: whole(s.total) + ' to go' + (s.waiting.length ? ', not counting a date for ' + s.waiting.join(', ') : '') }))];
    if (s.months > 0) nodes.push(el('div', { className: 'rec' }, el('b', { textContent: monthName(s.rolled.last) + ' if you roll payments' }), el('p', { textContent: 'When one debt is done, put its payment on the smallest one left. That is ' + s.months + (s.months === 1 ? ' month' : ' months') + ' sooner for the same money.' })));
    return [...nodes, list.length ? group('Smallest first', list.map(line), linkBtn('Add', () => debtForm(null)), 'Balances go down when a payment shows up at the bank. Interest is not added, so dates can slip.') : el('p', { className: 'note', textContent: 'No debts listed.' }),
      ...(list.length ? [] : [button('soft', 'Add a debt', () => debtForm(null))])];
  }, 'more');
}

function debtForm(d, back) {
  const leave = back || debts;
  budgetGo(d ? d.name : 'Add a debt', () => leave());
  const name = el('input', { value: d ? d.name : '', maxLength: 80, required: true });
  const balance = el('input', { value: d ? d.current_balance : '', inputMode: 'decimal', maxLength: 12, required: true });
  const payment = el('input', { value: d && d.payment !== null ? d.payment : '', inputMode: 'decimal', maxLength: 12 });
  const match = el('input', { value: (d && d.match_text) || '', maxLength: 80, placeholder: 'Same as the name' });
  const start = el('input', { value: d && d.start_balance !== null ? d.start_balance : '', inputMode: 'decimal', maxLength: 12, placeholder: 'Same as the balance' });
  const note = el('textarea', { value: (d && d.note) || '', maxLength: 500 });
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Name', name), el('label', {}, 'Balance owed', balance), el('label', {}, 'Usual payment', payment), field('What it started at', start, 'For the progress bar.'),
    el('label', {}, 'Name in Transactions', match), el('p', { className: 'filenote', textContent: 'The app uses that name to take payments off the balance.' }), el('label', {}, 'Note', note), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const owed = dollarText(balance), pay = dollarText(payment), first = dollarText(start);
    if (!name.value.trim()) { err.textContent = 'Add a name.'; return; }
    if (!isDollars(owed) || (pay && !isDollars(pay)) || (first && !isDollars(first))) { err.textContent = 'Enter amounts like 250. Use 0 for a debt that is paid off.'; return; }
    const body = { name: name.value.trim(), payment: pay ? Number(pay) : null, start_balance: Math.max(Number(first), Number(owed)), match_text: match.value.trim() || name.value.trim(), note: note.value.trim() || null };
    // A balance typed in is what is owed as of today, so only later payments come off it.
    if (!d || Number(owed) !== Number(d.current_balance)) Object.assign(body, { balance: Number(owed), balance_as_of: dayKey(new Date()) });
    const rows = await busy(save, 'Saving…', () => budgetApi(d ? 'debts?id=eq.' + d.id : 'debts', { method: d ? 'PATCH' : 'POST', body }));
    if (!rows || !form.isConnected) return;
    if (rows.length) leave('Saved.'); else err.textContent = 'That did not save. Go back and open it again.';
  });
  main.append(form);
  if (!d) return;
  main.append(deleteButton('Delete this debt', async () => {
    await budgetApi('debts?id=eq.' + d.id, { method: 'DELETE' });
    if (form.isConnected) leave('Deleted.');
  }));
}
