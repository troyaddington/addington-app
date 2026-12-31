// The look of the Budget section: styles, icons, the bottom menu, and the rows and cards every Budget screen is built from.
(function addBudgetStyles() {
  const s = document.createElement('style');
  s.textContent = `
  /* Budget has its own colors; the rest of the app keeps the family ones. */
  :root:has(body.bud) { --bg:#eef1f3; --card:#fff; --ink:#1d2830; --muted:#55636d; --line:#dfe5e9; --brand:#1f4257; --accent:#1f4257; }
  body.bud header { position:sticky; top:0; z-index:5; background:var(--brand); }
  body.bud h1, body.bud h2, body.bud .day { font-family:inherit; }
  body.bud main { padding-bottom:calc(96px + env(safe-area-inset-bottom)); }
  body.bud .num, body.bud .hero h2 { font-variant-numeric:tabular-nums; }
  .tabbar { display:none; }
  body.bud .tabbar { display:flex; position:fixed; left:0; right:0; bottom:0; z-index:6; background:var(--card); border-top:1px solid var(--line); padding:4px 4px env(safe-area-inset-bottom); justify-content:center; }
  .tabbar button { flex:1 1 0; max-width:112px; min-width:0; min-height:54px; display:grid; justify-items:center; align-content:center; gap:2px; background:none; border:0; padding:4px 0; font:500 11px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color:var(--muted); cursor:pointer; }
  .tabbar button[aria-current] { color:var(--accent); font-weight:700; }
  .ic { width:22px; height:22px; flex:none; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }

  .hero { background:#1f4257; color:#fff; border-radius:20px; padding:16px; text-align:center; margin-bottom:16px; }
  .hero .btn { background:#fff; color:#1f4257; margin-top:12px; width:100%; }
  .hero.over { background:#8f2419; }
  .hero p { margin:0; font-size:15px; color:#d9e5ec; }
  .hero h2 { font:700 46px/1.15 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin:2px 0 6px; }
  .hero .months { display:flex; align-items:center; justify-content:space-between; margin:-6px -6px 6px; }
  .hero .months button { width:44px; height:44px; background:none; border:0; color:#fff; font-size:26px; line-height:1; cursor:pointer; }
  .hero .months button[disabled] { opacity:.3; }
  .hero .bar { height:10px; background:rgba(255,255,255,.22); margin:8px 0; }
  .hero .bar i { background:#ffc98a; }
  .hero .two { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .hero .two b { display:block; font:600 26px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }

  .list { background:var(--card); border:1px solid var(--line); border-radius:16px; overflow:hidden; margin-bottom:12px; }
  .row { display:flex; align-items:center; gap:12px; width:100%; min-height:60px; padding:11px 14px; background:none; border:0; border-top:1px solid var(--line); font:inherit; color:inherit; text-align:left; }
  .row:first-child { border-top:0; }
  button.row { cursor:pointer; }
  button.row:active { background:var(--bg); }
  .row .txt { flex:1; min-width:0; overflow-wrap:anywhere; }
  .row b { font-weight:600; }
  .row .txt > b { display:block; }
  .row small { display:block; color:var(--muted); font-size:14px; line-height:1.35; }
  .row .end { text-align:right; flex:none; }
  .row .end b { display:block; }
  .row .chev { color:#8795a0; font-size:22px; line-height:1; flex:none; margin-left:-4px; }
  .row .pill { margin-top:4px; white-space:normal; }
  .row.done { opacity:.6; }
  .row.warn { background:#fdeee0; }
  .badge { width:38px; height:38px; border-radius:12px; background:#e3ebf0; color:var(--brand); display:flex; align-items:center; justify-content:center; flex:none; }
  .badge.red { background:#f8dcd5; color:var(--danger); }
  .badge.green { background:#d9eae0; color:#23613f; }
  .in { color:#23613f; }
  .group { margin-top:20px; }
  .group:first-child, body.bud .hubsec:first-child { margin-top:0; }
  body.bud .catline b:last-child { white-space:nowrap; }
  body.bud .rowbtns { margin-bottom:14px; }
  body.bud .evform label .filenote { font-weight:400; }
  .group > .head { display:flex; align-items:center; justify-content:space-between; gap:10px; min-height:32px; margin:0 2px 8px; }
  .group > .head h2 { font:600 19px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color:var(--brand); margin:0; }
  .linkbtn { background:none; border:0; color:var(--accent); font-family:inherit; font-size:15px; font-weight:600; min-height:44px; margin:-6px 0; padding:0 2px; cursor:pointer; }
  .hint { color:var(--muted); font-size:14px; margin:0 2px 10px; }
  .saved { position:sticky; top:calc(80px + env(safe-area-inset-top)); z-index:3; background:#d9eae0; color:var(--brand); border-radius:12px; padding:12px 14px; margin:0 0 12px; }

  .chips { display:flex; gap:8px; overflow-x:auto; margin:10px -16px 14px; padding:0 16px; scrollbar-width:none; }
  .chips::-webkit-scrollbar { display:none; }
  .chips button { flex:none; min-height:44px; border-radius:999px; border:1px solid var(--line); background:var(--card); color:var(--ink); font-family:inherit; font-size:15px; font-weight:500; padding:0 16px; cursor:pointer; }
  .chips button[aria-pressed=true] { background:var(--brand); border-color:var(--brand); color:#fff; }
  .amount { text-align:center; margin:4px 0 16px; }
  .amount h2 { font:600 38px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin:0; }
  .amount p { margin:2px 0 0; color:var(--muted); font-size:15px; overflow-wrap:anywhere; }
  body.bud .evform label:not(.check) { font-weight:500; }
  body.bud .evform label input, body.bud .evform label select, body.bud .evform label textarea { font-weight:400; font-size:17px; }
  .evform select { background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%2355636d' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M1 1.5l5 5 5-5'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 14px center; padding-right:36px; text-overflow:ellipsis; }
  .more-opts summary { color:var(--accent); font-weight:600; font-size:16px; min-height:44px; padding:10px 0; cursor:pointer; }
  .more-opts > div { display:grid; gap:10px; }
  .pair { display:grid; grid-template-columns:1fr 104px 44px; gap:8px; align-items:center; }
  .pair button, .mover button { width:44px; height:44px; background:none; border:0; color:var(--muted); font-size:22px; cursor:pointer; }
  .mrow { display:flex; align-items:center; border-top:1px solid var(--line); }
  .mrow:first-child { border-top:0; }
  .mover { display:flex; margin-right:6px; }
  .mover button[disabled] { opacity:.25; }
  .list.pad { padding:14px 16px; }
  .sum { color:var(--muted); font-weight:600; font-size:15px; }
  
  body.bud .catline b { min-width:0; }
  body.bud .bar i { background:#5b87a0; }
  body.bud .bar i.over { background:var(--danger); }
  body.bud .hero .bar i { background:#ffc98a; }
  button.plan .bar { height:5px; margin:7px 0 2px; }
  .cat { border-top:1px solid var(--line); }
  .cat:first-child { border-top:0; }
  button.plan { display:block; width:100%; min-height:54px; padding:11px 14px; background:none; border:0; font:inherit; color:inherit; text-align:left; cursor:pointer; }
  .plan b { font-weight:600; }
  .items { background:#f8fafb; border-top:1px solid var(--line); padding:0 14px; }
  .items .linkbtn { display:block; margin:0; width:100%; text-align:left; border-top:1px solid #e6ecf0; }
  .items .linkbtn:first-child { border-top:0; }
  .noitems .items { display:none; }
  .headbtns { display:flex; align-items:center; gap:8px; }
  .item { display:flex; align-items:center; justify-content:space-between; gap:12px; width:100%; min-height:44px; margin:0; padding:7px 0; font-family:inherit; font-size:15px; line-height:1.35; color:inherit; text-align:left; background:none; border:0; }
  button.item { cursor:pointer; }
  .item + .item { border-top:1px solid #e6ecf0; }
  .item .txt { flex:1; min-width:0; }
  .item > span:last-child { flex:none; }
  .item.sub { color:var(--muted); font-size:14px; font-weight:600; min-height:0; padding-top:12px; }
  .item.gap { font-weight:600; }
  .item small { display:block; color:var(--muted); font-size:13px; font-weight:400; }
  .toggle { display:flex; justify-content:space-between; margin:-6px 2px 6px; }
  #main .week small { display:block; color:var(--muted); font-size:14px; margin-top:4px; }
  .week { margin-bottom:24px; }
  .alltx { font-size:19px; color:var(--brand); margin:24px 2px 0; }
  .sofar { margin-bottom:12px; }
  .sofar .bar { height:10px; }
  .sofar small { color:var(--muted); font-size:14px; }
  .sofar b { font-weight:600; }
  body.bud .sofar.need .bar i { background:#1f4257; }
  body.bud .sofar.want .bar i { background:#c0561a; }
  body.bud .sofar.save .bar i { background:#2f6f52; }
  body.bud .sofar .bar i.over { background:var(--danger); }
  .list.pad .filenote { margin:0; }
  .switch { display:flex; gap:4px; background:#dde4e9; border-radius:13px; padding:4px; margin:20px 0 14px; }
  .switch + div > .group:first-child { margin-top:0; }
  .switch button { flex:1; min-height:44px; border:0; border-radius:10px; background:none; color:var(--muted); font:600 15px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; cursor:pointer; }
  .switch button[aria-pressed=true] { background:#fff; color:var(--ink); }
  .debts, .funds { margin-top:12px; }
  .countdown { position:sticky; top:calc(72px + env(safe-area-inset-top)); z-index:4; background:#fff1df; color:#6e3a0c; border-radius:14px; padding:12px 16px; margin-bottom:12px; text-align:center; box-shadow:0 4px 12px rgba(29,40,48,.12); }
  .countdown b { font-size:22px; }
  .countdown.done { background:#d9eae0; color:#1f5237; }
  .countdown.minus { background:#f8dcd5; color:#8f2419; }
  .countdown small { display:block; font-size:14px; }
  .stop { background:#fdeee0; border-top:1px solid var(--line); padding:12px 14px; }
  .list.stop { border:0; }
  .stop p { margin:4px 0 10px; }
  body.bud .stop .rowbtns { margin:0; }
  .planner input { width:112px; flex:none; text-align:right; }
  .danger { margin-top:28px; border-top:1px solid var(--line); padding-top:10px; }
  `;
  document.head.append(s);
})();

