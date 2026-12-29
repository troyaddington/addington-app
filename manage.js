// Managing the setup: the More menu, rules, categories and paychecks.
function moreMenu() {
  budgetGo('More', showHome, 'more');
  const item = (title, text, ic, go) => row({ title, small: [text], icon: ic, chev: true, go });
  main.append(
    group('Money', [item('Debts', 'Payoff dates and what is owed', 'card', () => debts()), item('Funds', 'Money set aside in SoFi vaults', 'bank', () => fundsHome()), item('Bank accounts', 'Balances and connections', 'bank', () => bankAccounts()), item('Ask Claude', 'Balance the month, ask questions', 'spark', () => claudeHelper())]),
    group('Setup', [item('Rules', 'How charges are named and sorted', 'rules', () => rulesHome()), item('Categories & groups', 'Add, rename, reorder or remove', 'pie', () => categories(moreMenu)),
      item('Paychecks', 'Who, how much and when', 'pay', () => paychecks(moreMenu)), item('Bills', 'Add or change what is due', 'calendar', () => billsCalendar()), item('Subscriptions', 'Prices, renewals and status', 'repeat', () => subscriptions())]),
    button('quiet', 'Sign out of Budget', budgetSignOut));
  main.lastChild.style.marginTop = '12px';
}

// ---- Rules ----

// These follow clean_text(), classify() and dated_group() in the database, so the app can show which rule applies and what one would match.
const cleanText = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hasWords = (raw, pattern) => !!cleanText(pattern) && (' ' + cleanText(raw)).includes(' ' + cleanText(pattern));
const sameCents = (a, b) => cents(a) === cents(b);
function ruleFor(t, rules) {
  return rules.filter(r => hasWords(t.raw_merchant, r.pattern) && (r.amount === null || sameCents(r.amount, Math.abs(t.amount))))
    .sort((a, b) => (b.amount !== null) - (a.amount !== null) || cleanText(b.pattern).length - cleanText(a.pattern).length || (a.id < b.id ? -1 : 1))[0];
}
function groupFor(t, groups, rules) {
  if (t.amount <= 0 || t.is_transfer || rules.some(r => r.amount !== null && sameCents(r.amount, t.amount) && hasWords(t.raw_merchant, r.pattern))) return undefined;
  return groups.filter(g => hasWords(t.raw_merchant, g.pattern) || cleanText(t.bank_merchant) === cleanText(g.name)).sort((a, b) => b.pattern.length - a.pattern.length)[0];
}
// The same wording save_fix() would pick: the bank's name for the merchant, or the words before the first long number.
function patternFor(t) {
  const name = cleanText(t.bank_merchant);
  if (!t.is_venmo && name.length >= 3 && hasWords(t.raw_merchant, name)) return t.bank_merchant;
  const words = cleanText(String(t.raw_merchant || '').split(' | ')[0]).replace(/(^| )[a-z]*[0-9]{3,}.*$/, '').trim();
  return (words.length >= 3 ? words : cleanText(t.raw_merchant)).toUpperCase().slice(0, 80);
}

const TREAT = [['normal', 'Count it as usual'], ['transfer', 'Moved between our own accounts'], ['venmo', 'Venmo (keep out of totals)'], ['Reimbursed', 'Reimbursed'], ['Not my money', 'Not my money']];
const treatOf = r => r.is_transfer ? 'transfer' : r.flag && r.flag !== 'Normal' ? r.flag : r.is_venmo ? 'venmo' : 'normal';
const RULES = { search: '', scroll: 0 };

async function loadRules() {
  const [rules, groups, cats] = await Promise.all([budgetApi('merchant_rules?select=*'), budgetApi('dated_groups?select=*,dated_rules(*)&order=name'), budgetApi('budget_categories?select=*&order=sort_order,name')]);
  return { rules, groups, cats };
}

// Applies changed rules to past charges. The rule itself is already saved, so a failure here is only a note.
async function resort(patterns) {
  try {
    let n = 0;
    for (const p of patterns) n += await budgetApi('rpc/resort_transactions', { method: 'POST', body: { p_pattern: p } });
    return n ? ' ' + n + (n === 1 ? ' past charge was updated.' : ' past charges were updated.') : '';
  } catch (e) {
    if (e.message === 'auth') throw e;
    return ' Past charges could not be updated yet. Open the rule and tap Save to try again.';
  }
}

