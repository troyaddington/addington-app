// Funds: money kept in a savings vault, what goes into each one, and the list of moves for a payday.
const loadFunds = () => budgetApi('fund_balances?select=*&order=name');
const vaultWords = text => String(text).trim().replace(/\s*\bvaults?$/i, '').trim();
const fundWhen = { every: 'a month, split across paydays', first: 'on the first payday', last: 'on the last payday' };

// What a fund gets in the plan's month. "Left" is the category's plan after its bills, subscriptions, debts and set-amount funds.
function fundAmount(f, plan, info) {
  if (f.takes === 'amount') return Number(f.amount);
  const c = byId(plan.cats, f.category_id), p = c ? plan.planned(c) || 0 : 0;
  if (f.takes === 'all' || !c) return p;
  return (setItems(c, info).find(i => i.kind === 'fund' && i.thing.id === f.id) || {}).price || 0;
}

// The paydays a fund's money comes from, with cents that do not divide going to the last one.
function fundParts(f, plan, info) {
  const days = [...new Set(plan.pay.flatMap(x => x.days))].sort(), total = cents(fundAmount(f, plan, info));
  if (!days.length || !total) return [];
  // An extra that belongs to this category comes with one person's last check, which may not be the last of all.
  const extra = plan.pay.filter(x => x.days.length && x.extras.some(s => s.category_id && s.category_id === f.category_id)).map(x => x.days[x.days.length - 1]).sort().pop();
  if (f.payday === 'first') return [{ day: days[0], cents: total }];
  if (f.payday === 'last') return [{ day: extra || days[days.length - 1], cents: total }];
  const each = Math.floor(total / days.length);
  return days.map((day, i) => ({ day, cents: i === days.length - 1 ? total - each * (days.length - 1) : each }));
}

async function planWithItems(month) {
  const [plan, info] = await Promise.all([loadPlan(month), loadItems(month)]);
  info.plan = plan;
  return { plan, info };
}

// The moves for the payday that just came, or for the next one once those are done.
async function loadPayday() {
  const today = dayKey(new Date()), month = monthStart(today);
  // Early in a month, the payday that just came can be in the month before.
  const months = await Promise.all([...(today.slice(8) <= '14' ? [monthStart(month, -1)] : []), month, monthStart(month, 1)].map(planWithItems)), funds = months[0].info.funds;
  const moves = await budgetApi('fund_moves?select=fund_id,date,amount&amount=gt.0&date=gte.' + addDays(today, -40));
  const days = [...new Set(months.flatMap(m => m.plan.pay.flatMap(x => x.days)))].sort();
  const listFor = day => {
    const next = days.find(d => d > day) || addDays(day, 14);
    return { day, moves: months.flatMap(({ plan, info }) => funds.flatMap(f => fundParts(f, plan, info).filter(p => p.day === day).map(p => ({ f, cents: p.cents,
      // Money moved the day before payday still counts for it.
      moved: cents(sumOf(moves.filter(m => m.fund_id === f.id && m.date >= addDays(day, -1) && m.date < addDays(next, -1)), m => m.amount)) })))) };
  };
  const last = days.filter(d => d <= today).pop(), now = last && listFor(last);
  // A fund made after that payday starts with the next one.
  if (now) now.moves = now.moves.filter(m => dayKey(new Date(m.f.created_at)) <= last);
  if (now && now.moves.some(m => m.moved < m.cents)) return now;
  return days.filter(d => d > today).map(listFor).find(l => l.moves.length) || null;
}

function moveRow(m) {
  const done = m.moved >= m.cents;
  return row({ icon: done ? 'check' : 'swap', tone: done ? 'green' : '', title: (done ? 'Moved ' : 'Move ') + dollars(done ? m.moved : m.cents - m.moved) + ' to ' + m.f.name, cls: done ? 'done' : '',
    small: [done ? '' : m.moved ? dollars(m.moved) + ' of ' + dollars(m.cents) + ' is there' : cleanText(m.f.vault) === cleanText(vaultWords(m.f.name)) ? '' : m.f.vault + ' Vault in SoFi'], chev: true, go: away(() => fundForm(m.f, backHome)) });
}

