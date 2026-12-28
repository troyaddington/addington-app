// Budget section. Bank data lives in Supabase behind a personal login, separate from the family passcode.
// The publishable key is meant to be public; the database only answers signed-in family members.
const BUDGET_URL = 'https://tplgfftlyhbnyebwznfp.supabase.co';
const BUDGET_KEY = 'sb_publishable_dmRQjPcQn5zX27Ke_bibXA_9Lu0mzAv';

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
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Calls one of the server functions: "bank" talks to the banks, and "helper" talks to Claude.
async function serverApi(fn, action, data) {
  if (!budgetSession) { const e = new Error('auth'); e.status = 401; throw e; }
  if (budgetSession.expires < Date.now() + 60000) await refreshBudget();
  const res = await fetch(BUDGET_URL + '/functions/v1/' + fn, {
    method: 'POST', headers: { apikey: BUDGET_KEY, Authorization: 'Bearer ' + budgetSession.access, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ action }, data || {}))
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) { const e = new Error(out.error === 'auth' ? 'auth' : 'bank'); e.status = res.status; e.code = out.error; throw e; }
  return out;
}
const bankApi = (action, data) => serverApi('bank', action, data);

function budgetFailed(e, err) {
  // Only a rejected login signs you out. A lost signal or a server fault does not.
  if (e.message === 'auth' && e.status < 500 && e.status !== 429) { saveBudgetSession(null); budgetSignIn('Please sign in again.'); return; }
  err.textContent = 'Could not load the budget. Check your signal and try again.';
}