function rulesHome(notice, again) {
  return budgetScreen('Rules', moreMenu, notice, loadRules, ({ rules, groups, cats }) => {
    const search = el('input', { type: 'search', value: RULES.search, placeholder: 'Search rules', maxLength: 60, ariaLabel: 'Search rules' });
    const box = el('div', {});
    const nameOf = r => r.display_name || r.pattern;
    const line = r => {
      const c = byId(cats, r.category_id), treat = treatOf(r);
      const result = treat === 'normal' ? (c ? c.name : 'Bank\'s own category') : treat === 'transfer' ? 'Transfer' : treat === 'venmo' ? 'Venmo' + (c ? ' · ' + c.name : '') : treat;
      return row({ title: nameOf(r), small: [result, 'Has “' + r.pattern + '”' + (r.amount === null ? '' : ' for exactly ' + money(r.amount))], pill: r.alert, icon: treat !== 'normal' ? 'swap' : catIcon(c || { name: '' }), chev: true,
        go: () => { RULES.scroll = window.scrollY; ruleForm(r, cats, saved => rulesHome(saved, true)); } });
    };
    const draw = () => {
      const words = cleanText(RULES.search);
      const shown = rules.filter(r => !words || cleanText([nameOf(r), r.pattern, (byId(cats, r.category_id) || {}).name].join(' ')).includes(words)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
      box.replaceChildren(shown.length ? listOf(shown.map(line)) : el('p', { className: 'note', textContent: words ? 'No rule matches that.' : 'No rules yet.' }));
    };
    search.addEventListener('input', () => { RULES.search = search.value; draw(); });
    draw();
    if (again) setTimeout(() => { if (box.isConnected) window.scrollTo(0, RULES.scroll); });
    return [el('p', { className: 'hint', textContent: 'Rules name and sort charges for you. Anything you fixed by hand stays the way you left it.' }),
      button('', 'Add a rule', () => ruleForm(null, cats, rulesHome)),
      group('Same name, different things', groups.map(g => row({ title: g.name, icon: 'tag', chev: true, go: () => ruleGroup(g.id), small: [g.dated_rules.length + (g.dated_rules.length === 1 ? ' rule' : ' rules') + ', told apart by amount and date'] })),
        linkBtn('Add', () => ruleGroupForm(null, cats)), groups.length ? '' : 'For a company that bills many things under one name.'),
      group('When no rule matches', [row({ title: 'Bank types', icon: 'bank', chev: true, small: ['Where new stores go the first time'], go: () => bankTypes() })]),
      el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: 'Store rules' }), el('span', { className: 'filenote', textContent: rules.length })), search, el('div', { style: 'height:10px' }), box)];
  }, 'more');
}

// `r` is a saved rule, a starting point without an id, or null for a blank one.
function ruleForm(r, cats, back) {
  const saved = !!(r && r.id);
  budgetGo(saved ? 'Edit rule' : 'New rule', () => back());
  const v = Object.assign({ pattern: '', amount: null, display_name: '', category_id: '', flag: null, is_transfer: false, is_venmo: false, is_fee: false, alert: '' }, r || {});
  const pattern = el('input', { value: v.pattern, maxLength: 80, required: true, autocapitalize: 'none' });
  const amount = el('input', { value: v.amount === null ? '' : v.amount, inputMode: 'decimal', maxLength: 12, placeholder: 'Any amount' });
  const name = el('input', { value: v.display_name || '', maxLength: 80, placeholder: 'The bank\'s name for it' });
  const treat = pickList(treatOf(v), TREAT);
  const cat = pickList(v.category_id, [['', 'Use the bank\'s own category'], ...cats.map(c => [c.id, c.name])]);
  const alert = el('input', { value: v.alert || '', maxLength: 80, placeholder: 'No warning' });
  const fee = el('input', { type: 'checkbox', checked: v.is_fee });
  const catField = field('Category', cat);
  const swap = () => { catField.hidden = treat.value === 'transfer'; };
  treat.addEventListener('change', swap);
  swap();
  const preview = el('div', {});
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save rule' });
  const form = el('form', { className: 'evform' }, field('When the bank\'s wording has', pattern, 'Capital letters and punctuation don\'t matter.'), field('Only for this exact amount', amount), preview,
    field('Show it as', name), catField, field('How to count it', treat),
    moreOptions(v.alert || v.is_fee, field('Always flag it with this warning', alert), el('label', { className: 'check' }, fee, 'This is a fee')), err, save);

  // Shows what the rule would catch, so a word that is too common is easy to spot.
  let turn = 0, wait;
  const look = async () => {
    const mine = ++turn, words = cleanText(pattern.value), sum = dollarText(amount);
    if (words.length < 3 || (sum && !isDollars(sum))) { preview.replaceChildren(); return; }
    try {
      const found = await budgetApi('transactions?select=date,amount,merchant,raw_merchant,accounts!inner(duplicate_of)&accounts.duplicate_of=is.null&raw_merchant=ilike.' + encodeURIComponent('*' + words.split(' ').join('*') + '*') + (sum ? '&amount=in.(' + sum + ',-' + sum + ')' : '') + '&order=date.desc&limit=1000');
      if (mine !== turn || !preview.isConnected) return;
      const hits = found.filter(t => hasWords(t.raw_merchant, words));
      preview.replaceChildren(el('div', { className: 'rec', style: 'margin:0' }, el('b', { textContent: hits.length ? 'Matches ' + hits.length + (hits.length === 1 ? ' charge' : ' charges') + ' so far' : 'Nothing matches yet' }),
        ...hits.slice(0, 3).map(t => el('p', { textContent: fmtDate(t.date) + ' · ' + txAmount(t) + ' · ' + t.raw_merchant }))));
    } catch (e) { if (mine === turn) preview.replaceChildren(); }
  };
  [pattern, amount].forEach(i => i.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(look, 400); }));

  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const sum = dollarText(amount);
    if (cleanText(pattern.value).length < 3) { err.textContent = 'Use at least 3 letters or numbers from the bank\'s wording.'; return; }
    if (sum && !isDollars(sum)) { err.textContent = 'Enter an amount like 9.99, or leave it empty.'; return; }
    const kind = treat.value;
    const body = { pattern: pattern.value.trim(), amount: sum ? Number(sum) : null, display_name: name.value.trim() || null, category_id: kind === 'transfer' ? null : cat.value || null, is_transfer: kind === 'transfer',
      is_venmo: kind === 'venmo', flag: ['Reimbursed', 'Not my money'].includes(kind) ? kind : null, is_fee: fee.checked, alert: alert.value.trim() || null };
    await busy(save, 'Saving…', async () => {
      const rows = await budgetApi(saved ? 'merchant_rules?id=eq.' + r.id : 'merchant_rules', { method: saved ? 'PATCH' : 'POST', body });
      if (!rows.length) { err.textContent = 'This rule no longer exists. Go back and add it again.'; return; }
      const note = await resort(saved && cleanText(r.pattern) !== cleanText(body.pattern) ? [r.pattern, body.pattern] : [body.pattern]);
      if (form.isConnected) back('Saved.' + note);
    });
  });
  main.append(form);
  look();
  if (!saved) return;
  main.append(deleteButton('Delete this rule', async () => {
    await budgetApi('merchant_rules?id=eq.' + r.id, { method: 'DELETE' });
    const note = await resort([r.pattern]);
    if (form.isConnected) back('Deleted.' + note);
  }));
}