// The payday list and the total in funds, on the Budget screen.
async function fundCard(box, funds) {
  const open = row({ icon: 'bank', title: funds.length ? 'Funds' : 'Add a fund', small: [funds.length ? funds.map(f => f.name).join(', ') : 'Set money aside in a SoFi vault'], right: funds.length ? money(sumOf(funds, f => f.balance)) : '', chev: true,
    go: away(() => funds.length ? fundsHome() : fundForm(null, backHome)) });
  box.replaceChildren(listOf([open]));
  if (!funds.length) return;
  try {
    const list = await loadPayday();
    if (!box.isConnected || !list) return;
    const total = sumOf(list.moves, m => Math.max(0, m.cents - m.moved));
    const note = main.querySelector('.weekfunds');
    if (note && total && list.day <= dayKey(new Date())) { note.textContent = 'The ' + dollars(total) + ' still to move into your funds is not taken out of this.'; note.hidden = false; }
    box.prepend(el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: 'Payday, ' + shortDay(list.day) }), el('span', { className: 'num sum', textContent: total ? dollars(total) + ' to move' : 'All moved' })),
      listOf(list.moves.map(moveRow)), el('p', { className: 'hint', textContent: 'Make these moves in the SoFi app. Each one checks itself off after the bank updates.' })));
  } catch (e) { /* The funds themselves are still listed. */ }
}

function fundsHome(notice) {
  const month = monthStart(dayKey(new Date()));
  return budgetScreen('Funds', backHome, notice, () => planWithItems(month), ({ plan, info }) => [
    el('section', { className: 'amount' }, el('h2', { className: 'num', textContent: money(sumOf(info.funds, f => f.balance)) }), el('p', { textContent: 'set aside in SoFi vaults' })),
    group('Your funds', info.funds.map(f => row({ title: f.name, small: [money(fundAmount(f, plan, info)) + ' ' + fundWhen[f.payday], (byId(plan.cats, f.category_id) || {}).name], right: money(f.balance), chev: true, go: () => fundForm(f, fundsHome) })),
      linkBtn('Add', () => fundForm(null, fundsHome)), 'SoFi does not share vault balances, so each one is worked out from the moves in and out. Tap one to correct it.')]);
}