function showBudget() {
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

// The month being looked at, as its first day. Empty means the current month.
let budgetMonth = '';
const monthStart = (day, n) => { const [y, m] = day.split('-').map(Number); return dayKey(new Date(y, m - 1 + (n || 0), 1, 12)); };
const monthName = day => localDay(day).toLocaleDateString([], { month: 'long', year: 'numeric' });

async function budgetHome() {
  hubGo('Budget', showHome);
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(err, box);
  const now = monthStart(dayKey(new Date()));
  const month = budgetMonth || now;
  try {
    const [members, cats, spent, alerts] = await Promise.all([budgetApi('members?select=user_id'), budgetApi('budget_categories?select=*&order=sort_order'),
      budgetApi('rpc/month_spending', { method: 'POST', body: { p_month: month } }), loadSubAlerts()]);
    if (!box.isConnected) return;
    if (!members.length) box.replaceChildren(el('p', { className: 'note', textContent: 'This login has not been given access to the family budget yet.' }));
    else { renderBudget(box, cats, spent, month, now); box.querySelector('.tiles').before(...subAlertCards(alerts, () => subscriptions())); }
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

function renderBudget(box, cats, spent, month, now) {
  const used = id => Number((spent.find(s => s.category_id === id) || {}).spent || 0);
  const home = cats.filter(c => !c.is_business);
  const target = home.reduce((sum, c) => sum + Number(c.monthly_target || 0), 0);
  const total = home.reduce((sum, c) => sum + used(c.id), used(null));
  const left = target - total;
  const current = month === now;

  const step = (label, text, n, off) => {
    const b = el('button', { className: 'btn soft small', textContent: text, ariaLabel: label, disabled: off });
    b.addEventListener('click', () => { budgetMonth = monthStart(month, n); budgetHome(); });
    return b;
  };
  const top = el('section', { className: 'budgettop' },
    el('div', { className: 'months' }, step('Previous month', '‹', -1, false), el('b', { textContent: monthName(month) }), step('Next month', '›', 1, current)),
    el('p', { textContent: left < 0 ? 'Over budget' : current ? 'Left over this month' : 'Left over' }),
    el('h2', { className: left < 0 ? 'over' : '', textContent: money(Math.abs(left)) }),
    el('p', { textContent: money(total) + ' spent of ' + money(target) }));

  const tile = (title, text, fn) => { const b = el('button', { className: 'tile' }, el('b', { textContent: title }), el('span', { textContent: text })); b.addEventListener('click', fn); return b; };
  const links = el('div', { className: 'tiles' },
    tile('Bills & paydays', 'What is coming up', () => billsCalendar()),
    tile('Transactions', 'Fix and mark purchases', () => { TX.filter = 'main'; TX.search = ''; transactions(); }),
    tile('Subscriptions', 'Prices and renewals', () => subscriptions()),
    tile('Debts', 'What is still owed', () => debts()),
    tile('Bank accounts', 'Balances and connections', () => bankAccounts()),
    tile('Ask Claude', 'Balance the month, ask questions', () => claudeHelper()));

  const row = c => {
    const s = used(c.id), t = c.monthly_target === null ? null : Number(c.monthly_target);
    const over = t !== null && s > t;
    const note = !c.id ? 'Tap to sort these' : t === null ? 'No target yet' : over ? money(s - t) + ' over' : money(t - s) + ' left';
    const fill = el('i', { className: over ? 'over' : '' });
    fill.style.width = Math.max(0, Math.min(100, t ? s / t * 100 : 0)) + '%';
    const b = el('button', { className: 'hubcard' }, el('span', { className: 'txt' },
      el('span', { className: 'catline' }, el('b', { textContent: c.name }), el('b', { textContent: money(s) })),
      el('span', { className: 'bar' }, fill),
      el('span', { className: 'catline' }, el('small', { className: over ? 'overtext' : '', textContent: note }), el('small', { textContent: t === null ? '' : 'of ' + money(t) }))));
    b.addEventListener('click', () => categoryMonth(c, month));
    return b;
  };
  const none = used(null) ? [row({ id: null, name: 'No category', monthly_target: null })] : [];
  const business = cats.filter(c => c.is_business);
  box.replaceChildren(top, links, el('section', { className: 'hubsec' }, el('h2', { textContent: 'Categories' }),
    ...(home.length ? home.map(row) : [el('p', { className: 'note', textContent: 'No categories yet.' })]), ...none),
  ...(business.length ? [el('section', { className: 'hubsec' }, el('h2', { textContent: 'Business' }), el('p', { className: 'filenote', textContent: 'Kept out of the totals above.' }), ...business.map(row))] : []));
}

// One category in one month: its target and the charges behind the number.
async function categoryMonth(c, month, notice) {
  hubGo(c.name, budgetHome);
  TX.back = saved => categoryMonth(c, month, saved);
  const msg = el('p', { className: 'note', role: 'status', textContent: notice || '', hidden: !notice });
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(msg, err, box);
  try {
    const [shares, cats, accounts] = await Promise.all([
      budgetApi('rpc/month_charges?category_id=' + (c.id ? 'eq.' + c.id : 'is.null'), { method: 'POST', body: { p_month: month } }),
      budgetApi('budget_categories?select=*&order=sort_order'), budgetApi('accounts?select=id,name,last4')]);
    // Long lists are asked for in parts, because a web address can only be so long.
    const parts = [];
    for (let i = 0; i < shares.length; i += 80) parts.push(shares.slice(i, i + 80).map(m => m.transaction_id));
    const rows = (await Promise.all(parts.map(ids => budgetApi('transactions?select=' + TX_FIELDS + '&id=in.(' + ids.join(',') + ')')))).flat();
    if (!box.isConnected) return;
    TX.cats = cats; TX.accounts = accounts;
    rows.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : b.amount - a.amount);
    const facts = [['Month', monthName(month)], ['Spent', money(shares.reduce((sum, m) => sum + Number(m.share), 0))]];
    if (c.id) facts.push(['Target', c.monthly_target === null ? 'None yet' : money(c.monthly_target)]);
    const nodes = [el('dl', { className: 'facts' }, ...facts.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))))];
    if (c.id) {
      const edit = el('button', { className: 'btn soft', textContent: 'Change target', style: 'margin-bottom:14px' });
      edit.addEventListener('click', () => targetForm(c));
      nodes.push(edit);
    }
    box.replaceChildren(...nodes, ...(rows.length ? rows.map(t => txCard(t, () => txForm(t))) : [el('p', { className: 'note', textContent: 'Nothing this month.' })]));
  } catch (e) {
    if (!box.isConnected) return;
    box.replaceChildren();
    budgetFailed(e, err);
  }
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

