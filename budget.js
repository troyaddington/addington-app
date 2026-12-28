// Budget section. Bank data lives in Supabase behind a personal login, separate from the family passcode.
// The publishable key is meant to be public; the database only answers signed-in family members.
const BUDGET_URL = '';
const BUDGET_KEY = '';

const money = n => Number(n || 0).toLocaleString([], { style: 'currency', currency: 'USD' });
let budgetSession = null;
let budgetRefreshing = null;
// This file loads before the main script defines `store`, so it reads storage directly.
try { budgetSession = JSON.parse(localStorage.getItem('budgetSession')); } catch (e) {}

function saveBudgetSession(s) {
  budgetSession = s;
  try { s ? localStorage.setItem('budgetSession', JSON.stringify(s)) : localStorage.removeItem('budgetSession'); } catch (e) {}
}

async function budgetToken(grant, body) {
  const res = await fetch(BUDGET_URL + '/auth/v1/token?grant_type=' + grant, {
    method: 'POST', headers: { apikey: BUDGET_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error('auth'); e.status = res.status; throw e; }
  saveBudgetSession({ access: out.access_token, refresh: out.refresh_token, expires: Date.now() + out.expires_in * 1000 });
}

// Several requests can find the session expired at once; they share one refresh, because each refresh token works once.
function refreshBudget() {
  if (!budgetRefreshing) {
    budgetRefreshing = budgetToken('refresh_token', { refresh_token: budgetSession.refresh }).finally(() => { budgetRefreshing = null; });
  }
  return budgetRefreshing;
}

async function budgetApi(path, opts) {
  if (!budgetSession) { const e = new Error('auth'); e.status = 401; throw e; }
  if (budgetSession.expires < Date.now() + 60000) await refreshBudget();
  const o = opts || {};
  const res = await fetch(BUDGET_URL + '/rest/v1/' + path, {
    method: o.method || 'GET',
    headers: { apikey: BUDGET_KEY, Authorization: 'Bearer ' + budgetSession.access, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  if (!res.ok) { const e = new Error(res.status === 401 ? 'auth' : 'request'); e.status = res.status; throw e; }
  return res.json();
}

function budgetFailed(e, err) {
  // Only a rejected login signs you out. A lost signal or a server fault does not.
  if (e.message === 'auth' && e.status < 500 && e.status !== 429) { saveBudgetSession(null); budgetSignIn('Please sign in again.'); return; }
  err.textContent = 'Could not load the budget. Check your signal and try again.';
}

function showBudget() {
  if (!BUDGET_URL) {
    hubGo('Budget', showHome);
    main.append(el('p', { className: 'note', textContent: 'The budget is being set up.' }));
    return;
  }
  if (!budgetSession) budgetSignIn(); else budgetHome();
}

function budgetSignIn(msg) {
  hubGo('Budget', showHome);
  const email = el('input', { type: 'email', placeholder: 'Your email', autocomplete: 'username', autocapitalize: 'none', required: true, ariaLabel: 'Email' });
  const pass = el('input', { type: 'password', placeholder: 'Your budget password', autocomplete: 'current-password', required: true, ariaLabel: 'Password' });
  const err = el('p', { className: 'err', role: 'alert', textContent: msg || '' });
  const btn = el('button', { className: 'btn', type: 'submit', textContent: 'Sign in' });
  const form = el('form', { className: 'gate' }, el('h2', { textContent: 'Budget sign-in' }),
    el('p', { textContent: 'This is your own login, not the family passcode.' }), email, pass, err, btn);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    btn.disabled = true; btn.textContent = 'Signing in…';
    try {
      await budgetToken('password', { email: email.value.trim(), password: pass.value });
      if (form.isConnected) budgetHome();
      return;
    } catch (e) {
      err.textContent = e.status === 400 ? 'That email or password is not right.' : e.status === 429 ? 'Too many tries. Wait a few minutes.' : 'Could not sign in. Check your signal and try again.';
    }
    btn.disabled = false; btn.textContent = 'Sign in';
  });
  main.append(form);
}

async function budgetHome() {
  hubGo('Budget', showHome);
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(err, box);
  try {
    const [members, cats] = await Promise.all([budgetApi('members?select=user_id'), budgetApi('budget_categories?select=*&order=sort_order')]);
    if (!box.isConnected) return;
    if (!members.length) box.replaceChildren(el('p', { className: 'note', textContent: 'This login has not been given access to the family budget yet.' }));
    else renderTargets(box, cats);
  } catch (e) {
    if (!box.isConnected) return;
    box.replaceChildren();
    budgetFailed(e, err);
    if (!err.isConnected) return;
  }
  const out = el('button', { className: 'btn quiet', textContent: 'Sign out of Budget' });
  out.addEventListener('click', async () => {
    const access = budgetSession && budgetSession.access;
    saveBudgetSession(null);
    if (access) fetch(BUDGET_URL + '/auth/v1/logout?scope=local', { method: 'POST', headers: { apikey: BUDGET_KEY, Authorization: 'Bearer ' + access } }).catch(() => {});
    showHome();
  });
  main.append(out);
}

function renderTargets(box, cats) {
  const card = c => {
    const b = el('button', { className: 'hubcard' }, el('span', { className: 'txt' }, el('b', { textContent: c.name }),
      el('small', { textContent: (c.monthly_target === null ? 'No target yet' : money(c.monthly_target) + ' a month') + (c.is_business ? ' · not in household totals' : '') })));
    b.addEventListener('click', () => targetForm(c));
    return b;
  };
  const total = cats.filter(c => !c.is_business).reduce((sum, c) => sum + Number(c.monthly_target || 0), 0);
  box.replaceChildren(el('div', { className: 'hubhead' }, el('div', {}, el('h2', { textContent: money(total) + ' a month' }), el('p', { textContent: 'Total household targets' }))),
    ...(cats.length ? cats.map(card) : [el('p', { className: 'note', textContent: 'No categories yet.' })]));
}

function targetForm(c) {
  hubGo(c.name, budgetHome);
  const input = el('input', { value: c.monthly_target === null ? '' : c.monthly_target, inputMode: 'decimal', maxLength: 12 });
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Monthly target', input), err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const text = input.value.replace(/[$,\s]/g, '');
    if (text && !/^\d{1,8}(\.\d{1,2})?$/.test(text)) { err.textContent = 'Enter an amount, like 250.'; return; }
    save.disabled = true; save.textContent = 'Saving…';
    try {
      const rows = await budgetApi('budget_categories?id=eq.' + c.id, { method: 'PATCH', body: { monthly_target: text ? Number(text) : null } });
      if (!form.isConnected) return;
      if (rows.length) { budgetHome(); return; }
      err.textContent = 'That did not save. Go back and open it again.';
    } catch (e) {
      if (!form.isConnected) return;
      if (e.message === 'auth') { budgetFailed(e, err); return; }
      err.textContent = 'That did not save. Check your signal and try again.';
    }
    save.disabled = false; save.textContent = 'Save';
  });
  main.append(form);
}
