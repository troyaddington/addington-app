// What is inside each category: its bills, subscriptions and debts with their prices, and the charges that go with them.
let showItems = true;
try { showItems = localStorage.getItem('budgetItems') !== 'off'; } catch (e) {}

// Everything the items need for one month, on top of the plan.
async function loadItems(month) {
  const [bills, debtList, funds, shares] = await Promise.all([loadBills(), budgetApi('debt_balances?select=*&order=name'), loadFunds(), budgetApi('rpc/month_charges', { method: 'POST', body: { p_month: month } })]);
  // Long lists are asked for in parts, because a web address can only be so long.
  const parts = [];
  for (let i = 0; i < shares.length; i += 80) parts.push(shares.slice(i, i + 80).map(s => s.transaction_id));
  const rows = (await Promise.all(parts.map(ids => budgetApi('transactions?select=id,date,account_id,merchant,raw_merchant&id=in.(' + ids.join(',') + ')')))).flat();
  const charges = shares.map(s => Object.assign({}, byId(rows, s.transaction_id), { category_id: s.category_id, share: Number(s.share) }));
  return { month, bills, debtList, funds, charges, plan: null };
}

// The set prices in one category. A yearly price counts one month of it. An every-2-weeks price counts each payment due in the month.
function setItems(c, info) {
  const { bills: data, debtList, month } = info, out = [];
  const inMonth = o => dueDates(o, month, monthEnd(month));
  // Without a due date there is no telling which months have a third payment, so it counts two.
  const times = (often, due) => often === 'yearly' ? 1 / 12 : often === 'every 2 weeks' ? due.length || 2 : 1;
  const add = (kind, thing, name, words, price, often, due) => out.push({ kind, thing, name, words: cleanText(words), hint: cleanText((name.match(/\(([^)]*)\)/) || [])[1]), often, due, paid: 0, charges: 0,
    price: price === null ? null : cents(price * times(often, due)) / 100, full: price });
  // A bill paid with the month before's money belongs to the due date in the next month.
  const next = monthStart(month, 1), dates = b => b.paid_ahead ? dueDates(b, next, monthEnd(next)) : inMonth(b);
  data.bills.filter(b => b.category_id === c.id).forEach(b => add('bill', b, b.name, b.match_text || b.name, b.amount, b.frequency, dates(b)));
  if (c.is_business || /subscri/i.test(c.name)) data.subs.filter(s => s.status === 'keep' && !!s.is_business === !!c.is_business)
    .forEach(s => add('sub', s, s.name, (s.match_text || s.name).replace(/\([^)]*\)/g, ''), s.price, s.frequency, s.renewal_date ? inMonth({ frequency: s.frequency, anchor_date: s.renewal_date }) : []));
  // A debt with its own bill is already listed. The rest belong with the other debt payments.
  const home = (data.bills.find(b => b.type === 'debt payment' && b.category_id) || {}).category_id || (data.cats.find(x => /debt/i.test(x.name)) || {}).id;
  if (c.id === home) debtList.filter(d => Number(d.payment) && Number(d.current_balance) > 0 && !data.bills.some(b => cleanText(b.match_text || b.name) === cleanText(d.match_text || d.name)))
    .forEach(d => add('debt', d, d.name, d.match_text || d.name, Math.min(d.payment, d.current_balance), 'monthly', []));
  // Funds come last, because one can take what the rest leaves. One that holds the whole plan has no price of its own.
  const mine = info.funds.filter(f => f.category_id === c.id), fund = (f, price) => add('fund', f, f.name, '', price, 'monthly', []);
  mine.filter(f => f.takes !== 'left').forEach(f => fund(f, f.takes === 'amount' ? f.amount : null));
  if (info.plan) mine.filter(f => f.takes === 'left').forEach((f, n) => fund(f, n ? 0 : Math.max(0, cents(info.plan.planned(c)) - cents(sumOf(out, i => i.price))) / 100));
  return out;
}

