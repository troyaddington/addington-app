// Pushing a bill off: tap it, and its money is free until payday. A bill stops at its "Can it be late?" limit, counted from the day it was first due, unless someone overrides it.

// Reads the row again first, so a push made on the other phone is kept.
async function savePush(e, change) {
  const x = e.bill || e.sub, path = (e.bill ? 'bills' : 'subscriptions') + '?id=eq.' + x.id;
  const [now] = await budgetApi(path + '&select=pushed');
  if (!now) throw new Error('gone');
  const old = addDays(dayKey(new Date()), -120), pushed = Object.fromEntries(Object.entries(now.pushed).filter(([due]) => due >= old));
  const days = change(pushed[e.due] || []);
  if (days.length) pushed[e.due] = days; else delete pushed[e.due];
  await budgetApi(path, { method: 'PATCH', body: { pushed } });
  x.pushed = pushed;
}

// Why a bill can't be pushed to this day, or nothing when it can.
function pushLimit(e, to) {
  if (waitsUntil(e) >= to) return '';
  const payday = shortDay(to), days = waitDays(e);
  if (e.pushes.length) return e.name + ' was due ' + shortDay(e.due) + ' and was already pushed to ' + shortDay(e.day) + '. ' + (days ? 'The latest it should be paid is ' + shortDay(waitsUntil(e)) : 'It is meant to be paid on time') + ', and this would make it ' + payday + '.';
  return days ? e.name + ' can only wait until ' + shortDay(waitsUntil(e)) + ', and this would make it ' + payday + '.' : e.name + ' is meant to be paid on time.';
}

function pushBills(back) {
  const today = dayKey(new Date());
  return budgetScreen('Push a bill off', () => back(), '', async () => {
    const home = await planWithItems(monthStart(today));
    return { home, months: (await loadWeek(home)).months };
  }, ({ home, months }) => {
    const data = home.info.bills, top = el('div', { className: 'countdown', role: 'status' }), list = el('div', {}), warn = el('div', {}), err = el('p', { className: 'err', role: 'alert' });
    let asking = '', saving = false;
    const save = async (e, change) => {
      if (saving) return;
      saving = true; err.textContent = ''; asking = '';
      try { await savePush(e, change); } catch (x) {
        if (x.message === 'auth') { if (list.isConnected) budgetFailed(x, err); return; }
        err.textContent = x.message === 'gone' ? 'That bill is gone. Go back and open this again.' : 'That did not save. Check your signal and try again.';
      } finally { saving = false; }
      if (list.isConnected) draw();
    };
    const draw = () => {
      const u = untilPayday(data, buildSchedule(data, today).events, today), w = weekMoney(months, u, today), id = e => (e.bill || e.sub).id + e.due;
      top.classList.toggle('minus', u.left < 0);
      top.replaceChildren(el('b', { className: 'num', textContent: dollars(Math.abs(u.left)) }), (u.left < 0 ? ' short before ' : ' to spend until ') + shortDay(u.to), el('small', { className: 'num', textContent: 'Then the next pay ' + (u.next.left < 0 ? 'is ' + dollars(-u.next.left) + ' short for its bills' : 'has ' + dollars(u.next.left) + ' left after its bills') }));
      warn.replaceChildren(pushWarning(u, w.need));
      const push = e => save(e, days => [...days, u.to]);
      const line = e => {
        const off = u.pushed.includes(e), why = off ? '' : pushLimit(e, u.to), a = byId(data.accounts, e.account);
        const b = row({ title: e.name, icon: off ? 'check' : 'calendar', tone: off ? 'green' : '', right: dollars(e.cents), rightSmall: off ? 'Undo' : 'Push off',
          small: [off ? 'Pushed to ' + shortDay(e.day) : (e.missed ? 'Was due ' : 'Due ') + shortDay(e.day), e.pushes.length && 'First due ' + shortDay(e.due), returnedNote(e), waitDays(e) ? 'Can wait until ' + shortDay(waitsUntil(e)) : 'Meant to be paid on time',
            a && a.set_aside_for && 'Paid from money set aside for ' + a.set_aside_for + ', so this may not free anything to spend'],
          go: () => { if (off) save(e, days => days.slice(0, -1)); else if (why) { asking = asking === id(e) ? '' : id(e); draw(); } else push(e); } });
        b.setAttribute('aria-pressed', String(off));
        if (asking !== id(e) || !why) return [b];
        return [b, el('div', { className: 'stop', role: 'alert' }, el('b', { textContent: 'Past its limit' }), el('p', { textContent: why }), el('div', { className: 'rowbtns' }, button('soft', 'Push it anyway', () => push(e)), button('soft', 'Leave it', () => { asking = ''; draw(); })))];
      };
      const before = e => e.pushes.length > 1 ? e.pushes[e.pushes.length - 2] : e.due, all = [...u.due.map(e => [e.day, e]), ...u.pushed.map(e => [before(e), e])].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1].name < b[1].name ? -1 : 1).map(x => x[1]);
      const at = window.scrollY;
      list.replaceChildren(group('Bills before ' + (u.payday ? 'payday' : shortDay(u.to)), all.flatMap(line), '', all.length ? 'Tap one to push it to ' + shortDay(u.to) + '. Tap it again to undo.' : 'Nothing is due before then.'),
        u.pushed.length ? el('p', { className: 'hint', textContent: dollars(sumOf(u.pushed, e => e.cents)) + ' is pushed off, so the next paycheck pays it.' }) : '',
        el('p', { className: 'hint', textContent: 'This only changes the plan in the app. If a bill is on autopay, it will still be charged on its usual day unless you change that with the company. If it is, the app counts it as paid.' }));
      window.scrollTo(0, at);
    };
    draw();
    return [top, warn, err, list];
  });
}

// Opens the list from another screen.
const pushRow = (u, back) => u.due.length || u.pushed.length ? listOf([row({ title: 'Push a bill off', icon: 'swap', chev: true, go: away(() => pushBills(back)),
  small: [u.pushed.length && dollars(sumOf(u.pushed, e => e.cents)) + ' pushed to ' + (u.payday ? 'payday' : shortDay(u.to)), u.canWait ? dollars(u.canWait) + (u.pushed.length ? ' more' : ' in bills') + ' can wait' : ''] })]) : '';