const BANK_ERR = {
  not_set_up: 'The bank connection is not set up yet.',
  ITEM_LOGIN_REQUIRED: 'Your bank wants you to sign in again. Tap Fix connection.',
  wrong_data_key: 'The bank data key was changed, so saved connections cannot be read.',
  INSTITUTION_DOWN: 'The bank is not responding right now. Try again later.',
  INSTITUTION_NOT_RESPONDING: 'The bank is not responding right now. Try again later.'
};
const bankErrText = code => BANK_ERR[code] || 'Could not reach the bank (' + (code || 'no answer') + '). Try again later.';
const agoText = s => {
  if (!s) return 'never';
  const mins = Math.round((Date.now() - new Date(s)) / 60000);
  return mins < 1 ? 'just now' : mins < 60 ? mins + ' min ago' : mins < 1440 ? Math.round(mins / 60) + ' hr ago' : fmtDate(dayKey(new Date(s)));
};

async function bankAccounts(notice) {
  hubGo('Bank accounts', budgetHome);
  const msg = el('p', { className: 'note', role: 'status', textContent: notice || '', hidden: !notice });
  const err = el('p', { className: 'err', role: 'alert' });
  const box = el('div', {}, el('p', { className: 'note', textContent: 'Loading…' }));
  main.append(msg, err, box);
  const load = async () => {
    const [accounts, members, status] = await Promise.all([budgetApi('accounts?select=*&order=created_at,name'), budgetApi('members?select=name&order=name'), bankApi('status')]);
    if (box.isConnected) renderBanks(box, accounts, members, status);
    return status;
  };
  try {
    const status = await load();
    if (!box.isConnected || !status.items.length) return;
    // Balances are asked for only here, when someone is looking, to keep Plaid use low.
    const out = await bankApi('balances');
    if (out.results.length && box.isConnected) await load();
  } catch (e) {
    if (!box.isConnected) return;
    if (e.message === 'bank') err.textContent = bankErrText(e.code); else { if (box.querySelector('.note')) box.replaceChildren(); budgetFailed(e, err); }
  }
}

function renderBanks(box, accounts, members, status) {
  const owners = [...members.map(m => m.name), 'joint', 'business'];
  const nodes = [];
  if (status.env !== 'production') nodes.push(el('p', { className: 'note', textContent: 'Test mode: only Plaid\'s fake bank can be connected.' }));
  status.items.forEach(item => {
    const cards = accounts.filter(a => a.plaid_item_id === item.id).map(a => {
      const original = a.duplicate_of && byId(accounts, a.duplicate_of);
      const sub = [a.last4 && '••' + a.last4, a.owner, a.duplicate_of && 'same as ' + (original ? original.name : 'another account') + ', counted once'].filter(Boolean).join(' · ');
      const bal = a.balance_available === null ? a.balance_current : a.balance_available;
      const b = el('button', { className: 'hubcard' }, el('span', { className: 'txt' }, el('b', { textContent: a.name }), el('small', { textContent: sub })),
        el('span', {}, el('b', { textContent: bal === null ? '' : money(bal) }), a.balance_at ? el('small', { textContent: agoText(a.balance_at) }) : ''));
      b.addEventListener('click', () => accountForm(a, accounts, owners));
      return b;
    });
    const sec = section((item.institution || 'New bank') + (item.owner ? ' · ' + item.owner : ''), button('soft small', 'Sync', ev => syncBank(item.id, ev.currentTarget)), cards, [], 'No accounts loaded yet. Tap Sync.');
    sec.append(el('p', { className: 'filenote', textContent: 'Transactions updated ' + agoText(item.last_synced_at) }));
    if (item.last_error) sec.append(el('p', { className: 'err', textContent: bankErrText(item.last_error) }), button('soft', 'Fix connection', ev => openPlaid(ev.currentTarget, { item: item.id })));
    nodes.push(sec);
  });
  const who = el('select', {}, ...['', ...owners].map(v => el('option', { value: v, textContent: v || 'Choose' })));
  const go = button('', 'Connect a bank', () => {
    const bad = box.querySelector('.connecterr');
    bad.textContent = who.value ? '' : 'Choose whose login it is first.';
    if (who.value) openPlaid(go, { owner: who.value });
  });
  nodes.push(el('section', { className: 'hubsec evform' }, el('h2', { textContent: 'Connect a bank' }),
    el('p', { className: 'filenote', textContent: 'Do this on a computer. The accounts then show on every phone. Plaid allows 10 connections in total, and removing one does not give it back, so use Fix connection for a bank that stops working.' }),
    el('label', {}, 'Whose bank login is it?', who), el('p', { className: 'err connecterr', role: 'alert' }), go));
  box.replaceChildren(...nodes);
}