// On a transaction: which rule sorted it, with a way to change it or make one.
async function txRule(t) {
  const box = el('div', {});
  main.append(box);
  try {
    const { rules, groups, cats } = await loadRules();
    if (!box.isConnected) return;
    const g = groupFor(t, groups, rules), r = g ? null : ruleFor(t, rules);
    const back = saved => TX.back(saved);
    const line = g ? row({ title: g.name + ' rules', small: ['Told apart by amount and date'], icon: 'rules', chev: true, go: () => ruleGroup(g.id, '', back) })
      : r ? row({ title: 'Edit the rule for ' + (r.display_name || r.pattern), small: ['Has “' + r.pattern + '”' + (r.amount === null ? '' : ' for exactly ' + money(r.amount))], icon: 'rules', chev: true, go: () => ruleForm(r, cats, back) })
        : row({ title: 'Make a rule for charges like this', small: ['No rule covers it yet'], icon: 'rules', chev: true, go: () => ruleForm({ pattern: patternFor(t), display_name: t.merchant, category_id: t.category_id, is_transfer: t.is_transfer, is_venmo: t.is_venmo, flag: null }, cats, back) });
    box.append(group('Rule', [line], '', t.edited ? 'You fixed this one by hand, so rules leave it alone.' : ''));
  } catch (e) { box.remove(); }
}

// A company that bills many things under one name.
function ruleGroup(id, notice, back) {
  const leave = back || rulesHome;
  const again = saved => ruleGroup(id, saved, back);
  return budgetScreen('Rules', () => leave(), notice, async () => Object.assign(await loadRules(), { subs: await budgetApi('subscriptions?select=id,name&order=name') }), ({ groups, cats, subs }) => {
    const g = byId(groups, id);
    if (!g) return [el('p', { className: 'note', textContent: 'These rules no longer exist.' })];
    titleEl.textContent = g.name;
    const days = r => r.day_from === null ? 'Any day' : (r.month ? new Date(2000, r.month - 1, 1).toLocaleDateString([], { month: 'long' }) + ' ' : 'Day ') + r.day_from + (r.day_to === r.day_from ? '' : ' to ' + r.day_to) + (r.month ? ', once a year' : '');
    const line = r => row({ title: r.label || 'Ask me what it is', right: money(r.amount), icon: r.day_from === null ? 'help' : catIcon(byId(cats, r.category_id) || { name: '' }), go: () => datedRuleForm(r, g, cats, subs, again),
      small: [days(r), r.ends_on && 'Ends ' + fmtDate(r.ends_on), r.watch && 'Warns if it is missing or the price changes'], pill: r.alert });
    const sorted = g.dated_rules.slice().sort((a, b) => a.amount - b.amount || (a.day_from || 99) - (b.day_from || 99));
    return [el('p', { className: 'hint', textContent: 'Each charge with “' + g.pattern + '” is matched by its amount and the day it was bought, give or take 4 days. Anything else is named “' + g.name + ' – one-off”.' }),
      el('div', { className: 'rowbtns' }, button('', 'Add a rule', () => datedRuleForm(null, g, cats, subs, again)), button('soft', 'Settings', () => ruleGroupForm(g, cats, again))),
      sorted.length ? listOf(sorted.map(line)) : el('p', { className: 'note', textContent: 'No rules yet. Add one for each thing they bill.' })];
  }, 'more');
}

