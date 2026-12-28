// The Claude helper: balances the month, researches a charge, and answers questions. It only suggests; nothing changes until someone taps.
const HELPER_ERR = {
  not_set_up: 'The Claude helper is not set up yet. It needs its key in Supabase.',
  bad_key: 'Claude did not accept the key saved in Supabase. Check that it was copied in full and is still active.',
  no_credit: 'The Claude account is out of credit. Add some in the Claude Console.',
  limit: 'The Claude account has hit its limit. Wait a minute, then check the spending limit in the Claude Console.',
  rejected: 'Claude turned the request down. This usually means the Claude account is out of credit. Check it in the Claude Console.',
  daily_cap: 'The helper has been used 20 times in the last day, which is its limit. Try again later.',
  too_slow: 'That took too long. Try again, or ask something smaller.',
  no_answer: 'Claude could not finish an answer. Try again, or word it differently.',
  person_payment: 'Payments between people are never sent to Claude, so it can\'t look this one up.',
  no_wording: 'The bank gave no wording for this charge, so there is nothing to look up.',
  no_budget: 'There are no budget categories yet.',
  not_member: 'This login has not been given access to the family budget yet.'
};
const helperErrText = code => HELPER_ERR[code] || 'Could not reach Claude. Check your signal and try again.';
const helperApi = (action, data) => serverApi('helper', action, Object.assign({ today: dayKey(new Date()) }, data || {}));

// Runs one request, showing that it is working, and puts any problem next to the button that started it.
async function helperRun(btn, err, work) {
  const old = btn.textContent;
  err.textContent = '';
  btn.disabled = true; btn.textContent = 'Claude is thinking…';
  const wait = el('p', { className: 'filenote', role: 'status', textContent: 'This can take a minute or two. Keep the app open.' });
  btn.after(wait);
  try { await work(); }
  catch (e) {
    if (!btn.isConnected) return;
    if (e.message === 'auth') budgetFailed(e, err); else err.textContent = helperErrText(e.code);
  } finally { wait.remove(); btn.disabled = false; btn.textContent = old; }
}

// What the calendar still expects this month.
async function helperUpcoming() {
  const today = dayKey(new Date());
  const kinds = { bill: 'bill', sub: 'subscription', pay: 'payday' };
  return buildSchedule(await loadBills(), today).events
    .filter(e => !e.paidOn && e.day.slice(0, 7) === today.slice(0, 7))
    .map(e => ({ day: e.day, kind: kinds[e.kind], name: e.kind === 'pay' ? 'Paycheck' : e.name, amount: e.cents / 100 }));
}