async function busy(btn, text, work) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = text;
  try { return await work(); }
  catch (e) {
    if (!btn.isConnected) return;
    const err = main.querySelector('.err');
    if (e.message === 'auth') budgetFailed(e, err); else { err.textContent = e.message === 'bank' ? bankErrText(e.code) : 'That did not work. Check your signal and try again.'; err.scrollIntoView({ block: 'center' }); }
  } finally { btn.disabled = false; btn.textContent = old; }
}

function syncBank(id, btn) {
  return busy(btn, 'Syncing…', async () => {
    const [r] = (await bankApi('sync', { item: id })).results;
    if (btn.isConnected) bankAccounts(r.ok ? (r.ready ? 'Up to date.' : 'The bank is still preparing your history. Tap Sync again in a few minutes.') : '');
  });
}

function loadPlaid() {
  if (window.Plaid) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = el('script', { src: 'https://cdn.plaid.com/link/v2/stable/link-initialize.js' });
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('script')); };
    document.head.append(s);
  });
}

function openPlaid(btn, o) {
  return busy(btn, 'Opening…', async () => {
    const [{ link_token }] = await Promise.all([bankApi('link_token', { item: o.item }), loadPlaid()]);
    const handler = Plaid.create({
      token: link_token,
      onSuccess: async publicToken => {
        handler.destroy();
        hubGo('Bank accounts', budgetHome);
        const note = el('p', { className: 'note', role: 'status', textContent: 'Saving the connection. Keep this page open…' });
        main.append(note);
        try {
          // A repaired connection keeps its saved token, so there is nothing to exchange.
          const item = o.item || (await bankApi('exchange', { public_token: publicToken, owner: o.owner })).item;
          note.textContent = 'Connected. Loading accounts and transactions…';
          let r = {};
          for (let i = 0; i < 4 && !r.ready; i++) {
            if (i) await new Promise(done => setTimeout(done, 5000));
            [r] = (await bankApi('sync', { item })).results;
            if (!r.ok) break;
          }
          if (note.isConnected) bankAccounts(!r.ok ? 'Connected, but the accounts did not load yet. Tap Sync.' : r.ready ? 'Connected and up to date.' : 'Connected. The bank is still preparing your history. Tap Sync in a few minutes.');
        } catch (e) {
          if (note.isConnected) bankAccounts('That did not finish. If the bank is listed below, tap Sync. If not, wait before connecting it again and ask for help, because each try can use up a connection.');
        }
      },
      onExit: () => handler.destroy()
    });
    handler.open();
  });
}

