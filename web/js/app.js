// ANAS — الواجهة والتنقل.
import * as db from './db.js';
import * as sync from './sync.js';
import * as rep from './reports.js';
import { auth } from './drive.js';
import * as acct from './account.js';
import { icon } from './icons.js';
import { esc, money, num, pct, parseNumber, settings, CURRENCIES, today, fmtDate, fmtDateTime, relTime } from './util.js';

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const ui = { search: '', sort: 'recent', filter: 'month', period: 'week', metric: 'amount', reportClient: '' };
let data = { clients: [], entries: [], byId: new Map() };
let lastRoute = '';

// ---------------------------------------------------------------- التنقل
function route() {
  const [, name = '', id = ''] = (location.hash || '#/').split('/');
  return { name: name || 'clients', id: decodeURIComponent(id) };
}
const go = (hash) => { location.hash = hash; };

async function load() {
  const [clients, entries] = await Promise.all([db.allClients(), db.allEntries()]);
  data = { clients, entries, byId: new Map(clients.map((c) => [c.id, c])) };
}

async function render() {
  await load();
  const r = route();
  const key = r.name + '/' + r.id;
  const views = { clients: vClients, c: vClient, reports: vReports, settings: vSettings, restore: vRestore };
  view.innerHTML = (views[r.name] || vClients)(r.id);
  const tab = { c: 'clients', restore: 'settings' }[r.name] || r.name;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  if (key !== lastRoute) { window.scrollTo(0, 0); lastRoute = key; }
  if (r.name === 'clients') renderClientList();
  if (r.name === 'restore') loadCloudList();
  updateSyncBadges();
}

// ---------------------------------------------------------------- مكوّنات
const navBar = ({ back, title, actions = '' }) => `
  <header class="nav">
    <div class="nav-side">${back ? `<a class="nav-btn" href="${back[0]}">${icon('back', 22)}<span>${esc(back[1])}</span></a>` : syncBadge()}</div>
    <div class="nav-side end">${actions}</div>
  </header>
  <h1 class="large-title">${esc(title)}</h1>`;

const syncBadge = () => `<button class="sync-badge" data-act="syncTap" aria-label="حالة النسخ الاحتياطي"></button>`;

function updateSyncBadges() {
  const [label, ic, tone, short] = sync.STATUS[sync.state.status] || sync.STATUS.idle;
  document.querySelectorAll('.sync-badge').forEach((b) => {
    b.className = `sync-badge tone-${tone}` + (['saving', 'uploading'].includes(sync.state.status) ? ' pulse' : '');
    b.setAttribute('aria-label', label);
    b.innerHTML = `${icon(ic, 20)}${short ? `<span>${esc(short)}</span>` : ''}`;
  });
  const box = $('#syncBox');
  if (box) box.innerHTML = syncBoxHtml();
}

const card = (title, amount, qty) => `
  <div class="stat"><span class="muted sm">${title}</span><b class="mono">${money(amount)}</b><span class="muted xs">الكمية: ${num(qty)}</span></div>`;

const empty = (ic, title, body, action = '') => `
  <div class="empty">${icon(ic, 44)}<h3>${title}</h3><p class="muted">${body}</p>${action}</div>`;

// ---------------------------------------------------------------- العملاء
function vClients() {
  if (!data.clients.length) {
    return navBar({ title: 'العملاء' }) + empty('users', 'ابدأ بإضافة أول عميل', 'سجّل يوميات وحسابات كل عميل في مكان واحد، حتى دون إنترنت.',
      `<button class="btn primary" data-act="newClient">${icon('plus', 18)} إضافة عميل</button>`);
  }
  const sortLabels = { recent: 'آخر نشاط', name: 'الاسم', amount: 'مبلغ الشهر' };
  return navBar({
    title: 'العملاء',
    actions: `<button class="nav-btn" data-act="cycleSort" aria-label="ترتيب">${icon('sort', 22)}<span class="xs">${sortLabels[ui.sort]}</span></button>
              <button class="nav-btn" data-act="newClient" aria-label="عميل جديد">${icon('plus', 26)}</button>`,
  }) + `
  <div class="page">
    <label class="search">${icon('search', 18)}<input id="search" type="search" placeholder="ابحث باسم العميل" value="${esc(ui.search)}" autocomplete="off"></label>
    <div id="clientList"></div>
  </div>`;
}

