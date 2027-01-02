// The top of Budget: the cash that can be spent until payday, then how this week is going against the plan for everyday categories.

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
  const { start, end } = weekOf(today, u.to);
  let month = 0;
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
      if (p.month === monthStart(today)) month += Math.max(0, cents(p.planned(c)) - sumOf(set, cents));
    });
    return { c, need: c.kind === 'need', plan, spent };
  });
  // When the cash until payday can't cover what the plan has left, each line shows only its part of the cash.
  const lefts = shareOut(cats.map(x => ({ id: x.c.id, need: x.need, cents: Math.max(0, x.plan - x.spent) })), Math.max(0, u.left));
  cats.forEach(x => { x.left = lefts[x.c.id]; x.over = x.spent - x.plan; });
  const plan = sumOf(cats, x => x.plan), spent = sumOf(cats, x => x.spent);
  // `need` is what the everyday plan comes to in the pay period after this one.
  return { u, months, start, end, cats: [...cats.filter(x => x.need), ...cats.filter(x => !x.need)], plan, spent, over: spent - plan, need: Math.round(month * 12 / 365 * daysBetween(u.to, u.next.to)) };
}

// `home` is the current month's plan and items, already loaded for the Budget screen.
async function loadWeek(home) {
  const today = dayKey(new Date()), data = home.info.bills, u = untilPayday(data, buildSchedule(data, today).events, today);
  const { start, end } = weekOf(today, u.to), others = [...new Set([monthStart(start), monthStart(end)])].filter(m => m !== home.plan.month);
  return weekMoney([home, ...await Promise.all(others.map(planWithItems))], u, today);
}

function weekNodes(w, refresh) {
  const { u } = w, day = d => localDay(d).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const line = x => {
    const over = x.over >= 100, short = !over && x.left < x.plan - x.spent;
    const b = el('button', { className: 'plan', type: 'button', ariaLabel: 'Open ' + x.c.name }, el('span', { className: 'txt num' },
      el('span', { className: 'catline' }, el('b', { textContent: x.c.name }), el('b', { className: over ? 'overtext' : '', textContent: over ? whole(x.over / 100) + ' over' : whole(Math.floor(x.left / 100)) + ' left' })),
      bar(x.spent, x.spent + x.left, over), el('small', { textContent: roughly(x.spent / 100) + ' spent of ' + whole(Math.floor(x.plan / 100)) + (short ? '. There isn\'t cash for all of it.' : '') })));
    b.addEventListener('click', away(() => categoryMonth(x.c, monthStart(dayKey(new Date())))));
    return el('div', { className: 'cat' }, b);
  };
  const fresh = linkBtn('Refresh', refresh);
  fresh.classList.add('fresh');
  const off = whole(Math.abs(w.over) / 100);
  return [cashHero(u, w.need), pushWarning(u, w.need), pushRow(u, backHome), u.payToday ? el('p', { className: 'hint', textContent: 'Today\'s paycheck is not in the bank yet, so it is not counted.' }) : '',
    el('p', { className: 'hint weekfunds', hidden: true }), el('p', { className: 'hint weekasof', role: 'status', textContent: 'Balances from ' + agoText(u.asOf) + '.' }),
    el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: 'This week\'s plan' }), fresh),
      w.cats.length ? el('p', { className: 'hint num' }, day(w.start) + ' to ' + day(w.end) + ': ' + whole(w.spent / 100) + ' spent of ' + whole(w.plan / 100) + ', ', el('b', { className: w.over >= 100 ? 'overtext' : '', textContent: w.over >= 100 ? off + ' over' : off + ' left' })) : el('p', { className: 'hint', textContent: 'No everyday categories with a plan yet.' }),
      w.cats.length ? listOf(w.cats.map(line)) : '')];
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