function accountForm(a, accounts, owners) {
  hubGo(a.name, () => bankAccounts());
  const owner = el('select', {}, ...['', ...owners].map(v => el('option', { value: v, textContent: v || 'Choose' })));
  owner.value = a.owner || '';
  const others = accounts.filter(o => o.id !== a.id && !o.duplicate_of && o.institution === a.institution);
  const same = el('select', {}, el('option', { value: '', textContent: 'No, count it' }), ...others.map(o => el('option', { value: o.id, textContent: 'Same as ' + o.name + (o.last4 ? ' ••' + o.last4 : '') + (o.owner ? ' (' + o.owner + ')' : '') })));
  same.value = a.duplicate_of || '';
  const isOriginal = accounts.some(o => o.duplicate_of === a.id);
  const err = el('p', { className: 'err', role: 'alert' });
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Whose account is it?', owner));
  if (isOriginal) form.append(el('p', { className: 'filenote', textContent: 'This account also shows up under another login. This copy is the one that counts.' }));
  else if (others.length) form.append(el('label', {}, 'Is it already listed under another login?', same));
  form.append(err, save);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    save.disabled = true; save.textContent = 'Saving…';
    try {
      const rows = await budgetApi('accounts?id=eq.' + a.id, { method: 'PATCH', body: { owner: owner.value || null, duplicate_of: isOriginal ? null : same.value || null } });
      if (!form.isConnected) return;
      if (rows.length) { bankAccounts(); return; }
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

// The list keeps its filter and search while you open a transaction and come back.
const TX = { filter: 'main', search: '', cats: [], accounts: [], back: null };
const TX_PAGE = 50;
const TX_FILTERS = {
  main: ['Spending and income', 'is_transfer=is.false&is_venmo=is.false&flag=eq.Normal'],
  look: ['Needs a look', 'alert=not.is.null'],
  none: ['No category', 'category_id=is.null&amount=gt.0&is_transfer=is.false&is_venmo=is.false&flag=eq.Normal'],
  venmo: ['Venmo', 'is_venmo=is.true'],
  marked: ['Reimbursed or not my money', 'flag=neq.Normal'],
  transfers: ['Transfers between our accounts', 'is_transfer=is.true'],
  all: ['Everything', '']
};
const TX_FIELDS = 'id,date,amount,merchant,bank_merchant,raw_merchant,category_id,flag,is_transfer,is_venmo,is_fee,alert,note,pending,periods_covered,covers_ahead,parts,split_idea,account_id,accounts!inner(duplicate_of)';
const txAmount = t => (t.amount < 0 ? '+' : '') + money(Math.abs(t.amount));
const txName = t => t.merchant || t.raw_merchant || 'Unknown';
const accountName = id => { const a = byId(TX.accounts, id); return a ? a.name + (a.last4 ? ' ••' + a.last4 : '') : ''; };

function txStatus(t) {
  const c = byId(TX.cats, t.category_id);
  if (t.flag !== 'Normal') return t.flag;
  if (t.is_transfer) return 'Transfer';
  if (t.is_venmo) return 'Venmo' + (c ? ' · ' + c.name : '');
  return c ? c.name : t.amount < 0 ? 'Money in' : 'No category';
}

function txCard(t, onOpen) {
  const small = [fmtDate(t.date), txStatus(t), t.pending && 'pending', t.periods_covered > 1 && 'covers ' + t.periods_covered + ' months'].filter(Boolean).join(' · ');
  const b = el('button', { className: 'hubcard' }, el('span', { className: 'txt' }, el('b', { textContent: txName(t) }), el('small', { textContent: small }),
    ...(t.parts || []).map(p => el('small', { textContent: money(p.amount) + ' ' + p.name })),
    t.alert ? el('span', { className: 'pill pill-soon', textContent: t.alert }) : ''), el('b', { textContent: txAmount(t) }));
  b.addEventListener('click', onOpen);
  return b;
}

function txQuery(offset) {
  const parts = ['select=' + TX_FIELDS, 'accounts.duplicate_of=is.null', 'order=date.desc,id', 'limit=' + TX_PAGE, 'offset=' + offset];
  if (TX_FILTERS[TX.filter][1]) parts.push(TX_FILTERS[TX.filter][1]);
  const words = TX.search.replace(/["\\*%(),]/g, ' ').trim();
  if (words) parts.push('or=' + encodeURIComponent('(merchant.ilike."*' + words + '*",raw_merchant.ilike."*' + words + '*",note.ilike."*' + words + '*")'));
  return 'transactions?' + parts.join('&');
}

async function transactions(notice) {
  hubGo('Transactions', budgetHome);
  TX.back = transactions;
  const msg = el('p', { className: 'note', role: 'status', textContent: notice || '', hidden: !notice });
  const err = el('p', { className: 'err', role: 'alert' });
  const filter = el('select', {}, ...Object.entries(TX_FILTERS).map(([k, f]) => el('option', { value: k, textContent: f[0] })));
  filter.value = TX.filter;
  const search = el('input', { type: 'search', value: TX.search, placeholder: 'Store, bank wording or note', maxLength: 60 });
  const form = el('form', { className: 'evform' }, el('label', {}, 'Show', filter), el('label', {}, 'Search', search));
  const list = el('div', { style: 'margin-top:14px' });
  main.append(msg, form, err, list);
  let turn = 0;
  const load = async offset => {
    const mine = ++turn;
    err.textContent = '';
    if (!offset) list.replaceChildren(el('p', { className: 'note', textContent: 'Loading…' }));
    const more = list.querySelector('.more');
    if (more) { more.disabled = true; more.textContent = 'Loading…'; }
    try {
      if (!offset) [TX.cats, TX.accounts] = await Promise.all([budgetApi('budget_categories?select=*&order=sort_order'), budgetApi('accounts?select=id,name,last4')]);
      const rows = await budgetApi(txQuery(offset));
      // A newer search or filter has replaced this one.
      if (mine !== turn || !list.isConnected) return;
      if (!offset) list.replaceChildren(...(rows.length ? [] : [el('p', { className: 'note', textContent: 'Nothing here.' })]));
      if (more) more.remove();
      list.append(...rows.map(t => txCard(t, () => txForm(t))));
      if (rows.length === TX_PAGE) {
        const b = el('button', { className: 'btn soft more', textContent: 'Show more' });
        b.addEventListener('click', () => load(offset + TX_PAGE));
        list.append(b);
      }
    } catch (e) {
      if (mine !== turn || !list.isConnected) return;
      if (more) { more.disabled = false; more.textContent = 'Show more'; } else list.replaceChildren();
      budgetFailed(e, err);
    }
  };
  filter.addEventListener('change', () => { TX.filter = filter.value; load(0); });
  let wait;
  search.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => { TX.search = search.value; load(0); }, 400); });
  form.addEventListener('submit', ev => { ev.preventDefault(); clearTimeout(wait); TX.search = search.value; search.blur(); load(0); });
  load(0);
}

function txForm(t) {
  hubGo(txName(t), () => TX.back());
  const err = el('p', { className: 'err', role: 'alert' });
  const facts = [['Amount', txAmount(t) + (t.amount < 0 ? ' in' : '')], ['Date', fmtDate(t.date)], ['Account', accountName(t.account_id)], ['Bank wording', t.raw_merchant]];
  main.append(el('dl', { className: 'facts' }, ...facts.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v })))));
  if (t.alert) main.append(el('p', {}, el('span', { className: 'pill pill-soon', textContent: t.alert })));
  if (t.parts) main.append(el('dl', { className: 'facts' }, ...t.parts.map(p => el('div', {}, el('dt', { textContent: money(p.amount) }), el('dd', { textContent: p.name })))));
  const quick = el('div', {});
  main.append(quick);
  quickLabels(t, quick);

  // One tap marks it, and a second tap undoes it.
  const marks = el('div', { className: 'rowbtns' }, ...['Reimbursed', 'Not my money'].map(flag => {
    const on = t.flag === flag;
    const b = el('button', { className: 'btn' + (on ? '' : ' soft'), textContent: (on ? '✓ ' : '') + flag });
    b.setAttribute('aria-pressed', on);
    b.addEventListener('click', () => busy(b, 'Saving…', async () => {
      const [row] = await budgetApi('transactions?id=eq.' + t.id, { method: 'PATCH', body: { flag: on ? 'Normal' : flag, edited: true } });
      if (b.isConnected && row) txForm(Object.assign(t, { flag: row.flag }));
    }));
    return b;
  }));
  main.append(marks, err);
  if (t.flag !== 'Normal') main.append(el('p', { className: 'filenote', textContent: 'Left out of your spending and income.' }));
  if (t.amount > 0 && t.flag !== 'Normal') paidBy(t);

  const name = el('input', { value: txName(t), maxLength: 80 });
  const cat = el('select', {}, el('option', { value: '', textContent: t.amount < 0 ? 'None (money in)' : 'No category' }), ...TX.cats.map(c => el('option', { value: c.id, textContent: c.name })));
  cat.value = t.category_id || '';
  const transfer = el('input', { type: 'checkbox', checked: t.is_transfer });
  const months = el('input', { type: 'number', inputMode: 'numeric', min: 1, max: 24, value: t.periods_covered });
  const note = el('textarea', { value: t.note || '', maxLength: 500 });
  const exact = txAmount(t).replace('+', '');
  const remember = el('select', {}, el('option', { value: 'no', textContent: 'Only this one' }), el('option', { value: 'merchant', textContent: 'Every one like this' }), el('option', { value: 'amount', textContent: 'Only ones for exactly ' + exact }));
  // A new name or category is usually meant for the merchant. Your own choice here is left alone.
  let chosen = false;
  remember.addEventListener('change', () => { chosen = true; });
  const suggest = () => { if (!chosen) remember.value = name.value !== txName(t) || cat.value !== (t.category_id || '') || transfer.checked !== t.is_transfer ? (/^apple/i.test(t.bank_merchant || '') ? 'amount' : 'merchant') : 'no'; };
  [name, cat, transfer].forEach(i => i.addEventListener('input', suggest));
  const save = el('button', { className: 'btn', type: 'submit', textContent: 'Save' });
  const form = el('form', { className: 'evform hubsec' }, el('label', {}, 'Name', name), el('label', {}, 'Category', cat),
    el('label', { className: 'check' }, transfer, 'Moved between our own accounts'),
    el('label', {}, 'Months this covers', months), el('label', {}, 'Note', note),
    el('label', {}, 'Use the name and category for', remember), save);
  const filled = el('p', { className: 'filenote', role: 'status', hidden: true });
  form.prepend(filled);
  main.append(researchCharge(t, out => {
    name.value = out.name;
    if (out.category_id) { cat.value = out.category_id; transfer.checked = false; }
    suggest();
    filled.hidden = false;
    filled.textContent = 'Filled in from Claude. Check it, then tap Save.';
    form.scrollIntoView({ block: 'start' });
  }));
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const n = Number(months.value);
    if (!Number.isInteger(n) || n < 1 || n > 24) { err.textContent = 'Months has to be a whole number from 1 to 24.'; err.scrollIntoView({ block: 'center' }); return; }
    const others = await busy(save, 'Saving…', () => budgetApi('rpc/save_fix', { method: 'POST', body: {
      p_id: t.id, p_merchant: name.value, p_category: cat.value || null, p_transfer: transfer.checked, p_periods: n, p_note: note.value, p_remember: remember.value } }));
    if (typeof others === 'number' && form.isConnected) TX.back('Saved.' + (others ? ' Also updated ' + others + (others === 1 ? ' other.' : ' others.') : ''));
  });
  main.append(form);
}