function ruleGroupForm(g, cats, back) {
  budgetGo(g ? g.name : 'New company', () => back ? back() : rulesHome());
  const name = el('input', { value: g ? g.name : '', maxLength: 40, required: true });
  const pattern = el('input', { value: g ? g.pattern : '', maxLength: 80, required: true, autocapitalize: 'none' });
  const cat = pickList(g && g.one_off_category, [['', 'No category'], ...cats.map(c => [c.id, c.name])]);
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, ...(g ? [] : [el('p', { className: 'hint', textContent: 'Use this for a company like Apple that bills many things under one name.' })]), field('Company', name),
    field('When the bank\'s wording has', pattern), field('Category for one-off charges', cat, 'Used when none of its rules fit.'), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    if (!name.value.trim()) { err.textContent = 'Add the company name.'; return; }
    if (cleanText(pattern.value).length < 3) { err.textContent = 'Use at least 3 letters or numbers from the bank\'s wording.'; return; }
    await busy(save, 'Saving…', async () => {
      const [row] = await budgetApi(g ? 'dated_groups?id=eq.' + g.id : 'dated_groups', { method: g ? 'PATCH' : 'POST', body: { name: name.value.trim(), pattern: pattern.value.trim(), one_off_category: cat.value || null } });
      if (!row) { err.textContent = 'This no longer exists. Go back and add it again.'; return; }
      // Everything is sorted again, because charges the old wording covered may now belong elsewhere.
      const note = await resort([null]);
      if (form.isConnected) back ? back('Saved.' + note) : ruleGroup(row.id, 'Saved.' + note);
    });
  });
  main.append(form);
  if (!g) return;
  main.append(deleteButton('Delete ' + g.name + ' and its rules', async () => {
    await budgetApi('dated_groups?id=eq.' + g.id, { method: 'DELETE' });
    // Yearly charges were spread over 12 months by these rules. Any that other rules still cover are spread again by the sort.
    await budgetApi('transactions?covers_ahead=is.true&edited=is.false', { method: 'PATCH', body: { covers_ahead: false, periods_covered: 1 } });
    const note = await resort([null]);
    if (form.isConnected) rulesHome('Deleted.' + note);
  }));
}

// Rows of a name and an amount, for a charge made of several things.
function partsEditor(parts) {
  const box = el('div', { style: 'display:grid;gap:8px' });
  const add = p => {
    const name = el('input', { value: p.name || '', maxLength: 80, placeholder: 'Name', ariaLabel: 'Part name' });
    const amount = el('input', { value: p.amount || '', inputMode: 'decimal', maxLength: 12, placeholder: '0.00', ariaLabel: 'Part amount' });
    const drop = el('button', { type: 'button', textContent: '×', ariaLabel: 'Remove this part' });
    const line = el('div', { className: 'pair' }, name, amount, drop);
    drop.addEventListener('click', () => line.remove());
    line.read = () => ({ name: name.value.trim(), text: dollarText(amount) });
    box.append(line);
  };
  (parts || []).forEach(add);
  const more = button('soft small', 'Add a part', () => add({}));
  more.type = 'button';
  // Gives the parts, null for none, or a message when they don't add up.
  const read = total => {
    const list = [...box.children].map(l => l.read()).filter(p => p.name || p.text);
    if (!list.length) return null;
    if (list.length < 2 || list.some(p => !p.name || !isDollars(p.text))) return 'A combined charge needs at least two parts, each with a name and an amount.';
    if (list.reduce((sum, p) => sum + cents(p.text), 0) !== cents(total)) return 'The parts have to add up to ' + money(total) + '.';
    return list.map(p => ({ name: p.name, amount: Number(p.text) }));
  };
  return { node: el('div', { className: 'evform' }, box, more), read };
}