function renderClientList() {
  const box = $('#clientList');
  if (!box) return;
  const month = rep.currentRange('month');
  const q = ui.search.trim();
  let list = data.clients.filter((c) => !q || c.name.includes(q));
  const totals = new Map(), last = new Map(), counts = new Map();
  for (const e of data.entries) {
    if (e.date >= month.from && e.date < month.to) totals.set(e.clientId, (totals.get(e.clientId) || 0) + e.amount);
    if (!last.has(e.clientId) || e.date > last.get(e.clientId)) last.set(e.clientId, e.date);
    counts.set(e.clientId, (counts.get(e.clientId) || 0) + 1);
  }
  if (ui.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  else if (ui.sort === 'amount') list.sort((a, b) => (totals.get(b.id) || 0) - (totals.get(a.id) || 0));
  else list.sort((a, b) => b.updatedAt - a.updatedAt);

  box.innerHTML = list.length ? `<div class="group">${list.map((c) => `
    <a class="row" href="#/c/${encodeURIComponent(c.id)}">
      <span class="avatar">${esc([...c.name][0] || '؟')}</span>
      <span class="grow"><span class="title">${esc(c.name)}</span>
        <span class="muted xs">${last.has(c.id) ? `آخر قيد: ${fmtDate(last.get(c.id), { day: 'numeric', month: 'short' })} · ${num(counts.get(c.id))} قيد` : 'لا توجد قيود'}</span></span>
      <span class="end-col"><b class="mono">${money(totals.get(c.id) || 0)}</b><span class="muted xs">هذا الشهر</span></span>
      ${icon('forward', 16, 'chev')}
    </a>`).join('')}</div>`
    : empty('search', 'لا نتائج', `لا يوجد عميل يطابق «${esc(q)}».`);
}

// ---------------------------------------------------------------- صفحة العميل
function vClient(id) {
  const c = data.byId.get(id);
  if (!c) return navBar({ back: ['#/', 'العملاء'], title: 'غير موجود' }) + empty('users', 'العميل غير موجود', 'ربما حُذف.');
  const es = data.entries.filter((e) => e.clientId === id);
  const w = rep.currentRange('week'), m = rep.currentRange('month');
  const sw = rep.summarize(es, w.from, w.to), sm = rep.summarize(es, m.from, m.to), sa = rep.summarize(es, '0000', null);
  const from = { week: w.from, month: m.from, all: '0000' }[ui.filter];
  const visible = es.filter((e) => e.date >= from)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const days = new Map();
  for (const e of visible) { if (!days.has(e.date)) days.set(e.date, []); days.get(e.date).push(e); }

  const sections = [...days].map(([day, items]) => `
    <div class="sec-head"><span>${fmtDate(day)}</span><b class="mono">${money(items.reduce((s, e) => s + e.amount, 0))}</b></div>
    <div class="group">${items.map((e) => `
      <button class="row" data-act="editEntry" data-id="${e.id}">
        <span class="grow"><span class="title">${icon('box', 16, 'muted')} ${num(e.qty)}</span>
          ${e.note ? `<span class="muted xs">${esc(e.note)}</span>` : ''}</span>
        <b class="mono ${e.amount ? 'tone-success' : 'muted'}">${money(e.amount)}</b>
      </button>`).join('')}</div>`).join('');

  return navBar({
    back: ['#/', 'العملاء'], title: c.name,
    actions: `<button class="nav-btn" data-act="clientMenu" data-id="${c.id}" aria-label="المزيد">${icon('more', 24)}</button>`,
  }) + `
  <div class="page with-bottom">
    <div class="stats3">${card('الأسبوع', sw.amount, sw.qty)}${card('الشهر', sm.amount, sm.qty)}${card('الإجمالي', sa.amount, sa.qty)}</div>
    ${seg('filter', [['week', 'هذا الأسبوع'], ['month', 'هذا الشهر'], ['all', 'الكل']])}
    ${sections || empty('file', 'لا توجد قيود في هذه الفترة', 'سجّل قيداً جديداً من الزر بالأسفل.')}
  </div>
  <div class="bottom-bar"><button class="btn primary wide" data-act="newEntry" data-id="${c.id}">${icon('plus-circle', 20)} قيد جديد</button></div>`;
}

const seg = (key, opts) => `<div class="seg" role="tablist">${opts.map(([v, l]) =>
  `<button role="tab" aria-selected="${ui[key] === v}" class="${ui[key] === v ? 'on' : ''}" data-act="seg" data-key="${key}" data-val="${v}">${l}</button>`).join('')}</div>`;

// ---------------------------------------------------------------- التقارير
function vReports(fixedId) {
  const fixed = fixedId ? data.byId.get(fixedId) : null;
  const scope = fixed?.id || ui.reportClient;
  const es = scope ? data.entries.filter((e) => e.clientId === scope) : data.entries;
  const list = rep.series(es, ui.period, 12);
  const cur = list[list.length - 1], prev = list[list.length - 2];
  const key = ui.metric === 'amount' ? 'amount' : 'qty';
  const max = Math.max(...list.map((s) => s[key]), 1);
  const ranking = scope ? [] : rep.ranking(es, data.byId, cur.from, cur.to);

  const bars = list.map((s, i) => {
    const h = Math.max(2, (s[key] / max) * 100);
    const val = key === 'amount' ? money(s.amount) : num(s.qty);
    return `<div class="bar-col" title="${esc(rep.label(s, ui.period))}: ${esc(val)}">
      <div class="bar ${i === list.length - 1 ? 'cur' : ''}" style="height:${h}%"></div>
      <span class="xs muted">${(list.length - 1 - i) % (ui.period === 'week' ? 3 : 2) === 0 ? esc(rep.label(s, ui.period, true)) : ''}</span></div>`;
  }).join('');

  return navBar({
    back: fixed ? [`#/c/${encodeURIComponent(fixed.id)}`, fixed.name] : null,
    title: fixed ? `تقرير ${fixed.name}` : 'التقارير',
    actions: `<button class="nav-btn" data-act="exportCsv" data-id="${fixedId || ''}" aria-label="تصدير">${icon('share', 22)}</button>`,
  }) + `
  <div class="page">
    ${fixed ? '' : `<div class="group"><label class="field"><span>العميل</span>
      <select data-act="reportClient"><option value="">كل العملاء</option>${data.clients.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'))
        .map((c) => `<option value="${c.id}" ${c.id === ui.reportClient ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label></div>`}
    ${seg('period', [['week', 'أسبوعي'], ['month', 'شهري']])}
    <div class="sec-head"><span>الفترة الحالية: ${esc(rep.label(cur, ui.period))}</span></div>
    <div class="kpis">
      ${kpi('إجمالي المبلغ', money(cur.amount), rep.change(cur.amount, prev.amount))}
      ${kpi('إجمالي الكمية', num(cur.qty), rep.change(cur.qty, prev.qty))}
      ${kpi('عدد القيود', num(cur.count))}
      ${kpi('متوسط يوم النشاط', money(cur.avgPerDay))}
    </div>
    <div class="sec-head"><span>الاتجاه — آخر ${num(12)} ${ui.period === 'week' ? 'أسبوعاً' : 'شهراً'}</span></div>
    <div class="group pad">${seg('metric', [['amount', 'المبلغ'], ['qty', 'الكمية']])}<div class="chart">${bars}</div></div>
    ${ranking.length ? `<div class="sec-head"><span>ترتيب العملاء في الفترة الحالية</span></div>
      <div class="group">${ranking.slice(0, 10).map((r, i) => `<div class="row"><span class="rank">${num(i + 1)}</span>
        <span class="grow"><span class="title">${esc(r.name)}</span><span class="muted xs">كمية ${num(r.qty)} · ${num(r.count)} قيد</span></span>
        <b class="mono">${money(r.amount)}</b></div>`).join('')}</div>` : ''}
    <div class="sec-head"><span>التفاصيل حسب الفترة</span></div>
    <div class="group">${[...list].reverse().map((s) => `<div class="row">
      <span class="grow"><span class="title">${esc(rep.label(s, ui.period))}</span>
      <span class="muted xs">${num(s.count)} قيد · ${num(s.days)} يوم نشاط · كمية ${num(s.qty)}</span></span>
      <b class="mono ${s.count ? '' : 'muted'}">${money(s.amount)}</b></div>`).join('')}</div>
  </div>`;
}

const kpi = (label, value, ch) => `<div class="stat"><span class="muted sm">${label}</span><b class="mono big">${value}</b>
  ${ch != null ? `<span class="xs ${ch >= 0 ? 'tone-success' : 'tone-danger'}">${pct(ch)} عن السابقة</span>` : ''}</div>`;

// ---------------------------------------------------------------- الإعدادات
function syncBoxHtml() {
  const [label, ic, tone] = sync.STATUS[sync.state.status] || sync.STATUS.idle;
  return `
    <div class="row"><span class="tone-${tone}">${icon(ic, 20)}</span><span class="grow">${esc(label)}${sync.state.message ? `<span class="muted xs">${esc(sync.state.message)}</span>` : ''}</span></div>
    <div class="row"><span class="grow">الاتصال</span><span class="muted">${navigator.onLine ? 'متصل' : 'غير متصل'}</span></div>
    <div class="row"><span class="grow">آخر نسخة محلية</span><span class="muted">${relTime(sync.state.lastLocal)}</span></div>
    <div class="row"><span class="grow">آخر رفع إلى Drive</span><span class="muted">${relTime(sync.state.lastCloud)}</span></div>
    ${sync.state.pending ? `<div class="row tone-warning">${icon('clock', 18)}<span class="grow">توجد تعديلات بانتظار الرفع</span></div>` : ''}
    <button class="row link" data-act="backupNow">${icon('refresh', 18)}<span class="grow">نسخ احتياطي الآن</span></button>`;
}

function vSettings() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return navBar({ title: 'الإعدادات' }) + `
  <div class="page">
    ${standalone ? '' : `<div class="note">${icon('share', 20)}<div><b>ثبّت التطبيق على الشاشة الرئيسية</b><br>
      <span class="sm">في Safari اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية». هكذا يعمل التطبيق كاملاً دون إنترنت، وتبقى بياناته محفوظة بشكل دائم.</span></div></div>`}
    <div class="sec-head"><span>حسابي</span></div>
    <div class="group">
      <div class="row">${icon('google', 20)}<span class="grow">${esc(acct.current()?.name || 'حساب Google')}<span class="muted xs" dir="ltr">${esc(acct.current()?.email)}</span></span></div>
      ${auth.linked ? '' : `<button class="row link" data-act="signIn">${icon('cloud-upload', 18)}<span class="grow">السماح بالنسخ الاحتياطي على Google Drive</span></button>`}
      <button class="row danger" data-act="logout">${icon('logout', 18)}<span class="grow">تسجيل الخروج</span></button>
    </div>
    <p class="foot">يُحفظ النسخ في مجلد مخفي خاص بالتطبيق داخل Google Drive، ولا يصل التطبيق إلى أي ملفات أخرى لديك. بعد تسجيل الخروج تبقى بياناتك على هذا الجهاز، ولا تظهر إلا بعد الدخول بحسابك.</p>

    <div class="sec-head"><span>حالة النسخ الاحتياطي</span></div>
    <div class="group" id="syncBox">${syncBoxHtml()}</div>

    <div class="sec-head"><span>الاستعادة والملفات</span></div>
    <div class="group">
      <a class="row link" href="#/restore">${icon('history', 18)}<span class="grow">استعادة من نسخة احتياطية</span>${icon('forward', 16, 'chev')}</a>
      <button class="row link" data-act="exportJson">${icon('download', 18)}<span class="grow">حفظ نسخة كملف على الجهاز</span></button>
    </div>

    <div class="sec-head"><span>التفضيلات</span></div>
    <div class="group">
      <label class="field"><span>العملة</span><select data-act="setCurrency">${CURRENCIES.map((c) =>
        `<option value="${c}" ${c === settings.currency ? 'selected' : ''}>${curName(c)} (${c})</option>`).join('')}</select></label>
      <label class="field"><span>شكل الأرقام</span><select data-act="setDigits">
        <option value="latn" ${settings.digits === 'latn' ? 'selected' : ''}>123</option>
        <option value="arab" ${settings.digits === 'arab' ? 'selected' : ''}>١٢٣</option></select></label>
      <label class="field"><span>بداية الأسبوع</span><select data-act="setWeek">
        ${[[6, 'السبت'], [0, 'الأحد'], [1, 'الاثنين']].map(([v, l]) => `<option value="${v}" ${settings.weekStart === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>

    <div class="sec-head"><span>إحصاءات</span></div>
    <div class="group">
      <div class="row"><span class="grow">عدد العملاء</span><span class="muted">${num(data.clients.length)}</span></div>
      <div class="row"><span class="grow">عدد القيود</span><span class="muted">${num(data.entries.length)}</span></div>
    </div>
    <p class="foot center">ANAS · الإصدار 1.0</p>
  </div>`;
}

function curName(code) {
  try { return new Intl.DisplayNames(['ar'], { type: 'currency' }).of(code); } catch { return code; }
}

// ---------------------------------------------------------------- الاستعادة
function vRestore() {
  return navBar({ back: ['#/settings', 'الإعدادات'], title: 'الاستعادة' }) + `
  <div class="page">
    <div class="sec-head"><span>Google Drive</span></div>
    <div class="group" id="cloudList"><div class="row muted">${auth.linked ? 'جارٍ التحميل…' : 'اسمح بالنسخ على Google Drive من الإعدادات لعرض النسخ السحابية.'}</div></div>
    <div class="sec-head"><span>على هذا الجهاز</span></div>
    <div class="group" id="localList"><div class="row muted">جارٍ التحميل…</div></div>
    <p class="foot">يُحتفظ بنسخة لكل ساعة نشاط (آخر ٧٢ نسخة)، وتعمل دون إنترنت.</p>
    <div class="group"><label class="row link">${icon('upload', 18)}<span class="grow">استيراد من ملف…</span>
      <input type="file" accept="application/json,.json" data-act="importFile" hidden></label></div>
  </div>`;
}

async function loadCloudList() {
  const local = await db.listLocalBackups();
  const ll = $('#localList');
  if (ll) ll.innerHTML = local.length ? local.map((b) => `<button class="row" data-act="restoreLocal" data-id="${esc(b.id)}">
      <span class="grow"><span class="title">${b.tag === 'pre-restore' ? 'قبل آخر استعادة' : 'نسخة محلية'}</span><span class="muted xs">${fmtDateTime(b.createdAt)}</span></span>
      <span class="muted xs">${(b.size / 1024).toFixed(1)} KB</span></button>`).join('')
    : '<div class="row muted">لا توجد نسخ محلية بعد.</div>';

  const cl = $('#cloudList');
  if (!cl || !auth.linked) return;
  if (!navigator.onLine) { cl.innerHTML = '<div class="row muted">لا يوجد اتصال بالإنترنت.</div>'; return; }
  if (!auth.token) { cl.innerHTML = `<button class="row link" data-act="signInSilent">${icon('refresh', 18)}<span class="grow">تحديث الجلسة لعرض النسخ</span></button>`; return; }
  try {
    const files = await sync.cloudBackups();
    cl.innerHTML = files.length ? files.map((f) => `<button class="row" data-act="restoreCloud" data-id="${esc(f.id)}" data-name="${esc(f.name)}">
        <span class="grow"><span class="title">${f.name.endsWith('ledger-latest.json') ? 'أحدث نسخة' : esc(f.name.replace(/^u-[^-]+-/, ''))}</span><span class="muted xs">${fmtDateTime(Date.parse(f.modifiedTime))}</span></span>
        <span class="muted xs">${((Number(f.size) || 0) / 1024).toFixed(1)} KB</span></button>`).join('')
      : '<div class="row muted">لا توجد نسخ سحابية بعد.</div>';
  } catch (e) {
    cl.innerHTML = `<div class="row tone-danger">${esc(e.message)}</div>`;
  }
}

// ---------------------------------------------------------------- النوافذ المنبثقة
function sheet(html, mount) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  mount?.(wrap, close);
  return close;
}

function confirmBox(title, message, ok = 'تأكيد', danger = false) {
  return new Promise((resolve) => {
    sheet(`<div class="dialog"><h3>${esc(title)}</h3>${message ? `<p class="muted">${esc(message)}</p>` : ''}
      <button class="btn ${danger ? 'danger' : 'primary'} wide" data-r="1">${esc(ok)}</button>
      <button class="btn wide" data-r="0">إلغاء</button></div>`, (w, close) => {
      w.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => { close(); resolve(b.dataset.r === '1'); });
      w.addEventListener('click', (e) => { if (e.target === w) resolve(false); });
    });
  });
}

function actionMenu(items) {
  sheet(`<div class="dialog">${items.map((it, i) => `<button class="btn wide ${it.danger ? 'danger-text' : ''}" data-i="${i}">${it.icon ? icon(it.icon, 18) : ''} ${esc(it.label)}</button>`).join('')}
    <button class="btn wide" data-i="-1">إلغاء</button></div>`, (w, close) => {
    w.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => { close(); items[b.dataset.i]?.run(); });
  });
}

export function toast(msg, tone = '') {
  const t = document.createElement('div');
  t.className = `toast ${tone}`; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2600);
}