// For a company that bills many things under one name: say yes to a suggested split, or pick what the charge was.
async function quickLabels(t, box) {
  if (t.amount <= 0) return;
  if (t.split_idea) {
    const yes = el('button', { className: 'btn', textContent: 'Yes, split it' });
    yes.addEventListener('click', () => busy(yes, 'Saving…', async () => {
      await budgetApi('rpc/accept_split', { method: 'POST', body: { p_id: t.id } });
      if (yes.isConnected) TX.back('Saved.');
    }));
    box.append(el('dl', { className: 'facts' }, ...t.split_idea.map(p => el('div', {}, el('dt', { textContent: money(p.amount) }), el('dd', { textContent: p.name })))), yes);
  }
  try {
    const [group] = (await budgetApi('dated_groups?select=name,dated_rules(label,amount,category_id,parts)')).filter(g => txName(t).startsWith(g.name + ' –'));
    if (!group || !box.isConnected) return;
    const labels = {};
    group.dated_rules.forEach(r => { if (r.label && !r.parts && !r.label.startsWith(group.name + ' –')) labels[r.label] = r.category_id; });
    const pick = el('select', {}, el('option', { value: '', textContent: 'Choose' }), ...Object.keys(labels).sort().map(l => el('option', { value: l, textContent: l })));
    pick.addEventListener('change', () => saveQuick(pick, async () => {
      if (!pick.value) return;
      await budgetApi('rpc/save_fix', { method: 'POST', body: { p_id: t.id, p_merchant: pick.value, p_category: labels[pick.value], p_transfer: false, p_periods: t.periods_covered, p_note: t.note, p_remember: 'no' } });
      if (pick.isConnected) TX.back('Saved.');
    }));
    box.append(el('div', { className: 'evform' }, el('label', {}, 'What was it?', pick), el('p', { className: 'filenote' }, 'Not listed? Type a name below. To look it up, go to ',
      el('a', { href: 'https://reportaproblem.apple.com', target: '_blank', rel: 'noopener', textContent: 'reportaproblem.apple.com' }), '.')));
  } catch (e) { /* The full form below still works. */ }
}

