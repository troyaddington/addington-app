// The monthly plan: money coming in, what each category gets, and when the debts are gone.
const monthEnd = month => addDays(monthStart(month, 1), -1);
const sumOf = (list, f) => list.reduce((sum, x) => sum + Number(f(x) || 0), 0);
// Paychecks end in odd cents, so a plan within a dollar of zero is done.
const isZero = n => Math.abs(n) < 1;
const whole = n => Number(n).toLocaleString([], { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
let planView = 'left';

// Each paycheck's paydays in a month and what each one brings: the real deposits once they are in, and the expected amount before.
function monthPay(paychecks, month, payments) {
  return paychecks.map(p => {
    const days = p.anchor_date ? dueDates({ frequency: 'every 2 weeks', anchor_date: p.anchor_date }, month, monthEnd(month)) : [];
    const checks = days.map(day => {
      const lines = paydayLines(p, day, payments);
      return { day, total: sumOf(lines, l => l.cents) / 100, arrived: lines.length > 0 && lines.every(l => l.paidOn), extras: lines.flatMap(l => l.split.month_end ? [l.split] : l.extras) };
    });
    return { p, days, checks, extras: p.paycheck_splits.filter(s => s.month_end && Number(s.amount)) };
  });
}

// Everything the plan needs for one month. `planned` is null for a category nobody has given an amount.
async function loadPlan(month) {
  const [cats, plans, paychecks, payments] = await Promise.all([budgetApi('budget_categories?select=*&order=sort_order,name'),
    budgetApi('month_plans?select=category_id,amount&month=eq.' + month), budgetApi('paychecks?select=*,paycheck_splits(*)&order=who'), budgetApi('schedule_payments?select=*')]);
  return makePlan(month, cats, plans, paychecks, payments);
}
function makePlan(month, cats, plans, paychecks, payments) {
  const own = id => plans.find(p => p.category_id === id);
  const planned = c => { const o = own(c.id), n = o ? o.amount : c.monthly_target; return n === null ? null : Number(n); };
  const home = cats.filter(c => !c.is_business), pay = monthPay(paychecks, month, payments);
  const other = Number((own(null) || {}).amount || 0);
  const income = sumOf(pay, x => sumOf(x.checks, k => k.total)) + other, total = sumOf(home, planned);
  return { month, cats, home, paychecks, pay, own, planned, other, income, total, left: income - total };
}

// Categories in their groups. A group sits where its first category does.
function sections(cats) {
  const out = [];
  cats.forEach(c => {
    const name = c.section || 'Everything else';
    let s = out.find(x => x.name === name);
    if (!s) out.push(s = { name, cats: [] });
    s.cats.push(c);
  });
  return out;
}

function leftText(left) { return isZero(left) ? 'Every dollar has a job' : left > 0 ? 'left to budget' : 'more planned than coming in'; }

function planHero(plan, months) {
  const { left } = plan;
  return el('section', { className: 'hero' }, months, el('h2', { textContent: isZero(left) ? '$0' : whole(Math.abs(left)) }), el('p', { textContent: isZero(left) ? 'left to budget. ' + leftText(left) + '.' : leftText(left) }),
    bar(plan.total, plan.income, left <= -1), el('p', { className: 'num', textContent: whole(plan.total) + ' planned of ' + whole(plan.income) + ' coming in' }),
    button('', 'Plan ' + shortMonth(plan.month), () => planMonth(plan.month)));
}
const shortMonth = month => localDay(month).toLocaleDateString([], { month: 'long' });

function incomeGroup(plan, info) {
  const day = d => localDay(d).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const rows = plan.pay.flatMap(x => [
    ...(x.days.length ? [] : [row({ title: x.p.who + '\'s paychecks', small: [x.p.anchor_date ? 'No payday this month' : 'No payday set'], right: '$0', go: away(() => paycheckForm(x.p, info.bills, backHome)) })]),
    ...x.checks.map(k => row({ title: x.p.who + '\'s paycheck', small: [day(k.day), ...(k.arrived ? ['Arrived'] : k.extras.map(s => 'Includes ' + money(s.amount) + ((byId(plan.cats, s.category_id) || {}).name ? ' for ' + byId(plan.cats, s.category_id).name : ' extra')))],
      right: money(k.total), go: away(() => paycheckForm(x.p, info.bills, backHome)) }))]);
  rows.push(row({ title: 'Other money', small: [plan.other ? 'Just this month' : 'Tap to add side income or a refund'], right: plan.other ? whole(plan.other) : '', chev: !plan.other, go: away(() => otherMoney(plan)) }), row({ title: 'Add a paycheck', chev: true, go: away(() => paycheckForm(null, info.bills, backHome)) }));
  return planGroup('Money coming in', whole(plan.income), rows);
}
const planGroup = (title, total, rows) => el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: title }), el('span', { className: 'num sum', textContent: total })), listOf(rows));