function datedRuleForm(r, g, cats, subs, back) {
  budgetGo(r ? 'Edit rule' : 'New rule', () => back());
  const v = r || { label: '', amount: '', day_from: '', day_to: '', month: null, category_id: (cats.find(c => /subscri/i.test(c.name)) || {}).id, watch: false };
  const amount = el('input', { value: v.amount, inputMode: 'decimal', maxLength: 12, required: true });
  const label = el('input', { value: v.label || '', maxLength: 80 });
  const when = pickList(r && r.day_from === null ? 'any' : v.month ? 'yearly' : 'monthly', [['monthly', 'Every month, around the same day'], ['yearly', 'Once a year'], ['any', 'No set day. Ask me each time']]);
  const month = pickList(v.month || new Date().getMonth() + 1, [...Array(12)].map((x, i) => [i + 1, new Date(2000, i, 1).toLocaleDateString([], { month: 'long' })]));
  const from = el('input', { type: 'number', inputMode: 'numeric', min: 1, max: 31, value: v.day_from || '' });
  const to = el('input', { type: 'number', inputMode: 'numeric', min: 1, max: 31, value: v.day_to || '', placeholder: 'Same day' });
  const cat = pickList(v.category_id, [['', 'No category'], ...cats.map(c => [c.id, c.name])]);
  const sub = pickList(v.subscription_id, [['', 'None'], ...subs.map(s => [s.id, s.name])]);
  const watch = el('input', { type: 'checkbox', checked: v.watch });
  const alert = el('input', { value: v.alert || '', maxLength: 80, placeholder: 'No warning' });
  const ends = el('input', { type: 'date', value: v.ends_on || '' });
  const after = el('input', { value: v.after_alert || '', maxLength: 80, placeholder: 'Needs review' });
  const parts = partsEditor(v.parts);
  const monthField = field('Month', month), dayFields = el('div', { className: 'two' }, field('From day', from), field('To day', to));
  const watchField = el('label', { className: 'check' }, watch, 'Warn us if it is missing or the price changes');
  const dated = el('div', { className: 'evform' }, field('Last date it should bill', ends), field('Warning if it bills after that', after), field('Subscription it belongs to', sub));
  const swap = () => { const any = when.value === 'any'; monthField.hidden = when.value !== 'yearly'; [dayFields, watchField, dated].forEach(n => { n.hidden = any; }); };
  when.addEventListener('change', swap);
  swap();
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save rule' });
  const form = el('form', { className: 'evform' }, field('Exact amount', amount), field('What it is', label), field('When it bills', when), monthField, dayFields, field('Category', cat), watchField,
    moreOptions(v.alert || v.ends_on || v.parts, field('Always flag it with this warning', alert), dated, el('div', { className: 'filenote', textContent: 'If this charge is really several things, list them here.' }), parts.node), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const sum = dollarText(amount), any = when.value === 'any', a = Number(from.value), b = Number(to.value || from.value), day = n => Number.isInteger(n) && n >= 1 && n <= 31;
    if (!isDollars(sum) || !Number(sum)) { err.textContent = 'Enter the exact amount, like 9.99.'; return; }
    if (!any && !label.value.trim()) { err.textContent = 'Add what it is.'; return; }
    if (!any && !(day(a) && day(b))) { err.textContent = 'Days have to be from 1 to 31.'; return; }
    const split = parts.read(Number(sum));
    if (typeof split === 'string') { err.textContent = split; return; }
    const body = { amount: Number(sum), label: label.value.trim() || null, day_from: any ? null : a, day_to: any ? null : b, month: when.value === 'yearly' ? Number(month.value) : null, category_id: cat.value || null,
      subscription_id: any ? null : sub.value || null, watch: !any && watch.checked, alert: alert.value.trim() || null, ends_on: any ? null : ends.value || null, after_alert: any ? null : after.value.trim() || null, parts: split };
    await busy(save, 'Saving…', async () => {
      const rows = await budgetApi(r ? 'dated_rules?id=eq.' + r.id : 'dated_rules', { method: r ? 'PATCH' : 'POST', body: r ? body : Object.assign({ group_id: g.id }, body) });
      if (!rows.length) { err.textContent = 'This rule no longer exists. Go back and add it again.'; return; }
      const note = await resort([g.pattern]);
      if (form.isConnected) back('Saved.' + note);
    });
  });
  main.append(form);
  if (!r) return;
  if (g.dated_rules.length < 2) { main.append(el('p', { className: 'hint danger', textContent: 'This is the only rule here. To remove it, go back, tap Settings and delete ' + g.name + '.' })); return; }
  main.append(deleteButton('Delete this rule', async () => {
    await budgetApi('dated_rules?id=eq.' + r.id, { method: 'DELETE' });
    const note = await resort([g.pattern]);
    if (form.isConnected) back('Deleted.' + note);
  }));
}