// `start` fills in a new fund, such as one made from a transaction.
function fundForm(f, back, start) {
  const title = f ? f.name : 'Add a fund';
  return budgetScreen(title, () => back(), '', async () => {
    const [cats, checks, fresh, moves] = await Promise.all([budgetApi('budget_categories?select=*&order=sort_order,name'), budgetApi('paycheck_splits?select=category_id&month_end=is.true'),
      f ? budgetApi('fund_balances?select=*&id=eq.' + f.id) : [], f ? budgetApi('fund_moves?select=transaction_id,date,amount&order=date.desc&limit=12&fund_id=eq.' + f.id) : []]);
    return { cats, checks, now: fresh[0], moves };
  }, ({ cats, checks, now, moves }) => {
    if (f && !now) return [el('p', { className: 'note', textContent: 'This fund is gone.' })];
    const v = now || Object.assign({ name: '', vault: '', category_id: '', takes: 'amount', amount: '', payday: '', balance: '' }, start);
    const hasExtra = id => checks.some(s => s.category_id && s.category_id === id);
    const name = el('input', { value: v.name, maxLength: 80, required: true, placeholder: 'Medical expenses' });
    const vault = el('input', { value: v.vault, maxLength: 80, placeholder: 'Same as the name' });
    const cat = pickList(v.category_id, [['', 'No category'], ...cats.map(c => [c.id, c.name])]);
    const takes = pickList(v.takes, [['left', 'What is left after the items'], ['all', 'The whole category plan'], ['amount', 'A set amount']]);
    const amount = el('input', { value: v.amount === null ? '' : v.amount, inputMode: 'decimal', maxLength: 12, placeholder: '0' });
    const when = pickList(v.payday || (hasExtra(v.category_id) ? 'last' : 'every'), [['every', 'Every payday, split evenly'], ['first', 'The first payday of the month'], ['last', 'The last payday of the month']]);
    const balance = el('input', { value: now ? now.balance : '', inputMode: 'decimal', maxLength: 12, placeholder: 'Worked out from past moves' });
    const amountField = field('Amount each month', amount), swap = () => { amountField.hidden = takes.value !== 'amount'; };
    takes.addEventListener('change', swap);
    swap();
    let chosen = !!(v.payday);
    when.addEventListener('change', () => { chosen = true; });
    cat.addEventListener('change', () => { if (!chosen) when.value = hasExtra(cat.value) ? 'last' : 'every'; });
    const err = el('p', { className: 'err', role: 'alert' }), save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
    const form = el('form', { className: 'evform' }, field('Name', name), field('Vault name in SoFi', vault, 'Use the same name as the vault. The app looks for transfers like “To Medical expenses Vault”.'), field('Category', cat),
      field('What goes in each month', takes), amountField, field('When', when), field('In it now', balance, 'Change this if SoFi shows a different balance, like after interest.'), err, save);
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      err.textContent = '';
      const sum = dollarText(amount), held = dollarText(balance), words = vaultWords(vault.value) || vaultWords(name.value);
      if (!name.value.trim() || !cleanText(words)) { err.textContent = 'Add a name.'; return; }
      if (takes.value === 'amount' && !isDollars(sum)) { err.textContent = 'Enter an amount, like 50.'; return; }
      if (takes.value !== 'amount' && !cat.value) { err.textContent = 'Choose a category, or use a set amount.'; return; }
      if (held && !isDollars(held.replace(/^-/, ''))) { err.textContent = 'Enter what is in it, like 250.'; return; }
      const body = { name: name.value.trim(), vault: words, category_id: cat.value || null, takes: takes.value, amount: takes.value === 'amount' ? Number(sum) : null, payday: when.value };
      const rows = await busy(save, 'Saving…', async () => {
        const [saved] = await budgetApi(f ? 'funds?id=eq.' + f.id : 'funds', { method: f ? 'PATCH' : 'POST', body });
        // A balance typed in is made true by changing only what the moves do not show.
        if (saved && held && !(now && cents(held) === cents(now.balance))) {
          const [b] = await budgetApi('fund_balances?select=balance,adjust&id=eq.' + saved.id);
          await budgetApi('funds?id=eq.' + saved.id, { method: 'PATCH', body: { adjust: (cents(b.adjust) + cents(held) - cents(b.balance)) / 100 } });
        }
        return [saved].filter(Boolean);
      });
      if (!rows || !form.isConnected) return;
      if (rows.length) back('Saved.'); else err.textContent = 'That did not save. Go back and open it again.';
    });
    if (!f) return [form];
    return [form, group('Moves in and out', moves.map(m => row({ title: m.amount > 0 ? 'Put in' : 'Taken out', small: [fmtDate(m.date)], right: (m.amount > 0 ? '+' : '−') + money(Math.abs(m.amount)), rightCls: m.amount > 0 ? 'in' : '' })), '', moves.length ? '' : 'None yet. They show up after the bank updates.'),
      deleteButton('Remove this fund', async () => {
        await budgetApi('funds?id=eq.' + f.id, { method: 'DELETE' });
        if (form.isConnected) back('Removed. The money in SoFi was not touched.');
      })];
  });
}

// A new fund from a transaction. A vault transfer gives the vault's own name.
function fundFrom(t, back) {
  const m = String(t.raw_merchant || '').match(/\b(?:to|from)\s+(.+?)\s+vault\b/i), name = m ? m[1].trim() : txName(t);
  return fundForm(null, back, { name, vault: name, category_id: t.category_id || '', amount: Math.abs(t.amount).toFixed(2) });
}