const ICONS = {
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4"/>',
  home: '<path d="M3 11l9-7 9 7M5 9.5V20h14V9.5M10 20v-6h4v6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  repeat: '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M17 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4M7 21l-3-3 3-3"/>',
  more: '<circle cx="5.5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18.5" cy="12" r="1.5"/>',
  pie: '<path d="M12 3.5V12l6 6A8.5 8.5 0 1 1 12 3.5zM15.5 4.2A8.5 8.5 0 0 1 20.3 10h-4.8z"/>',
  car: '<path d="M4 16v-3.5l2-5.5h12l2 5.5V16zM4 12.5h16M6 16v2.5M18 16v2.5M7.5 14.3h.01M16.5 14.3h.01"/>',
  school: '<path d="M12 5L2.5 9.5 12 14l9.5-4.5zM6.5 11.5V16c3 2.7 8 2.7 11 0v-4.5"/>',
  shield: '<path d="M12 3.5l7.5 2.7v5.3c0 4.5-3 7.6-7.5 9-4.5-1.4-7.5-4.5-7.5-9V6.2z"/>',
  bolt: '<path d="M13 3L5 13.5h6L10.5 21 19 10.5h-6z"/>',
  box: '<path d="M4 8l8-4 8 4v8.5l-8 4-8-4zM4 8l8 4 8-4M12 12v8.5"/>',
  cart: '<path d="M3 4.5h2.5l2.3 10.5h9.7L20 8H6.3"/><circle cx="9" cy="19" r="1.3"/><circle cx="16.5" cy="19" r="1.3"/>',
  bag: '<path d="M5.5 8h13l1 12.5h-15zM9 10.5V7a3 3 0 0 1 6 0v3.5"/>',
  fork: '<path d="M7 3.5v17M4.5 3.5V8a2.5 2.5 0 0 0 5 0V3.5M17 20.5v-17c-2.5 1-3.5 4-3.5 9H17"/>',
  work: '<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5V5h6v2.5M3.5 12.5h17"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M6.5 15h4"/>',
  tag: '<path d="M4 4h7.5l8.5 8.5-7.5 7.5L4 11.5z"/><path d="M8 8h.01"/>',
  bank: '<path d="M3.5 9.5L12 4l8.5 5.5zM5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 20h17"/>',
  spark: '<path d="M12 3.5l2 6.5 6.5 2-6.5 2-2 6.5-2-6.5-6.5-2 6.5-2z"/>',
  rules: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  pay: '<rect x="3" y="6.5" width="18" height="11.5" rx="2"/><circle cx="12" cy="12.2" r="2.6"/>',
  alert: '<path d="M12 4l9 16H3zM12 10v4.5M12 17.3h.01"/>',
  swap: '<path d="M4 8.5h15M15.5 5L19 8.5 15.5 12M20 15.5H5M8.5 12L5 15.5 8.5 19"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.1.9-1.1 1.7M12 16.7h.01"/>'
};
function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || ICONS.tag) + '</svg>';
  return t.content.firstChild;
}
const badge = (name, tone) => el('span', { className: 'badge' + (tone ? ' ' + tone : '') }, icon(name));