async function saveQuick(pick, work) {
  pick.disabled = true;
  try { await work(); }
  catch (e) {
    if (!pick.isConnected) return;
    const err = main.querySelector('.err');
    if (e.message === 'auth') { budgetFailed(e, err); return; }
    err.textContent = 'That did not save. Check your signal and try again.';
    pick.value = '';
  }
  pick.disabled = false;
}

// Subscriptions that look like they failed to bill or changed price.
function subAlertCards(list, open) {
  return list.map(a => {
    const b = el('button', { className: 'hubcard over' }, el('span', { className: 'txt' }, el('b', { textContent: (a.kind === 'price' ? 'Possible price change: ' : 'Possible failed payment: ') + a.name }),
      el('small', { textContent: a.kind === 'price' ? 'Was ' + money(a.old_amount) + ', but ' + money(a.new_amount) + ' was charged ' + fmtDate(a.charge_date) + '.' : money(a.old_amount) + ' usually bills around ' + fmtDate(a.due) + ', and no charge has shown up.' })));
    b.addEventListener('click', open);
    return b;
  });
}
const loadSubAlerts = () => budgetApi('rpc/subscription_alerts', { method: 'POST', body: { p_today: dayKey(new Date()) } });

// Links a purchase to the money someone sent for it.
async function paidBy(t) {
  const box = el('section', { className: 'hubsec' }, el('h2', { textContent: 'Money that paid for it' }), el('p', { className: 'filenote', textContent: 'Loading…' }));
  main.append(box);
  const near = days => dayKey(new Date(new Date(t.date + 'T12:00:00').getTime() + days * 86400000));
  try {
    const links = await budgetApi('reimbursement_links?select=deposit_id&purchase_id=eq.' + t.id);
    const ids = links.map(l => l.deposit_id);
    const [linked, choices] = await Promise.all([
      ids.length ? budgetApi('transactions?select=' + TX_FIELDS + '&order=date.desc&id=in.(' + ids.join(',') + ')') : [],
      budgetApi('transactions?select=' + TX_FIELDS + '&accounts.duplicate_of=is.null&amount=lt.0&is_transfer=is.false&date=gte.' + near(-60) + '&date=lte.' + near(60) + '&order=date.desc&limit=200')
    ]);
    if (!box.isConnected) return;
    const change = (fn, deposit, btn) => busy(btn, 'Saving…', async () => {
      await budgetApi('rpc/' + fn, { method: 'POST', body: { p_purchase: t.id, p_deposit: deposit } });
      if (box.isConnected) txForm(t);
    });
    const cards = linked.map(d => {
      const undo = el('button', { className: 'btn soft small', textContent: 'Unlink' });
      undo.addEventListener('click', () => change('unlink_reimbursement', d.id, undo));
      return el('div', { className: 'rec' }, el('div', { className: 'top' }, el('b', { textContent: txName(d) + ' · ' + txAmount(d) }), undo), el('p', { textContent: fmtDate(d.date) + ' · ' + accountName(d.account_id) }));
    });
    const open = choices.filter(d => !ids.includes(d.id));
    const pick = el('select', { ariaLabel: 'Money that came in' }, el('option', { value: '', textContent: open.length ? 'Choose the money that came in' : 'No money in within 60 days' }),
      ...open.map(d => el('option', { value: d.id, textContent: fmtDate(d.date) + ' · ' + txAmount(d) + ' · ' + txName(d) })));
    const link = el('button', { className: 'btn soft', textContent: 'Link it' });
    link.addEventListener('click', () => { if (pick.value) change('link_reimbursement', pick.value, link); });
    box.replaceChildren(box.firstChild, ...cards, el('div', { className: 'evform' }, pick, link));
  } catch (e) {
    if (box.isConnected) { box.remove(); budgetFailed(e, main.querySelector('.err')); }
  }
}