// Puts each charge with its item. Charges that fit none are listed by store.
function itemize(c, info) {
  const items = setItems(c, info), stores = {};
  info.charges.filter(t => t.category_id === c.id).sort((a, b) => a.date < b.date ? -1 : 1).forEach(t => {
    const off = i => Math.abs((i.full || 0) - t.share), shop = cleanText(t.merchant);
    const fits = items.filter(i => i.words && (hasWords(t.merchant, i.words) || hasWords(t.raw_merchant, i.words)
      // A shorter bank name, like "Claude" for "Claude Pro", counts once and only near the right price.
      || (shop.length >= 4 && hasWords(i.words, shop) && !i.charges && off(i) <= (i.full || 0) / 2)));
    // "Claude Pro (Apple)" wants a charge that says Apple; one that doesn't is more likely the one billed direct.
    const said = i => !i.hint ? 1 : hasWords(t.merchant, i.hint) ? 2 : i.thing.billing_service === 'direct' ? 1 : 0;
    const hit = fits.sort((a, b) => b.words.length - a.words.length || said(b) - said(a) || (off(b) < 0.01 && !b.charges) - (off(a) < 0.01 && !a.charges) || a.charges - b.charges || off(a) - off(b))[0];
    if (hit) { hit.paid += t.share; hit.charges++; return; }
    const name = t.merchant || t.raw_merchant || 'Unnamed charge', s = stores[name] = stores[name] || { name, spent: 0, ids: [] };
    s.spent += t.share; s.ids.push(t.id);
  });
  return { items, stores: Object.values(stores).sort((a, b) => b.spent - a.spent), total: sumOf(items, i => i.price), extra: sumOf(Object.values(stores), s => s.spent) };
}

const itemNote = i => {
  if (i.kind === 'fund') return money(i.thing.balance) + ' in the vault' + (i.thing.takes === 'left' ? ' · Gets what is left' : '');
  const every = i.full === null ? '' : i.often === 'yearly' ? money(i.full) + ' a year, one month of it' : i.often === 'every 2 weeks' ? (i.due.length || 2) + ' payments of ' + money(i.full) : '';
  const day = d => localDay(d).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const paid = i.charges ? (i.price !== null && cents(i.paid) === cents(i.price) ? 'Paid' : 'Paid ' + money(i.paid)) : i.due.length ? 'Due ' + i.due.map(day).join(', ').replace(/, ([^,]*)$/, ' and $1') : '';
  const ahead = i.thing.paid_ahead && i.due.length ? 'For ' + shortMonth(monthStart(i.due[0])) : '';
  return [every, ahead, paid].filter(Boolean).join(' · ');
};
const itemPrice = i => i.price === null ? (i.kind === 'fund' ? 'Whole plan' : 'No price') : money(i.price);

// How the set prices compare with the plan. Categories without any are only a list of stores.
function itemGap(list, plan) {
  if (!list.items.some(i => i.price !== null) || plan === null) return null;
  const gap = plan - list.total;
  if (gap <= -1) return { text: 'Items add up to more than the plan', amount: money(-gap) + ' over', over: true };
  if (gap >= 1) return { text: 'Rest of the plan', amount: money(gap), over: false };
  return null;
}

const openItem = (i, data, back) => i.kind === 'bill' ? billForm(i.thing, data, back) : i.kind === 'sub' ? subForm(i.thing, data, back) : i.kind === 'fund' ? fundForm(i.thing, back) : debtForm(i.thing, back);
const holdsSubs = c => c.is_business || /subscri/i.test(c.name);
function addItem(c, data, back) {
  if (holdsSubs(c)) subForm(null, data, back, c.is_business); else billForm(null, data, back, c.id);
  if (!c.is_business) main.append(group('Setting money aside?', [row({ title: 'Make it a fund', small: ['Goes into a SoFi vault each month'], icon: 'bank', chev: true, go: () => fundForm(null, back, { category_id: c.id }) })]));
}

// Going into a line from the long Budget screen and back returns to the same place.
let homeScroll = 0;
const backHome = saved => budgetHome(saved, true);
function away(fn) { return () => { homeScroll = window.scrollY; fn(); }; }

// The short list under a category on the Budget screen. Every line opens the thing it shows.
const STORES_SHOWN = 12;
function itemLines(c, plan, info) {
  const list = itemize(c, info), gap = itemGap(list, plan), data = info.bills;
  const line = (name, amount, note, go, cls) => {
    const b = el('button', { type: 'button', className: 'item num' + (cls ? ' ' + cls : '') }, el('span', { className: 'txt' }, name, note ? el('small', { textContent: note }) : ''), el('span', { textContent: amount }));
    b.addEventListener('click', away(go));
    return b;
  };
  const nodes = list.items.map(i => line(i.name, itemPrice(i), itemNote(i), () => openItem(i, data, backHome)));
  if (list.items.length && list.stores.length) nodes.push(el('p', { className: 'item sub', textContent: 'Also charged' }));
  const shown = list.stores.length > STORES_SHOWN + 1 ? list.stores.slice(0, STORES_SHOWN) : list.stores, rest = list.stores.slice(shown.length);
  nodes.push(...shown.map(s => line(s.name, money(s.spent), s.ids.length > 1 ? s.ids.length + ' charges' : '', () => storeCharges(s, c, info, backHome))));
  if (rest.length) nodes.push(line(rest.length + ' more', money(sumOf(rest, s => s.spent)), 'Tap to see them', () => categoryMonth(c, info.month)));
  if (gap) nodes.push(line(gap.text, gap.amount, !gap.over && list.extra > 0 ? money(list.extra) + ' of it spent' : '', () => planMonth(info.month, c.id), gap.over ? 'gap overtext' : 'gap'));
  if (c.id) { const add = linkBtn('+ Add an item', away(() => addItem(c, data, backHome))); add.ariaLabel = 'Add an item to ' + c.name; nodes.push(add); }
  return el('div', { className: 'items' }, ...nodes);
}