function clientForm(client) {
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav"><button type="button" class="nav-btn" data-close>إلغاء</button><b>${client ? 'تعديل العميل' : 'عميل جديد'}</b><button class="nav-btn strong">حفظ</button></div>
    <div class="group"><label class="field col"><span>الاسم</span><input name="name" required autocomplete="name" value="${esc(client?.name)}"></label></div>
    <div class="group"><label class="field col"><span>ملاحظات</span><textarea name="notes" rows="3">${esc(client?.notes)}</textarea></label></div>
    <p class="err" hidden></p></form>`, (w, close) => {
    const f = $('form', w), el = f.elements;   // f.name محجوز لاسم النموذج نفسه
    $('[data-close]', w).onclick = close;
    setTimeout(() => el['name'].focus(), 300);
    f.oninput = () => { $('.err', w).hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!el['name'].value.trim()) { const er = $('.err', w); er.textContent = 'أدخل اسم العميل'; er.hidden = false; return; }
      const id = await db.saveClient({ id: client?.id, name: el['name'].value, notes: el['notes'].value });
      close();
      if (!client) go(`#/c/${encodeURIComponent(id)}`);
    };
  });
}

function entryForm(client, entry) {
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav"><button type="button" class="nav-btn" data-close>إلغاء</button><b>${entry ? 'تعديل القيد' : 'قيد جديد'} — ${esc(client.name)}</b><button class="nav-btn strong">حفظ</button></div>
    <div class="group"><label class="field"><span>التاريخ</span><input name="date" type="date" value="${entry?.date || today()}" max="2100-12-31" required></label></div>
    <div class="sec-head"><span>التفاصيل</span></div>
    <div class="group">
      <label class="field"><span>الكمية</span><input name="qty" inputmode="decimal" placeholder="0" value="${entry?.qty || ''}" autocomplete="off"></label>
      <label class="field"><span>المبلغ المستلم (${esc(settings.currency)})</span><input name="amount" inputmode="decimal" placeholder="0" value="${entry ? (entry.amount / 100 || '') : ''}" autocomplete="off"></label>
    </div>
    <div class="sec-head"><span>ملاحظات</span></div>
    <div class="group"><label class="field col"><textarea name="note" rows="2" placeholder="اختياري">${esc(entry?.note)}</textarea></label></div>
    ${entry ? `<div class="group"><button type="button" class="row danger" data-del><span class="grow">حذف القيد</span>${icon('trash', 18)}</button></div>`
      : `<div class="group"><label class="field"><span>إضافة قيد آخر بعد الحفظ</span><input name="again" type="checkbox" class="switch"></label></div>`}
    <p class="err" hidden></p></form>`, (w, close) => {
    const f = $('form', w), err = $('.err', w);
    $('[data-close]', w).onclick = close;
    if (!entry) setTimeout(() => f.qty.focus(), 300);
    f.oninput = () => { err.hidden = true; };
    const del = $('[data-del]', w);
    if (del) del.onclick = async () => {
      if (await confirmBox('حذف هذا القيد؟', '', 'حذف', true)) { await db.deleteEntry(entry); close(); toast('حُذف القيد'); }
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const qty = parseNumber(f.qty.value), amount = parseNumber(f.amount.value), note = f.note.value.trim();
      const fail = (m) => { err.textContent = m; err.hidden = false; };
      if (!f.date.value) return fail('اختر التاريخ');
      if (qty == null) return fail('الكمية غير صالحة');
      if (amount == null) return fail('المبلغ غير صالح');
      if (!qty && !amount && !note) return fail('أدخل كمية أو مبلغاً أو ملاحظة');
      await db.saveEntry({ id: entry?.id, clientId: client.id, date: f.date.value, qty, amount, note });
      if (!entry && f.again?.checked) {
        f.qty.value = ''; f.amount.value = ''; f.note.value = ''; f.qty.focus();
        toast('حُفظ القيد', 'ok');
      } else close();
    };
  });
}

// ---------------------------------------------------------------- الإجراءات
async function shareOrDownload(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function doRestore(fn) {
  if (!(await confirmBox('استبدال كل البيانات الحالية بهذه النسخة؟', 'ستُحفظ نسخة من بياناتك الحالية تلقائياً قبل الاستعادة.', 'استعادة', true))) return;
  try { await fn(); toast('تمت الاستعادة', 'ok'); go('#/'); }
  catch (e) { toast('فشلت الاستعادة: ' + e.message, 'bad'); }
}

const actions = {
  newClient: () => clientForm(null),
  cycleSort: () => { ui.sort = { recent: 'name', name: 'amount', amount: 'recent' }[ui.sort]; render(); },
  seg: (el) => { ui[el.dataset.key] = el.dataset.val; render(); },
  newEntry: (el) => entryForm(data.byId.get(el.dataset.id), null),
  editEntry: (el) => { const e = data.entries.find((x) => x.id === el.dataset.id); if (e) entryForm(data.byId.get(e.clientId), e); },
  clientMenu: (el) => {
    const c = data.byId.get(el.dataset.id);
    const items = [
      { label: 'تقرير العميل', icon: 'chart', run: () => go(`#/reports/${encodeURIComponent(c.id)}`) },
      { label: 'تعديل البيانات', icon: 'edit', run: () => clientForm(c) },
    ];
    items.push({ label: 'حذف العميل', icon: 'trash', danger: true, run: async () => {
      const n = data.entries.filter((e) => e.clientId === c.id).length;
      if (await confirmBox(`حذف ${c.name} وكل قيوده؟`, `سيُحذف ${num(n)} قيداً. يمكنك الاسترجاع لاحقاً من النسخ الاحتياطية.`, 'حذف', true)) {
        await db.deleteClient(c.id); go('#/'); toast('حُذف العميل');
      }
    } });
    actionMenu(items);
  },
  exportCsv: (el) => {
    const fixed = el.dataset.id ? data.byId.get(el.dataset.id) : null;
    const scope = fixed?.id || ui.reportClient;
    const es = scope ? data.entries.filter((e) => e.clientId === scope) : data.entries;
    const name = scope ? data.byId.get(scope)?.name : 'كل العملاء';
    const title = `تقرير ${ui.period === 'week' ? 'أسبوعي' : 'شهري'} — ${name}`;
    shareOrDownload(`ANAS-report-${ui.period}.csv`, rep.csv(rep.series(es, ui.period, 12), ui.period, title), 'text/csv');
  },
  syncTap: () => {
    const s = sync.state.status;
    if (s === 'needsAuth') auth.signIn({ silent: true });
    else if (s === 'notLinked') go('#/settings');
    else toast(sync.STATUS[s][0]);
  },
  signIn: () => { try { auth.signIn(); } catch (e) { toast(e.message, 'bad'); } },
  signInSilent: () => auth.signIn({ silent: true }),
  backupNow: () => sync.backupNow(),
  logout: async () => {
    const warn = sync.state.pending ? ' توجد تعديلات لم تُرفع بعد إلى Drive، وسترتفع عند دخولك القادم.' : '';
    if (!(await confirmBox('تسجيل الخروج؟', 'تبقى بياناتك محفوظة على هذا الجهاز، وتظهر عند الدخول مرة أخرى.' + warn, 'تسجيل الخروج', true))) return;
    auth.forgetToken();
    acct.signOut();
    location.hash = '#/';
    location.reload();
  },
  exportJson: async () => {
    const snap = await db.makeSnapshot();
    shareOrDownload(`ANAS-backup-${today()}.json`, JSON.stringify(snap), 'application/json');
  },
  restoreLocal: (el) => doRestore(async () => {
    const b = (await db.listLocalBackups()).find((x) => x.id === el.dataset.id);
    await sync.restoreJson(b.data);
  }),
  restoreCloud: (el) => doRestore(() => sync.restoreFromCloud({ id: el.dataset.id })),
};