// The Planned / Spent / Left switch and the groups under it.
function planGroups(plan, used, open, info) {
  const box = el('div', {});
  const over = n => whole(Math.abs(n)) + ' over';
  const amount = (p, s) => planView === 'planned' ? (p === null ? 'No plan' : whole(p)) : planView === 'spent' ? whole(s) : p === null ? (s ? over(s) : 'No plan') : s - p >= 1 ? over(p - s) : whole(Math.max(0, p - s));
  const tabs = [['planned', 'Planned'], ['spent', 'Spent'], ['left', 'Left']].map(([id, text]) => {
    const b = el('button', { type: 'button', textContent: text });
    b.addEventListener('click', () => { planView = id; draw(); });
    return [id, b];
  });
  const line = c => {
    const p = plan.planned(c), s = used(c.id), bad = s - (p || 0) >= 1;
    const b = el('button', { className: 'plan', type: 'button', ariaLabel: 'Open ' + c.name }, el('span', { className: 'txt num' },
      el('span', { className: 'catline' }, el('b', { textContent: c.name }), el('b', { className: bad && planView === 'left' ? 'overtext' : '', textContent: amount(p, s) })), bar(s, p || s, bad)));
    b.addEventListener('click', away(() => open(c)));
    return el('div', { className: 'cat' }, b, itemLines(c, p, info));
  };
  const draw = () => {
    tabs.forEach(([id, b]) => b.setAttribute('aria-pressed', String(id === planView)));
    const nodes = sections(plan.home).map(g => planGroup(g.name, amount(sumOf(g.cats, plan.planned), sumOf(g.cats, c => used(c.id))), g.cats.map(line)));
    if (used(null)) nodes.push(planGroup('Other charges', whole(used(null)), [el('div', { className: 'cat' }, row({ title: 'No category', small: ['Tap to sort these'], right: whole(used(null)), go: away(() => open({ id: null, name: 'No category', monthly_target: null })) }), itemLines({ id: null, name: '' }, null, info))]));
    box.replaceChildren(...nodes);
  };
  draw();
  const newCategory = away(() => categoryForm(null, plan.cats, backHome));
  const toggle = linkBtn('', () => { showItems = !showItems; try { localStorage.setItem('budgetItems', showItems ? 'on' : 'off'); } catch (e) {} label(); });
  const label = () => { toggle.textContent = showItems ? 'Hide items' : 'Show items'; document.body.classList.toggle('noitems', !showItems); };
  label();
  return [el('div', { className: 'switch', role: 'group', ariaLabel: 'Show' }, ...tabs.map(t => t[1])), el('div', { className: 'toggle' }, linkBtn('+ Add a category', newCategory), toggle), box, button('soft', 'Add a category', newCategory)];
}

const KINDS = [['need', 'Needs', 'A need'], ['want', 'Wants', 'A want'], ['save', 'Savings & debt', 'Savings or debt']];
function monthSoFar(plan, used, current) {
  const spent = sumOf(plan.home, c => used(c.id)) + used(null), left = plan.total - spent;
  const line = ([kind, name]) => {
    const cats = plan.home.filter(c => c.kind === kind);
    if (!cats.length) return '';
    const s = sumOf(cats, c => used(c.id)), t = sumOf(cats, plan.planned), over = s - t >= 1;
    return el('div', { className: 'sofar ' + kind }, el('span', { className: 'catline' }, el('b', { textContent: name }), el('b', { className: over ? 'overtext' : '', textContent: over ? whole(s - t) + ' over' : whole(Math.max(0, t - s)) + ' left' })),
      bar(s, t || s, over), el('small', { className: 'num', textContent: whole(s) + ' of ' + whole(t) }));
  };
  return el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: current ? shortMonth(plan.month) + ' so far' : shortMonth(plan.month) + ' spending' }), el('span', { className: 'num sum', textContent: left <= -1 ? whole(-left) + ' over' : whole(Math.max(0, left)) + ' left over' })),
    el('div', { className: 'list pad' }, ...KINDS.map(line), el('p', { className: 'filenote num', textContent: whole(spent) + ' spent of ' + whole(plan.total) + ' planned' })));
}