// Where a charge goes when no rule matches, by the type of store the bank reports.
const TYPE_NAMES = { FOOD_AND_DRINK: 'Restaurants and other food', FOOD_AND_DRINK_GROCERIES: 'Grocery stores', GENERAL_MERCHANDISE: 'Other stores', GENERAL_MERCHANDISE_SUPERSTORES: 'Superstores', GENERAL_MERCHANDISE_DISCOUNT_STORES: 'Discount stores',
  GENERAL_MERCHANDISE_CONVENIENCE_STORES: 'Convenience stores', ENTERTAINMENT: 'Entertainment', ENTERTAINMENT_TV_AND_MOVIES: 'TV and movies', ENTERTAINMENT_MUSIC_AND_AUDIO: 'Music and audio', GENERAL_SERVICES: 'Other services',
  GENERAL_SERVICES_INSURANCE: 'Insurance', GENERAL_SERVICES_STORAGE: 'Storage', GENERAL_SERVICES_EDUCATION: 'Education', RENT_AND_UTILITIES: 'Utilities', RENT_AND_UTILITIES_RENT: 'Rent', HOME_IMPROVEMENT: 'Home improvement', MEDICAL: 'Medical',
  PERSONAL_CARE: 'Personal care', TRANSPORTATION: 'Gas and transportation', TRAVEL: 'Travel', GOVERNMENT_AND_NON_PROFIT: 'Government and nonprofits', BANK_FEES: 'Bank fees' };
const typeName = p => TYPE_NAMES[p] || (p.charAt(0) + p.slice(1).toLowerCase()).replace(/_/g, ' ');

function bankTypes(notice) {
  return budgetScreen('When no rule matches', rulesHome, notice, async () => ({ types: await budgetApi('category_defaults?select=*'), cats: await budgetApi('budget_categories?select=*&order=sort_order,name') }), ({ types, cats }) => {
    const picks = types.map(t => ({ t, name: typeName(t.plaid_prefix), pick: pickList(t.category_id, cats.map(c => [c.id, c.name])) })).sort((a, b) => a.name.localeCompare(b.name));
    const save = button('', 'Save', () => busy(save, 'Saving…', async () => {
      const changed = picks.filter(p => p.pick.value !== p.t.category_id);
      for (const p of changed) {
        await budgetApi('category_defaults?plaid_prefix=eq.' + p.t.plaid_prefix, { method: 'PATCH', body: { category_id: p.pick.value } });
        p.t.category_id = p.pick.value;
      }
      const note = await resort([null]);
      if (save.isConnected) rulesHome('Saved.' + note);
    }));
    return [el('p', { className: 'hint', textContent: 'The first time a store shows up, the bank says what type it is. Choose the category each type goes to.' }), el('div', { className: 'evform' }, ...picks.map(p => field(p.name, p.pick)), save)];
  }, 'more');
}

// ---- Categories ----

function categories(back, notice) {
  const again = saved => categories(back, saved);
  return budgetScreen('Categories', () => back(), notice, () => budgetApi('budget_categories?select=*&order=sort_order,name'), cats => {
    const box = el('div', { style: 'margin-top:20px' }), err = main.querySelector('.err');
    let saving = Promise.resolve();
    const move = (list, i, by) => {
      const a = cats.indexOf(list[i]), b = cats.indexOf(list[i + by]);
      [cats[a], cats[b]] = [cats[b], cats[a]];
      draw(); keep();
    };
    const keep = () => {
      const ids = cats.map(c => c.id);
      // One at a time, so quick taps are saved in the order they were made.
      saving = saving.then(() => budgetApi('rpc/order_categories', { method: 'POST', body: { p_ids: ids } })).then(() => { err.textContent = ''; }, e => {
        if (!box.isConnected) return;
        if (e.message === 'auth') budgetFailed(e, err); else err.textContent = 'The new order did not save. Check your signal and try again.';
      });
    };
    // Moves a whole group past its neighbor. The order is kept one category at a time, so the list is laid out again.
    const moveGroup = (groups, i, by) => {
      [groups[i], groups[i + by]] = [groups[i + by], groups[i]];
      cats.splice(0, cats.length, ...groups.flatMap(g => g.cats), ...cats.filter(c => c.is_business));
      draw(); keep();
    };
    const lines = list => list.map((c, i) => {
      const arrow = (text, by, label) => { const b = el('button', { type: 'button', textContent: text, ariaLabel: label + ' ' + c.name, disabled: !list[i + by] }); b.addEventListener('click', () => move(list, i, by)); return b; };
      const open = row({ title: c.name, icon: catIcon(c), small: [c.monthly_target === null ? 'No plan yet' : money(c.monthly_target) + ' a month'], go: () => categoryForm(c, cats, again) });
      return el('div', { className: 'mrow' }, open, el('span', { className: 'mover' }, arrow('↑', -1, 'Move up'), arrow('↓', 1, 'Move down')));
    });
    const draw = () => {
      const home = cats.filter(c => !c.is_business), business = cats.filter(c => c.is_business);
      const total = home.reduce((sum, c) => sum + Number(c.monthly_target || 0), 0);
      const groups = sections(home);
      const arrows = i => el('span', { className: 'mover' }, ...[['↑', -1, 'Move up group '], ['↓', 1, 'Move down group ']].map(([text, by, label]) => {
        const b = el('button', { type: 'button', textContent: text, ariaLabel: label + groups[i].name, disabled: !groups[i + by] });
        b.addEventListener('click', () => moveGroup(groups, i, by));
        return b;
      }));
      box.replaceChildren(el('p', { className: 'hint', textContent: 'These add up to ' + money(total) + ' in a usual month.' }), ...groups.map((g, i) => group(g.name, lines(g.cats), el('span', { className: 'headbtns' }, ...(g.cats[0].section ? [linkBtn('Rename', () => renameGroup(g.name, groups, again))] : []), arrows(i)))), ...(business.length ? [group('Business', lines(business), '', 'Kept out of household totals.')] : []));
    };
    draw();
    return [button('', 'Add a category', () => categoryForm(null, cats, again)), box];
  });
}