const changeActions = {
  reportClient: (el) => { ui.reportClient = el.value; render(); },
  setCurrency: (el) => { settings.currency = el.value; render(); },
  setDigits: (el) => { settings.digits = el.value; render(); },
  setWeek: (el) => { settings.weekStart = Number(el.value); render(); },
  importFile: async (el) => {
    const f = el.files?.[0]; el.value = '';
    if (!f) return;
    const text = await f.text();
    doRestore(() => sync.restoreJson(text));
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
  const fn = actions[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-act]');
  changeActions[el?.dataset.act]?.(el);
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'search') { ui.search = e.target.value; renderClientList(); }
});

// ---------------------------------------------------------------- شاشة الدخول
function vAuth(error = '') {
  document.body.classList.add('auth-mode');
  view.innerHTML = `
  <div class="auth">
    <img class="auth-logo" src="icons/icon-192.png" alt="" width="84" height="84">
    <h1>ANAS</h1>
    <p class="muted">يوميات وحسابات العملاء</p>
    <button class="btn google wide" data-google><svg width="22" height="22" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.6 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.1-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg><span>تسجيل الدخول بحساب Google</span></button>
    <p class="err" ${error ? '' : 'hidden'}>${esc(error)}</p>
    <div class="auth-info">
      <p>${icon('lock', 18)}<span>بياناتك لا تظهر إلا بعد الدخول بحسابك.</span></p>
      <p>${icon('cloud-check', 18)}<span>يُنسخ احتياطياً تلقائياً إلى Google Drive الخاص بك.</span></p>
      <p>${icon('users', 18)}<span>ليس لديك حساب Google؟ اضغط الزر ثم اختر «إنشاء حساب». ونسيت كلمة المرور تجدها في صفحة Google نفسها.</span></p>
    </div>
  </div>`;
  const btn = $('[data-google]', view), err = $('.err', view);
  btn.onclick = () => {
    if (!navigator.onLine) { err.textContent = 'تسجيل الدخول يحتاج اتصالاً بالإنترنت.'; err.hidden = false; return; }
    try { btn.disabled = true; auth.signIn({ chooseAccount: true }); }
    catch (e) { btn.disabled = false; err.textContent = e.message; err.hidden = false; }
  };
}
// ---------------------------------------------------------------- الإقلاع
async function boot() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('تحديث جديد جاهز — أعد فتح التطبيق');
        });
      });
    }).catch(() => {});
  }
  navigator.storage?.persist?.().catch(() => {});

  // العودة من صفحة Google: تبدأ جلسة الحساب أو تتجدد.
  const redirect = await auth.handleRedirect();
  if (redirect?.ok && redirect.newSession) { location.reload(); return; }   // بداية نظيفة لبيانات هذا الحساب

  // لا شيء يُفتح قبل تسجيل الدخول.
  if (!acct.current()) { vAuth(redirect && !redirect.ok ? redirect.error : ''); return; }
  if (redirect && !redirect.ok && redirect.error) toast(redirect.error, 'bad');
  if (redirect?.ok && redirect.noDrive) toast('لم تُمنح صلاحية Google Drive، فالنسخ الاحتياطي متوقف', 'bad');
  if (redirect?.ok && redirect.firstLink) sync.accountDidChange();
  sync.start();
  sync.subscribe(updateSyncBadges);
  db.onChange(() => render());
  window.addEventListener('hashchange', render);
  window.addEventListener('online', updateSyncBadges);
  window.addEventListener('offline', updateSyncBadges);
  await render();
  await sync.reconcile();

  // جلسة Google منتهية (تدوم ساعة) وهناك ما ينتظر الرفع: تجديد صامت مرة واحدة لكل فتح.
  if (auth.linked && !auth.token && navigator.onLine && sync.state.pending && !sessionStorage.getItem('auth.triedSilent')) {
    sessionStorage.setItem('auth.triedSilent', '1');
    try { auth.signIn({ silent: true }); return; } catch { /* نكمل دون تجديد */ }
  }

  // جهاز جديد + قاعدة فارغة + نسخة سحابية ← اقتراح الاستعادة.
  if (auth.token && !data.clients.length) {
    const file = await sync.initialRestoreCandidate();
    if (file && await confirmBox('وُجدت نسخة احتياطية على Google Drive', `آخر تحديث: ${fmtDateTime(Date.parse(file.modifiedTime))}. هل تريد استعادة بياناتك؟`, 'استعادة البيانات')) {
      try { await sync.restoreFromCloud(file); toast('تمت الاستعادة', 'ok'); } catch (e) { toast(e.message, 'bad'); }
    }
  }
}

boot().catch((e) => { view.innerHTML = empty('cloud-x', 'تعذّر تشغيل التطبيق', esc(e.message)); });
