// This week: what is left to spend on everyday categories, held to both the plan and the money really there until payday.

// Everyday categories are the ones without mostly set prices. Bills, subscriptions, funds and debts have their own dates and amounts.
function isEveryday(c, plan, info) {
  const items = setItems(c, info), planned = plan.planned(c) || 0;
  return !holdsSubs(c) && c.kind !== 'save' && !items.some(i => i.kind === 'fund') && sumOf(items, i => i.price) <= planned / 2;
}

// The days until payday, cut into weeks that end the day before it. This is the week today falls in.
function weekOf(today, to) {
  const later = Math.ceil(daysBetween(today, to) / 7) - 1, end = addDays(to, -7 * later - 1);
  return { start: addDays(end, -6), end };
}

// Shares out money that does not cover everything. Needs come before wants, and each gets its part of what it asked for.
function shareOut(asks, pool) {
  const out = {};
  [asks.filter(a => a.need), asks.filter(a => !a.need)].forEach(list => {
    const total = sumOf(list, a => a.cents), part = total > pool ? pool / total : 1;
    list.forEach(a => { out[a.id] = Math.floor(a.cents * part); });
    pool -= Math.min(pool, total);
  });
  return out;
}

// `months` holds the plan and items of every month the week touches, and `u` is the money until payday from the Bills screen.
function weekMoney(months, u, today) {
  const { start, end } = weekOf(today, u.to), free = u.free.map(c => c.a.id);
  let cashSpent = 0;
  const cats = months.find(m => m.plan.month === monthStart(today)).plan.home.filter(c => months.some(m => m.plan.planned(c)) && months.every(m => isEveryday(c, m.plan, m.info))).map(c => {
    let plan = 0, spent = 0;
    months.forEach(({ plan: p, info }) => {
      const last = monthEnd(p.month), from = start > p.month ? start : p.month, until = end < last ? end : last;
      const list = itemize(c, info), set = list.items.map(i => i.price), loose = list.stores.flatMap(s => s.ids);
      const charges = info.charges.filter(t => t.category_id === c.id && loose.includes(t.id));
      const before = sumOf(charges.filter(t => t.date < start), t => cents(t.share)), now = charges.filter(t => t.date >= start);
      // What the month had left when this week began, spread over the days it had left. The last few days of a month get only their part of a week,
      // so a category that went unused all month does not look like a big allowance for two days.
      const left = Math.max(0, cents(p.planned(c)) - sumOf(set, cents) - before);
      plan += Math.round(left * (daysBetween(from, until) + 1) / Math.max(7, daysBetween(from, last) + 1));
      spent += sumOf(now, t => cents(t.share));
      cashSpent += sumOf(now.filter(t => free.includes(t.account_id)), t => cents(t.share));
    });
    return { c, need: c.kind === 'need', plan, spent };
  });
  // Counting this week's spending back in keeps each amount steady, so it only goes down by what is spent.
  const cash = Math.max(0, Math.round((u.left + cashSpent) * 7 / daysBetween(start, u.to)));
  const spendable = Math.max(0, Math.min(u.left, cash - cashSpent));
  const ask = f => cats.map(x => ({ id: x.c.id, need: x.need, cents: f(x) }));
  const limits = shareOut(ask(x => x.plan), cash);
  const lefts = shareOut(ask(x => Math.max(0, limits[x.c.id] - x.spent)), spendable);
  // Whole dollars, rounded down, so the lines add up to the total and never promise more than there is.
  cats.forEach(x => { x.left = Math.floor(lefts[x.c.id] / 100); x.limit = limits[x.c.id]; x.over = x.spent - x.plan; });
  const planLeft = sumOf(cats, x => Math.max(0, x.plan - x.spent));
  return { u, start, end, cats: [...cats.filter(x => x.need), ...cats.filter(x => !x.need)], total: sumOf(cats, x => x.left), planLeft, tight: spendable < planLeft, used: u.left > 0 && cashSpent > cash ? cashSpent : 0, held: Math.max(0, u.left - spendable) };
}

// `home` is the current month's plan and items, already loaded for the Budget screen.
async function loadWeek(home) {
  const today = dayKey(new Date()), data = home.info.bills, u = untilPayday(data, buildSchedule(data, today).events, today);
  const { start, end } = weekOf(today, u.to), others = [...new Set([monthStart(start), monthStart(end)])].filter(m => m !== home.plan.month);
  return weekMoney([home, ...await Promise.all(others.map(planWithItems))], u, today);
}