// The full list on a category's own screen.
function itemGroups(c, plan, info, back) {
  const list = itemize(c, info), gap = itemGap(list, plan), data = info.bills;
  const rows = list.items.map(i => row({ title: i.name, small: [itemNote(i)], right: itemPrice(i), chev: true, go: () => openItem(i, data, back) }));
  if (gap) rows.push(row({ title: gap.text, right: gap.amount, rightCls: gap.over ? 'overtext' : '' }));
  // Some months have a third payment, so a total with one of those fits only this month.
  const every = !list.items.some(i => i.often === 'every 2 weeks');
  const match = gap && !c.is_business ? button('soft', 'Plan ' + money(list.total) + (every ? ' every month' : ' for ' + monthName(info.month)), () => busy(match, 'Saving…', async () => {
    await budgetApi('rpc/save_plan', { method: 'POST', body: { p_month: info.month, p_plans: [{ category_id: c.id, amount: list.total.toFixed(2) }], p_every: every } });
    if (match.isConnected) back('The plan now matches the items.');
  })) : '';
  const rest = gap && !gap.over && !c.is_business && !info.funds.some(f => f.category_id === c.id) ? button('soft', 'Put the other ' + gap.amount + ' in a fund', () => fundForm(null, back, { category_id: c.id, takes: 'left' })) : '';
  return [group('Items', rows, linkBtn('Add', () => addItem(c, data, back)), list.items.length ? money(list.total) + ' in set prices. Tap one to change it.' : 'Nothing with a set price here yet.'), rest, match,
    ...(list.stores.length ? [group(list.items.length ? 'Also charged' : 'By store', list.stores.map(s => row({ title: s.name, small: [s.ids.length > 1 && s.ids.length + ' charges'], right: money(s.spent), chev: true, go: () => storeCharges(s, c, info, back) })))] : [])];
}

// One store in one category and month: rename it, move it, or give it a set price.
function storeCharges(s, c, info, back, notice) {
  const again = saved => storeCharges(s, c, info, back, saved);
  return budgetScreen(s.name, () => back(), notice, async () => {
    const [rows, found, accounts] = await Promise.all([budgetApi('transactions?select=' + TX_FIELDS + '&order=date.desc&id=in.(' + s.ids.join(',') + ')'), loadRules(), budgetApi('accounts?select=id,name,last4')]);
    return { rows, found, accounts };
  }, ({ rows, found, accounts }) => {
    const { rules, groups, cats } = found, t = rows[0];
    TX.cats = cats; TX.accounts = accounts; TX.back = again;
    if (!t) return [el('p', { className: 'note', textContent: 'These charges are gone.' })];
    const g = groupFor(t, groups, rules), r = g ? null : ruleFor(t, rules);
    // Everything has a new name or place after a rule changes, so go back to where the list is made again.
    const rename = () => g ? ruleGroup(g.id, '', back) : ruleForm(r || { pattern: patternFor(t), display_name: t.merchant, category_id: t.category_id, is_transfer: false, is_venmo: t.is_venmo, flag: null }, cats, back);
    return [el('section', { className: 'amount' }, el('h2', { className: 'num', textContent: money(s.spent) }), el('p', { textContent: (c.id ? c.name + ' · ' : '') + monthName(info.month) })),
      el('div', { className: 'rowbtns' }, button('soft', 'Rename or move all', rename), ...(c.id && !c.is_business ? [button('soft', 'Make it an item', () => billForm(null, info.bills, back, c.id, { name: s.name, amount: s.spent > 0 ? s.spent.toFixed(2) : '', match_text: s.name }))] : [])),
      el('p', { className: 'hint', textContent: 'Tap a charge to change only that one.' }), ...txDays(rows)];
  });
}