function renameGroup(old, groups, back) {
  budgetGo('Rename group', () => back());
  const name = el('input', { value: old, maxLength: 40, required: true }), err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' }), form = el('form', { className: 'evform' }, field('Group name', name), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = name.value.trim();
    if (!text) { err.textContent = 'Add a name.'; return; }
    if (text !== old && groups.some(g => g.name === text)) { err.textContent = 'There is already a group with that name.'; return; }
    const rows = await busy(save, 'Saving…', () => budgetApi('budget_categories?section=eq.' + encodeURIComponent(old), { method: 'PATCH', body: { section: text } }));
    if (rows && form.isConnected) back('Saved.');
  });
  main.append(form);
}

function categoryForm(c, cats, back) {
  budgetGo(c ? c.name : 'New category', () => back());
  const name = el('input', { value: c ? c.name : '', maxLength: 40, required: true });
  const target = el('input', { value: c && c.monthly_target !== null ? c.monthly_target : '', inputMode: 'decimal', maxLength: 12, placeholder: 'No plan yet' });
  const business = el('input', { type: 'checkbox', checked: !!(c && c.is_business) });
  const names = sections(cats.filter(x => !x.is_business && x.section)).map(s => s.name);
  const section = pickList(c ? c.section : '', [['', 'Everything else'], ...names.map(n => [n, n]), ['+', 'New group…']]);
  const fresh = el('input', { maxLength: 40, placeholder: 'Group name' });
  const kind = pickList(c ? c.kind : 'need', KINDS.map(k => [k[0], k[2]]));
  const sectionField = field('Group', section), freshField = field('New group', fresh), kindField = field('Counts as', kind);
  const swap = () => { [sectionField, kindField].forEach(n => { n.hidden = business.checked; }); freshField.hidden = business.checked || section.value !== '+'; };
  [business, section].forEach(n => n.addEventListener('change', swap));
  swap();
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, field('Usual plan for a month', target), field('Name', name), sectionField, freshField, kindField, el('label', { className: 'check' }, business, 'Business (keep out of household totals)'), err, save);
  if (!c) form.prepend(form.children[1]);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = dollarText(target);
    if (!name.value.trim()) { err.textContent = 'Add a name.'; return; }
    if (text && !isDollars(text)) { err.textContent = 'Enter an amount, like 250.'; return; }
    const body = { name: name.value.trim(), monthly_target: text ? Number(text) : null, is_business: business.checked, section: (section.value === '+' ? fresh.value.trim() : section.value) || null, kind: kind.value };
    if (!c) body.sort_order = Math.max(0, ...cats.map(x => x.sort_order)) + 10;
    const rows = await busy(save, 'Saving…', () => budgetApi(c ? 'budget_categories?id=eq.' + c.id : 'budget_categories', { method: c ? 'PATCH' : 'POST', body }));
    if (!rows || !form.isConnected) return;
    if (!rows.length) { err.textContent = 'This category no longer exists. Go back and add it again.'; return; }
    if (c) Object.assign(c, rows[0]);
    back('Saved.');
  });
  main.append(form);
  const others = cats.filter(x => !c || x.id !== c.id);
  if (!c || !others.length) return;
  const into = pickList('', [['', 'Choose'], ...others.map(x => [x.id, x.name])]);
  const del = deleteButton('Delete this category', async () => {
    if (!into.value) { err.textContent = 'Choose where its charges should go first.'; err.scrollIntoView({ block: 'center' }); return; }
    err.textContent = '';
    await budgetApi('rpc/remove_category', { method: 'POST', body: { p_id: c.id, p_into: into.value } });
    if (form.isConnected) categories(moreMenu, 'Deleted. Everything in it was moved.');
  });
  del.prepend(el('div', { className: 'evform' }, field('To delete it, move its charges, rules and bills to', into)));
  main.append(del);
}

// ---- Paychecks ----