function weekNodes(w, refresh) {
  const { u } = w, day = d => localDay(d).toLocaleDateString([], { month: 'short', day: 'numeric' }), short = u.left < 0;
  const until = u.payday ? 'payday, ' + shortDay(u.payday) : shortDay(u.to);
  const line = x => {
    const over = x.over >= 100;
    const b = el('button', { className: 'plan', type: 'button', ariaLabel: 'Open ' + x.c.name }, el('span', { className: 'txt num' },
      el('span', { className: 'catline' }, el('b', { textContent: x.c.name }), el('b', { className: over ? 'overtext' : '', textContent: over ? whole(x.over / 100) + ' over' : whole(x.left) + ' left' })),
      bar(x.spent, x.spent + x.left * 100, over), el('small', { textContent: roughly(x.spent / 100) + ' spent' + (w.tight ? ' · Plan alone allows ' : ' of ') + whole(Math.floor(x.plan / 100)) })));
    b.addEventListener('click', away(() => categoryMonth(x.c, monthStart(dayKey(new Date())))));
    return el('div', { className: 'cat' }, b);
  };
  const why = short ? 'The bills due before ' + until + ' are ' + dollars(-u.left) + ' more than you have.'
    : w.used ? 'You have spent ' + dollars(w.used) + ' this week, more than this week\'s part of your money. What is left has to last until ' + until + '.'
    : w.tight ? 'Your plan allows more, but the money in your accounts has to last until ' + until + '. Needs come first.'
    : 'You have enough for everything your plan allows this week.';
  const fresh = linkBtn('Refresh', refresh);
  fresh.classList.add('fresh');
  const notes = [w.held >= 100 && u.payday && w.end < addDays(u.to, -1) && dollars(w.held) + ' is kept for ' + day(addDays(w.end, 1)) + ' to ' + day(addDays(u.to, -1)) + '.',
    w.tight && u.canWait && dollars(u.canWait) + ' in bills can wait until ' + (u.payday ? 'payday' : 'later') + '. Holding them would free that money now, but they would come out of the next paycheck.',
    u.payToday && 'Today\'s paycheck is not in the bank yet, so it is not counted.'].filter(Boolean);
  return [el('section', { className: 'hero' + (short ? ' over' : '') }, el('p', { textContent: 'This week, ' + day(w.start) + ' to ' + day(w.end) }),
    el('h2', { className: 'num', textContent: whole(w.total) }), el('p', { textContent: 'left to spend on everyday things', style: 'margin-bottom:12px' }),
    el('div', { className: 'two num' }, el('div', {}, el('b', { textContent: whole(Math.floor(w.planLeft / 100)) }), el('p', { textContent: 'left in this week\'s plan' })),
      el('div', {}, el('b', { textContent: (short ? '−' : '') + dollars(Math.abs(u.left)) }), el('p', { textContent: 'after bills, until ' + day(u.to) }))),
    el('p', { textContent: why, style: 'margin-top:12px' })),
  el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: 'What you can spend' }), fresh),
    w.cats.length ? listOf(w.cats.map(line)) : el('p', { className: 'hint', textContent: 'No everyday categories with a plan yet.' }),
    ...notes.map(t => el('p', { className: 'hint', textContent: t })), el('p', { className: 'hint weekfunds', hidden: true }), el('p', { className: 'hint weekasof', role: 'status', textContent: 'Balances from ' + agoText(u.asOf) + '.' }))];
}

// Shows the week, and gets new charges and balances when the ones on file are old.
function weekCard(box, week) {
  const show = w => box.replaceChildren(...weekNodes(w, refresh));
  const refresh = async () => {
    const button = box.querySelector('.fresh'), say = text => { const n = box.querySelector('.weekasof'); if (n) n.textContent = text; };
    if (button.disabled) return;
    button.disabled = true; button.textContent = 'Updating…';
    let ok = false;
    try {
      ok = await refreshBanks();
      if (!box.isConnected) return;
      const funds = box.querySelector('.weekfunds'), w = await loadWeek(await planWithItems(monthStart(dayKey(new Date()))));
      if (!box.isConnected) return;
      show(w);
      if (!funds.hidden) box.querySelector('.weekfunds').replaceWith(funds);
      if (!ok) say('Not every bank could be updated, so some balances may be older. Bank accounts, under More, shows which one.');
    } catch (e) {
      if (!box.isConnected) return;
      if (e.message === 'auth') { budgetFailed(e, main.querySelector('.err')); return; }
      button.disabled = false; button.textContent = 'Refresh';
      say('Could not update. Balances are from ' + agoText(week.u.asOf) + '.');
    }
  };
  show(week);
  if (week.u.asOf && Date.now() - new Date(week.u.asOf) > FRESH_MINUTES * 60000) refresh();
}