function claudeHelper() {
  budgetGo('Ask Claude', moreMenu, 'more');
  const planErr = el('p', { className: 'err', role: 'alert' });
  const plan = el('div', { style: 'margin-top:12px' });
  const go = el('button', { className: 'btn', textContent: 'Balance this month' });
  go.addEventListener('click', () => helperRun(go, planErr, async () => {
    const out = await helperApi('balance', { upcoming: await helperUpcoming() });
    if (plan.isConnected) { plan.replaceChildren(...planCards(out)); showHelperUse(use); }
  }));

  const ask = el('textarea', { maxLength: 500, required: true, placeholder: 'How much did we spend eating out since October?' });
  const askErr = el('p', { className: 'err', role: 'alert' });
  const send = el('button', { className: 'btn', type: 'submit', textContent: 'Ask' });
  const answer = el('div', { style: 'margin-top:12px' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Your question', ask), askErr, send);
  form.addEventListener('submit', ev => {
    ev.preventDefault();
    const question = ask.value.trim();
    if (!question || send.disabled) return;
    ask.blur();
    helperRun(send, askErr, async () => {
      const out = await helperApi('ask', { question, upcoming: await helperUpcoming() });
      if (answer.isConnected) { answer.replaceChildren(el('div', { className: 'rec' }, el('b', { textContent: question }), el('p', { textContent: out.answer }))); showHelperUse(use); }
    });
  });

  const use = el('p', { className: 'filenote' });
  main.append(
    el('section', { className: 'hubsec' }, el('h2', { textContent: 'Balance the budget' }), el('p', { className: 'filenote', textContent: 'Claude looks at this month and suggests changes to your usual plan. You choose which ones to use.' }), planErr, go, plan),
    el('section', { className: 'hubsec' }, el('h2', { textContent: 'Ask a question' }), form, answer),
    el('p', { className: 'filenote', textContent: 'Claude can be wrong, so check anything important. When you tap a button, merchant names, dates, amounts, targets, bills and debts are sent to Anthropic. Account numbers, notes and payments between people are not.' }), use);
  showHelperUse(use);
}

async function showHelperUse(box) {
  try {
    const first = new Date(); first.setDate(1); first.setHours(0, 0, 0, 0);
    const rows = await budgetApi('helper_uses?select=cost&created_at=gte.' + first.toISOString());
    box.textContent = 'Used ' + rows.length + (rows.length === 1 ? ' time' : ' times') + ' this month, about ' + money(rows.reduce((sum, r) => sum + Number(r.cost), 0)) + '.';
  } catch (e) { /* Only a nicety. */ }
}

function planCards(out) {
  const cards = out.changes.map(c => {
    const err = el('p', { className: 'err', role: 'alert' });
    const use = el('button', { className: 'btn soft small', style: 'flex:none', textContent: 'Apply' });
    use.addEventListener('click', async () => {
      err.textContent = '';
      use.disabled = true; use.textContent = 'Saving…';
      try {
        // Only if the target is still what Claude saw, so a change made on the other phone is never lost.
        const rows = await budgetApi('budget_categories?id=eq.' + c.id + '&monthly_target=' + (c.from === null ? 'is.null' : 'eq.' + c.from), { method: 'PATCH', body: { monthly_target: c.to } });
        if (rows.length) { use.textContent = '✓ Applied'; return; }
        err.textContent = 'This target was changed since Claude looked. Tap Balance this month again.';
      } catch (e) {
        if (!use.isConnected) return;
        if (e.message === 'auth') { budgetFailed(e, err); return; }
        err.textContent = 'That did not save. Check your signal and try again.';
      }
      use.disabled = false; use.textContent = 'Apply';
    });
    return el('div', { className: 'rec' }, el('div', { className: 'top' }, el('b', { textContent: c.name + ': ' + (c.from === null ? 'no target' : money(c.from)) + ' → ' + money(c.to) }), use), el('p', { textContent: c.why }), err);
  });
  const change = out.changes.reduce((sum, c) => sum + c.to - (c.from || 0), 0);
  return [
    el('div', { className: 'rec' }, el('b', { textContent: out.headline }), el('p', { textContent: out.details })),
    ...(cards.length ? [el('p', { className: 'day', textContent: 'Suggested targets' }), ...cards, el('p', { className: 'filenote', textContent: (Math.abs(change) < 0.005 ? 'Applying all of these keeps your total target the same.'
      : 'Applying all of these ' + (change > 0 ? 'raises' : 'lowers') + ' your total target by ' + money(Math.abs(change)) + '.') + ' These change your usual plan, not months you planned by hand.' })]
      : [el('p', { className: 'filenote', textContent: 'No target changes suggested.' })]),
    ...(out.tips.length ? [el('p', { className: 'day', textContent: 'Ideas for this month' }), ...out.tips.map(t => el('div', { className: 'rec' }, el('p', { textContent: t })))] : [])];
}

// The button on a transaction. `fill` puts the suggestion in the form below, where it is saved like any other fix.
function researchCharge(t, fill) {
  if (t.is_venmo) return '';
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {});
  const go = el('button', { className: 'btn soft', textContent: 'What is this charge?' });
  const sure = { sure: 'Claude is sure', likely: 'Likely, but check', unsure: 'Not sure' };
  go.addEventListener('click', () => helperRun(go, err, async () => {
    const out = await helperApi('research', { id: t.id });
    if (!box.isConnected) return;
    const use = el('button', { className: 'btn soft', style: 'margin-top:10px', textContent: 'Use this name and category' });
    use.addEventListener('click', () => fill(out));
    box.replaceChildren(el('div', { className: 'rec' }, el('b', { textContent: out.name }), el('p', { textContent: sure[out.confidence] + (out.category ? ' · ' + out.category : '') }), el('p', { textContent: out.what }),
      ...out.links.map(l => el('p', {}, el('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', textContent: l.title || l.url }))), use));
  }));
  return el('div', { className: 'evform', style: 'margin-top:10px' }, go, err, box);
}