// Every category's amount on one screen, counting down to zero while you type.
function planMonth(month, focus) {
  return budgetScreen('Plan ' + shortMonth(month), budgetHome, '', async () => { const [plan, info] = await Promise.all([loadPlan(month), loadItems(month)]); info.plan = plan; return Object.assign(plan, { info }); }, plan => {
    const fields = plan.home.map(c => ({ c, was: plan.planned(c), input: el('input', { value: plan.planned(c) === null ? '' : plan.planned(c), inputMode: 'decimal', maxLength: 12, placeholder: '0', ariaLabel: c.name }) }));
    const top = el('div', { className: 'countdown', role: 'status' }), err = el('p', { className: 'err', role: 'alert' });
    const count = () => {
      const left = plan.income - sumOf(fields, f => isDollars(dollarText(f.input)) ? dollarText(f.input) : 0);
      top.replaceChildren(el('b', { className: 'num', textContent: isZero(left) ? '$0' : whole(Math.abs(left)) }), ' ' + leftText(left));
      top.classList.toggle('minus', left <= -1);
      top.classList.toggle('done', isZero(left));
    };
    const line = f => {
      const { c } = f, usual = c.monthly_target === null ? null : Number(c.monthly_target), list = setItems(c, plan.info).filter(i => i.price !== null && (i.kind !== 'fund' || i.thing.takes === 'amount')), extra = plan.pay.flatMap(x => x.days.length ? x.extras.filter(s => s.category_id === c.id).map(s => whole(s.amount) + ' comes from ' + x.p.who + '\'s last check') : []);
      f.input.addEventListener('input', count);
      return el('label', { className: 'row' }, el('span', { className: 'txt' }, el('b', { textContent: c.name }), ...[plan.own(c.id) && 'Usually ' + (usual === null ? 'no plan' : whole(usual)), list.length && (list.length === 1 ? 'Its bill is ' : list.length + ' items add up to ') + money(sumOf(list, i => i.price)), ...extra].filter(Boolean).map(t => el('small', { textContent: t }))), f.input);
    };
    const saver = (cls, text, every) => {
      const b = button(cls, text, () => {
        err.textContent = '';
        if (fields.some(f => dollarText(f.input) && !isDollars(dollarText(f.input)))) { err.textContent = 'Use amounts like 250.'; return; }
        const now = f => dollarText(f.input) === '' ? null : Number(dollarText(f.input));
        // For every month, amounts that were already different this month are left alone unless they were changed here.
        const plans = fields.filter(f => now(f) !== f.was).map(f => ({ category_id: f.c.id, amount: every ? now(f) : now(f) === (f.c.monthly_target === null ? null : Number(f.c.monthly_target)) ? null : now(f) || 0 }));
        if (!plans.length) { budgetHome(); return; }
        busy(b, 'Saving…', async () => {
          await budgetApi('rpc/save_plan', { method: 'POST', body: { p_month: month, p_plans: plans, p_every: every } });
          if (b.isConnected) budgetHome(every ? 'Saved for every month.' : 'Saved for ' + shortMonth(month) + ' only.');
        });
      });
      return b;
    };
    count();
    if (focus) setTimeout(() => { const f = fields.find(x => x.c.id === focus); if (f && f.input.isConnected) { f.input.scrollIntoView({ block: 'center' }); f.input.focus(); } });
    return [top, el('p', { className: 'hint', textContent: whole(plan.income) + ' is coming in. Give all of it a job until this says $0.' }),
      ...sections(plan.home).map(s => el('section', { className: 'group planner' }, el('div', { className: 'head' }, el('h2', { textContent: s.name })), listOf(s.cats.map(c => line(fields.find(f => f.c === c)))))),
      err, el('div', { className: 'evform' }, saver('', 'Save for ' + shortMonth(month) + ' only', false), saver('soft', 'Save for every month', true)),
      linkBtn('Add or change categories', () => categories(() => planMonth(month)))];
  });
}

function otherMoney(plan) {
  budgetGo('Other money', () => backHome());
  const amount = el('input', { value: plan.other || '', inputMode: 'decimal', maxLength: 12, placeholder: '0' });
  const err = el('p', { className: 'err', role: 'alert' }), save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, field('Extra money coming in during ' + monthName(plan.month), amount, 'Counts in this month\'s plan only. Paychecks are already included.'), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = dollarText(amount);
    if (text && !isDollars(text)) { err.textContent = 'Enter an amount, like 250.'; return; }
    await busy(save, 'Saving…', async () => {
      await budgetApi('rpc/save_plan', { method: 'POST', body: { p_month: plan.month, p_plans: [{ category_id: null, amount: Number(text) || null }], p_every: false } });
      if (form.isConnected) backHome('Saved.');
    });
  });
  main.append(form);
}