// Categories can be renamed at any time, so the picture is guessed from the words in the name.
const CAT_ICONS = [[/\brent\b|mortgage|\bhouse\b/i, 'home'], [/debt|loan|credit/i, 'card'], [/school|tuition/i, 'school'], [/insur|health|medic/i, 'shield'], [/utilit|phone|electric/i, 'bolt'],
  [/storage/i, 'box'], [/subscri/i, 'repeat'], [/grocer|food/i, 'cart'], [/eating|dining|restaur/i, 'fork'], [/amazon|shop|cloth/i, 'bag'], [/gas|car|truck|auto|travel/i, 'car'], [/business|work/i, 'work']];
const catIcon = c => !c ? 'help' : c.is_business ? 'work' : (CAT_ICONS.find(([re]) => re.test(c.name)) || [0, 'tag'])[1];

const TABS = [
  ['budget', 'Budget', 'pie', () => budgetHome()],
  ['bills', 'Bills', 'calendar', () => billsCalendar()],
  ['tx', 'Transactions', 'list', () => { TX.filter = 'main'; TX.search = ''; transactions(); }],
  ['subs', 'Subscriptions', 'repeat', () => subscriptions()],
  ['more', 'More', 'more', () => moreMenu()]
];
let budTab = 'budget';

// Opens a Budget screen. `tab` lights up its button in the bottom menu; screens opened from another keep that one lit.
function budgetGo(title, back, tab) {
  hubGo(title, back);
  if (tab) budTab = tab;
  document.body.classList.add('bud');
  let bar = document.querySelector('.tabbar');
  if (!bar) {
    bar = el('nav', { className: 'tabbar', ariaLabel: 'Budget' }, ...TABS.map(([, name, ic, go]) => {
      const b = el('button', { type: 'button' }, icon(ic), name);
      b.addEventListener('click', go);
      return b;
    }));
    document.body.append(bar);
  }
  [...bar.children].forEach((b, i) => { if (TABS[i][0] === budTab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
}

// One line in a list. `right` is the amount, `small` the quieter lines under the title.
function row(o) {
  const n = el(o.go ? 'button' : 'div', { className: 'row' + (o.cls ? ' ' + o.cls : '') });
  if (o.go) { n.type = 'button'; n.addEventListener('click', o.go); }
  if (o.icon) n.append(badge(o.icon, o.tone));
  n.append(el('span', { className: 'txt' }, el('b', { textContent: o.title }), ...(o.small || []).filter(Boolean).map(t => typeof t === 'string' ? el('small', { textContent: t }) : t),
    ...(o.pill ? [el('span', { className: 'pill ' + (o.pillCls || 'pill-soon'), textContent: o.pill })] : [])));
  if (o.right || o.rightSmall) n.append(el('span', { className: 'end num' }, o.right ? el('b', { className: o.rightCls || '', textContent: o.right }) : '', o.rightSmall ? el('small', { textContent: o.rightSmall }) : ''));
  if (o.chev) n.append(el('span', { className: 'chev', textContent: '›', ariaHidden: 'true' }));
  return n;
}
const listOf = rows => el('div', { className: 'list' }, ...rows);
function group(title, rows, action, hint) {
  return el('section', { className: 'group' }, el('div', { className: 'head' }, el('h2', { textContent: title }), action || ''),
    hint ? el('p', { className: 'hint', textContent: hint }) : '', rows.length ? listOf(rows) : '');
}
function linkBtn(text, fn) {
  const b = el('button', { type: 'button', className: 'linkbtn', textContent: text });
  b.addEventListener('click', fn);
  return b;
}
function bar(part, whole, over) {
  const fill = el('i', { className: over ? 'over' : '' });
  fill.style.width = Math.max(0, Math.min(100, whole ? part / whole * 100 : 0)) + '%';
  return el('span', { className: 'bar' }, fill);
}
// Cents only get in the way on bigger numbers.
const roughly = n => Math.abs(n) >= 100 || Number.isInteger(n) ? Number(n).toLocaleString([], { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) : money(n);
const savedNote = text => el('p', { className: 'saved', role: 'status', textContent: text || '', hidden: !text });
const field = (label, input, hint) => el('label', {}, label, input, hint ? el('small', { className: 'filenote', textContent: hint }) : '');
const moreOptions = (open, ...kids) => el('details', { className: 'more-opts', open: !!open }, el('summary', { textContent: 'More options' }), el('div', {}, ...kids));

// A delete button that has to be tapped twice.
function deleteButton(text, work) {
  const b = el('button', { type: 'button', className: 'btn quiet', textContent: text });
  let armed = false;
  b.addEventListener('click', () => {
    if (!armed) { armed = true; b.textContent = 'Tap again to delete'; setTimeout(() => { if (armed && !b.disabled) { armed = false; b.textContent = text; } }, 5000); return; }
    armed = false; b.textContent = text;
    busy(b, 'Deleting…', work);
  });
  return el('div', { className: 'danger' }, b);
}