function paychecks(back, notice) {
  const again = saved => paychecks(back, saved);
  return budgetScreen('Paychecks', () => back(), notice, loadBills, data => {
    const today = dayKey(new Date());
    const line = p => {
      const next = p.anchor_date && dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, today, addDays(today, 14))[0];
      return row({ title: p.who, icon: 'pay', tone: 'green', right: money(sumOf(p.paycheck_splits.filter(s => !s.month_end), s => s.amount)), go: () => paycheckForm(p, data, again),
        small: [next ? 'Next ' + shortDay(next) : 'No payday set', ...p.paycheck_splits.slice().sort((a, b) => a.month_end - b.month_end).map(s => money(s.amount) + (s.month_end ? ' extra on the last check of the month, into ' : ' into ') + (acctText(byId(data.accounts, s.account_id)) || 'no account chosen'))] });
    };
    return [button('', 'Add a paycheck', () => paycheckForm(null, data, again)), data.paychecks.length ? group('Every 2 weeks', data.paychecks.map(line)) : el('p', { className: 'note', textContent: 'No paychecks yet.' })];
  });
}

function paycheckForm(p, data, back) {
  budgetGo(p ? p.who + '\'s paycheck' : 'New paycheck', () => back());
  const who = el('input', { value: p ? p.who : '', maxLength: 40, required: true });
  const date = el('input', { type: 'date', value: (p && p.anchor_date) || '', required: true });
  const match = el('input', { value: (p && p.match_text) || '', maxLength: 80 });
  const accounts = data.accounts.filter(a => !a.duplicate_of && !['brokerage', 'roth'].includes(a.type));
  const box = el('div', { style: 'display:grid;gap:8px' });
  const add = s => {
    const account = pickList(s.account_id, [['', 'Choose account'], ...accounts.map(a => [a.id, acctText(a) + (a.owner ? ' (' + a.owner + ')' : '')])]);
    account.ariaLabel = 'Account';
    const amount = el('input', { value: s.amount || '', inputMode: 'decimal', maxLength: 12, placeholder: '0.00', ariaLabel: 'Amount' });
    const drop = el('button', { type: 'button', textContent: '×', ariaLabel: 'Remove this account' });
    const line = el('div', { className: 'pair' }, account, amount, drop);
    drop.addEventListener('click', () => line.remove());
    line.read = () => ({ account_id: account.value, text: dollarText(amount) });
    box.append(line);
  };
  const usual = p ? p.paycheck_splits.filter(s => !s.month_end) : [];
  (usual.length ? usual : [{}]).forEach(add);
  const extra = (p && p.paycheck_splits.find(s => s.month_end)) || {};
  const extraAmount = el('input', { value: extra.amount || '', inputMode: 'decimal', maxLength: 12, placeholder: 'None' });
  const extraAccount = pickList(extra.account_id, [['', 'Choose account'], ...accounts.map(a => [a.id, acctText(a)])]);
  const extraFor = pickList(extra.category_id, [['', 'Anything'], ...data.cats.filter(c => !c.is_business).map(c => [c.id, c.name])]);
  const more = button('soft small', 'Add another account', () => add({}));
  more.type = 'button';
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, field('Whose paycheck', who), field('Any payday', date, 'The rest follow every 2 weeks.'), el('div', { className: 'filenote', textContent: 'Where it lands, and how much goes to each' }), box, more,
    field('Name in Transactions', match, 'The app uses words from it to see when the money has arrived.'),
    moreOptions(extra.amount, field('Extra on the last check of each month', extraAmount), field('The extra lands in', extraAccount), field('Set aside for', extraFor)), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const splits = [...box.children].map(l => l.read()).filter(s => s.account_id || s.text);
    if (!who.value.trim()) { err.textContent = 'Add whose paycheck it is.'; return; }
    if (!date.value) { err.textContent = 'Choose a payday.'; return; }
    if (!splits.length || splits.some(s => !s.account_id || !isDollars(s.text))) { err.textContent = 'Each line needs an account and an amount.'; return; }
    const more = dollarText(extraAmount), list = splits.map(s => ({ account_id: s.account_id, amount: Number(s.text) }));
    if (more && !(isDollars(more) && extraAccount.value)) { err.textContent = 'The extra needs an amount and an account.'; return; }
    if (Number(more)) list.push({ account_id: extraAccount.value, amount: Number(more), month_end: true, category_id: extraFor.value || null });
    const id = await busy(save, 'Saving…', () => budgetApi('rpc/save_paycheck', { method: 'POST', body: { p_id: p ? p.id : null, p_who: who.value, p_anchor: date.value, p_match: match.value, p_splits: list } }));
    if (id && form.isConnected) back('Saved.');
  });
  main.append(form);
  if (!p) return;
  main.append(deleteButton('Delete this paycheck', async () => {
    await budgetApi('paychecks?id=eq.' + p.id, { method: 'DELETE' });
    if (form.isConnected) back('Deleted.');
  }));
}