// Takes planned money from one category and gives it to another, for one month.
function moveMoney(c, month, back) {
  return budgetScreen('Move money', () => back(), '', () => loadPlan(month), plan => {
    const label = x => x.name + ' (' + whole(plan.planned(x) || 0) + ' planned)';
    const from = pickList('', [['', 'Choose'], ...plan.home.filter(x => x.id !== c.id && plan.planned(x)).map(x => [x.id, label(x)])]);
    const amount = el('input', { inputMode: 'decimal', maxLength: 12, required: true, placeholder: '0' });
    const err = el('p', { className: 'err', role: 'alert' }), save = el('button', { className: 'btn', type: 'submit', textContent: 'Move it' });
    const form = el('form', { className: 'evform' }, field('Move to ' + c.name + ' from', from), field('Amount', amount, 'Changes ' + shortMonth(month) + ' only.'), err, save);
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      err.textContent = '';
      const text = dollarText(amount), a = byId(plan.cats, from.value), b = byId(plan.cats, c.id);
      if (!a) { err.textContent = 'Choose where it comes from.'; return; }
      if (!isDollars(text) || !Number(text)) { err.textContent = 'Enter an amount, like 50.'; return; }
      if (cents(text) > cents(plan.planned(a))) { err.textContent = a.name + ' only has ' + money(plan.planned(a)) + ' planned.'; return; }
      const to = (x, by) => ({ category_id: x.id, amount: (cents(plan.planned(x)) + by) / 100 });
      await busy(save, 'Saving…', async () => {
        await budgetApi('rpc/save_plan', { method: 'POST', body: { p_month: month, p_plans: [to(a, -cents(text)), to(b, cents(text))], p_every: false } });
        if (form.isConnected) back('Moved ' + money(text) + ' from ' + a.name + '.');
      });
    });
    return [form];
  });
}

// ---- When the debts are gone ----

const loadDebts = async () => {
  const [list, bills] = await Promise.all([budgetApi('debt_balances?select=*&order=current_balance'), budgetApi('bills?select=*&active=is.true')]);
  return { list, bills };
};

// Payments come on the matching bill's dates, or once a month when there is no bill.
function debtDates(d, bills, today) {
  const words = cleanText(d.match_text || d.name), to = addDays(today, 366 * 40);
  const b = bills.find(x => cleanText(x.match_text) === words) || bills.find(x => x.type === 'debt payment' && (hasWords(x.name, words) || hasWords(d.name, x.match_text)));
  const dates = b ? dueDates(b, addDays(today, 1), to) : [];
  return dates.length ? dates : dueDates({ frequency: 'monthly', due_day: Number((d.last_paid || today).slice(8)) }, addDays(today, 1), to);
}

// Pays every debt on its own dates. With `roll`, a finished debt's payment goes to the smallest one left.
function payoff(list, bills, today, roll) {
  const open = list.filter(d => Number(d.current_balance) > 0 && Number(d.payment) > 0).map(d => ({ id: d.id, left: cents(d.current_balance), pay: cents(d.payment), dates: debtDates(d, bills, today) }));
  const done = {};
  const events = open.flatMap(d => d.dates.map(day => ({ day, d }))).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
  for (const { day, d } of events) {
    let sum = d.pay;
    const take = x => { const n = Math.min(sum, x.left); x.left -= n; sum -= n; if (!x.left && !done[x.id]) done[x.id] = day; };
    if (d.left) take(d);
    while (roll && sum) { const next = open.filter(x => x.left).sort((a, b) => a.left - b.left)[0]; if (!next) break; take(next); }
    if (open.every(x => !x.left)) break;
  }
  return { done, last: open.length && open.every(d => done[d.id]) ? Object.values(done).sort().pop() : '' };
}

function debtSummary({ list, bills }) {
  const today = dayKey(new Date()), owed = list.filter(d => Number(d.current_balance) > 0);
  const plain = payoff(list, bills, today, false), rolled = payoff(list, bills, today, true);
  const months = plain.last && rolled.last ? (localDay(plain.last).getFullYear() - localDay(rolled.last).getFullYear()) * 12 + localDay(plain.last).getMonth() - localDay(rolled.last).getMonth() : 0;
  return { owed, plain, rolled, months, total: sumOf(owed, d => d.current_balance), start: sumOf(list, d => Math.max(d.start_balance, d.current_balance)), waiting: owed.filter(d => !Number(d.payment)).map(d => d.name) };
}

// The short version on the Budget screen.
async function debtCard(box) {
  try {
    const s = debtSummary(await loadDebts());
    if (!box.isConnected || !s.owed.length) return;
    const b = el('button', { className: 'row', type: 'button' }, badge('card'), el('span', { className: 'txt num' }, el('b', { textContent: s.plain.last ? 'Debt-free in ' + monthName(s.plain.last) : 'Debts' }), bar(s.start - s.total, s.start), el('small', { textContent: whole(s.total) + ' to go' })), el('span', { className: 'chev', textContent: '›', ariaHidden: 'true' }));
    b.addEventListener('click', () => debts());
    box.replaceChildren(listOf([b]));
  } catch (e) { /* Shown in full on the Debts screen, with its own message. */ }
}
