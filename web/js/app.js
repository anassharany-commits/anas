// ANAS — الواجهة والتنقل.
import * as db from './db.js';
import * as sync from './sync.js';
import * as rep from './reports.js';
import { auth } from './drive.js';
import * as acct from './account.js';
import * as pin from './pin.js';
import * as cloud from './cloud.js';
import { icon } from './icons.js';
import { esc, money, num, pct, parseNumber, settings, today, fmtDate, fmtDateTime, relTime, CURRENCIES, curName, curSym } from './util.js';

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
/** ترتيب العملاء: أبجدي افتراضياً ويعود أبجدياً عند كل فتح للتطبيق. */
const SORTS = { name: 'أبجدي', recent: 'آخر حركة', qty: 'الكمية', amount: 'المبلغ', count: 'عدد القيود', manual: 'ترتيب يدوي' };
const ui = { search: '', filter: 'month', period: 'week', metric: 'amount', reportClient: '',
  pick: null,   // وضع التحديد في الكشف الكامل: مجموعة معرّفات القيود المحددة (null = متوقف)
  from: rep.currentRange('month').from, to: today(), day: today() };   // الفترة المحددة: من بداية الشهر حتى اليوم
let data = { clients: [], entries: [], byId: new Map() };
let lastRoute = '';

// ---------------------------------------------------------------- التنقل
function route() {
  const [, name = '', id = ''] = (location.hash || '#/').split('/');
  return { name: name || 'home', id: decodeURIComponent(id) };
}
const go = (hash) => { location.hash = hash; };
const can = acct.can;
const shared = () => acct.ledger();   // دفتر شاركه معي غيري (null = دفتري)

/** اختيار الترتيب محفوظ على الجهاز. «يدوي» يظهر بعد أن يرتّب المالك عملاءه أول مرة. */
const hasOrder = () => data.clients.some((c) => c.order != null);
const clientSort = () => { const s = settings.clientSort; return s in SORTS && (s !== 'manual' || hasOrder()) ? s : 'name'; };
/** العملاء بالترتيب المختار (المستخدم المضاف: حسب الحركات التي يراها فقط). */
function sortedClients() {
  const since = acct.viewSince();
  return rep.sortClients(data.clients, since ? data.entries.filter((e) => e.date >= since) : data.entries, clientSort());
}

async function load() {
  const [clients, entries, deleted] = await Promise.all([db.allClients(), db.allEntries(), db.allDeleted()]);
  data = { clients, entries, deleted, byId: new Map(clients.map((c) => [c.id, c])) };
}

async function render() {
  await load();
  const r = route();
  // الصلاحيات: الصفحات غير المسموحة تعود للرئيسية.
  if ((['clients', 'c', 'cq', 'cr'].includes(r.name) && !can.clients) || (r.name === 'reports' && !can.reports)
    || (['restore', 'users'].includes(r.name) && !can.manage)) { go('#/'); return; }
  document.body.classList.toggle('no-clients', !can.clients);
  document.body.classList.toggle('no-reports', !can.reports);
  const key = r.name + '/' + r.id;
  const views = { home: vHome, clients: vClients, c: vClient, cq: (id) => vStatement(id, 'qty'), cr: (id) => vStatement(id, 'receipt'), reports: vReports, settings: vSettings, restore: vRestore, users: vUsers, my: vMine };
  if (key !== lastRoute) ui.pick = null;   // الخروج من الكشف يلغي التحديد
  if (r.name !== 'reports') ui.demo = null;   // المعاينة التجريبية تخص صفحة التقارير وحدها
  view.innerHTML = (views[r.name] || vHome)(r.id);
  document.body.classList.toggle('home-mode', !views[r.name] || r.name === 'home');   // الرئيسية بلا شريط سفلي
  const tab = { c: 'clients', cq: 'clients', cr: 'clients', restore: 'settings', users: 'settings', my: 'home' }[r.name] || r.name;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  if (key !== lastRoute) { window.scrollTo(0, 0); lastRoute = key; }
  if (r.name === 'clients') renderClientList();
  if (r.name === 'restore') loadCloudList();
  if (r.name === 'users') loadUsers();
  updatePick();
  updateSyncBadges();
}

// ---------------------------------------------------------------- مكوّنات
const navBar = ({ back, title, actions = '', below = '' }) => `
  <div class="page-head">
  <header class="nav">
    <div class="nav-side">${back ? `<a class="nav-btn" href="${back[0]}">${icon('back', 22)}<span>${esc(back[1])}</span></a>` : syncBadge()}</div>
    <div class="nav-side end">${actions}</div>
  </header>
  <h1 class="large-title">${esc(title)}</h1>${below}
  </div>`;

/** ما يثبت تحت العنوان عند النزول (المجاميع والفلاتر): يُمرَّر في below. */
const pinMore = (html) => `<div class="pin-more">${html}</div>`;

const syncBadge = () => `<button class="sync-badge" data-act="syncTap" aria-label="حالة النسخ الاحتياطي"></button>`;

/** الشارة: في الدفتر المشترك تعرض حالة المزامنة، وفي دفتري حالة النسخ الاحتياطي (أو المزامنة إن تعثّرت). */
function badgeState() {
  const cloudBad = ['needsAuth', 'denied', 'error', 'offline', 'syncing'].includes(cloud.state.status);
  if (shared() || (cloud.configured() && cloudBad && cloud.state.status !== 'syncing')) return [cloud.STATUS[cloud.state.status] || cloud.STATUS.idle, cloud.state.status === 'syncing'];
  return [sync.STATUS[sync.state.status] || sync.STATUS.idle, ['saving', 'uploading'].includes(sync.state.status)];
}
function updateSyncBadges() {
  const [[label, ic, tone, short], busy] = badgeState();
  document.querySelectorAll('.sync-badge').forEach((b) => {
    b.className = `sync-badge tone-${tone}` + (busy ? ' pulse' : '');
    b.setAttribute('aria-label', label);
    b.innerHTML = `${icon(ic, 20)}${short ? `<span>${esc(short)}</span>` : ''}`;
  });
  const box = $('#syncBox');
  if (box) box.innerHTML = syncBoxHtml();
  const cb = $('#cloudBox');
  if (cb) cb.innerHTML = cloudBoxHtml();
}


const empty = (ic, title, body, action = '') => `
  <div class="empty">${icon(ic, 44)}<h3>${title}</h3><p class="muted">${body}</p>${action}</div>`;

/**
 * شريط الإدخال السفلي: قيد جديد وسند صرف (حسب الصلاحية). id فارغ = يُختار العميل في النموذج.
 * links: في صفحة العميل يظهر تحت الزرين رابطا الكشف الكامل (كل القيود، كل السندات).
 */
const entryBar = (id = '', links = false) => {
  const btns = [
    can.addKind('qty') && `<button class="btn primary" data-act="newEntry" data-kind="qty" data-id="${esc(id)}">${icon('plus-circle', 20)} قيد جديد</button>`,
    can.addKind('receipt') && `<button class="btn success" data-act="newEntry" data-kind="receipt" data-id="${esc(id)}">${icon('cash', 20)} سند صرف</button>`,
  ].filter(Boolean);
  const nav = links ? `<nav class="bar-links" aria-label="الكشف الكامل">
      <a href="#/cq/${encodeURIComponent(id)}">${icon('box', 16)} كل قيود العميل</a>
      <a href="#/cr/${encodeURIComponent(id)}">${icon('cash', 16)} كل سندات العميل</a></nav>` : '';
  if (!btns.length && !nav) return '';
  return `<div class="bottom-bar">${btns.length ? `<div class="bar-btns">${btns.join('')}</div>` : ''}${nav}</div>`;
};
const hasEntryBar = () => can.addKind('qty') || can.addKind('receipt');

// ---------------------------------------------------------------- العملاء
function vClients() {
  if (!data.clients.length) {
    return navBar({ title: 'العملاء' }) + (can.addClient
      ? empty('users', 'ابدأ بإضافة أول عميل', 'سجّل يوميات وحسابات كل عميل في مكان واحد، حتى دون إنترنت.',
        `<button class="btn primary" data-act="newClient">${icon('plus', 18)} إضافة عميل</button>`)
      : empty('users', 'لا يوجد عملاء بعد', 'يظهر هنا العملاء الذين يضيفهم صاحب الدفتر.'));
  }
  return navBar({
    title: 'العملاء',
    actions: `<button class="nav-btn" data-act="sortMenu" aria-label="ترتيب">${icon('sort', 22)}<span class="xs">${SORTS[clientSort()]}</span></button>
              ${can.addClient ? `<button class="nav-btn" data-act="newClient" aria-label="عميل جديد">${icon('plus', 26)}</button>` : ''}`,
    below: `<label class="search">${icon('search', 18)}<input id="search" type="search" placeholder="ابحث باسم العميل" value="${esc(ui.search)}" autocomplete="off"></label>`,
  }) + `
  <div class="page ${hasEntryBar() ? 'with-bottom' : ''}">
    <div id="clientList"></div>
  </div>
  ${entryBar()}`;
}

function renderClientList() {
  const box = $('#clientList');
  if (!box) return;
  const month = rep.currentRange('month');
  const q = ui.search.trim();
  const since = acct.viewSince();   // من يضيف فقط: آخر 30 يوماً
  const totals = new Map(), mQty = new Map(), last = new Map(), counts = new Map(), qty = new Map(), amount = new Map();
  const debit = (e) => (rep.isCredit(e) ? 0 : e.amount);
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  for (const e of data.entries) {
    if (since && e.date < since) continue;
    if (since || (e.date >= month.from && e.date < month.to)) { add(totals, e.clientId, debit(e)); add(mQty, e.clientId, e.qty); }
    if (!last.has(e.clientId) || e.date > last.get(e.clientId)) last.set(e.clientId, e.date);
    add(counts, e.clientId, 1); add(qty, e.clientId, e.qty); add(amount, e.clientId, debit(e));
  }
  const all = sortedClients();
  const no = new Map(all.map((c, i) => [c.id, i + 1]));   // رقم العميل في القائمة الكاملة، فلا يتغير عند البحث
  const key = db.searchKey(q);
  const list = all.filter((c) => !key || db.searchKey(c.name).includes(key));
  // عمودا الكميات والصرف: للشهر الحالي، وعند الترتيب بالإجماليات يعرضان الإجمالي الكلي
  const allTime = !since && ['count', 'qty', 'amount'].includes(clientSort());
  const qtyOf = (c) => (allTime ? qty : mQty).get(c.id) || 0;
  const balOf = (c) => (allTime ? amount : totals).get(c.id) || 0;

  box.innerHTML = list.length ? `<div class="group">
    <div class="row list-head"><span class="avatar-space">م</span><span class="grow">العميل</span>
      <span class="num-col">الكميات</span><span class="num-col">الصرف ${esc(curSym())}</span><span class="chev-space"></span></div>
    ${list.map((c) => `
    <a class="row" href="#/c/${encodeURIComponent(c.id)}">
      <span class="avatar mono">${num(no.get(c.id))}</span>
      <span class="grow"><span class="title">${esc(c.name)}</span>
        <span class="muted xs">${last.has(c.id) ? `${num(counts.get(c.id))} قيد` : 'لا توجد قيود'}</span></span>
      <span class="num-col"><b class="mono">${num(qtyOf(c))}</b></span>
      <span class="num-col"><b class="mono">${num(balOf(c) / 100)}</b></span>
      ${icon('forward', 16, 'chev')}
    </a>`).join('')}</div>
    <p class="foot">الكميات والصرف ${since ? `لآخر ${num(acct.RECENT_DAYS)} يوماً (حسب صلاحيتك)` : allTime ? 'إجمالي كل الفترات' : 'لهذا الشهر'}</p>`
    : empty('search', 'لا نتائج', `لا يوجد عميل يطابق «${esc(q)}».`);
}

// ---------------------------------------------------------------- الصفحة الرئيسية
/** المسلّم له = مجموع سندات الصرف للعميل فقط (بالهللات). الكميات مستقلة ولا تُحسب منها أي مبالغ. */
const paidTone = (n) => (n ? 'tone-success' : 'muted');
const paidText = (n) => `مسلّم له ${money(n)}`;
/** وصف مختصر لنوع الحركة وقيمتها. */
const TYPE = { qty: 'كمية', receipt: 'مسلّم له', credit: 'له' };   // credit: مبالغ قديمة سُجّلت بنوع «له»، تُعرض ولا تدخل في أي مجموع
const valueText = (e) => (db.kindOf(e) === 'qty' ? num(e.qty) : money(e.amount));

/** اختصارات أعلى الرئيسية: التقارير، العملاء، والدفتر الآخر (أو العودة إلى دفتري). */
function homeShortcuts() {
  const cur = shared(), list = cloud.sharedCached().filter((x) => x.id !== cur?.id);
  const name = (x) => esc(x.ownerName || x.ownerEmail);
  const others = (cur ? 1 : 0) + list.length;
  return [
    can.reports && !onlyClient() && `<a class="quick" href="#/reports">${icon('chart', 22)}<span>التقارير</span></a>`,
    can.clients && !onlyClient() && `<a class="quick" href="#/clients">${icon('users', 22)}<span>العملاء</span></a>`,
    others > 1 ? `<button class="quick" data-act="ledgerMenu">${icon('book', 22)}<span>الدفاتر</span></button>`
      : cur ? `<button class="quick" data-act="switchLedger" data-id="">${icon('book', 22)}<span>دفتري</span></button>`
        : list.length ? `<button class="quick" data-act="switchLedger" data-id="${esc(list[0].id)}" aria-label="فتح دفتر ${name(list[0])} المشترك">${icon('book', 22)}<span>${name(list[0])}</span></button>` : '',
    `<a class="quick" href="#/settings">${icon('settings', 22)}<span>الإعدادات</span></a>`,
  ].filter(Boolean).join('');
}

function vHome() {
  const now = new Date();
  const first = (acct.current()?.name || '').trim().split(/\s+/)[0];
  const greet = now.getHours() < 12 ? 'صباح الخير' : 'مساء الخير';
  const mine = homeMine(), solo = onlyClient() && cloud.statements().length === 1;   // عميل فقط: كشفه مكان قائمة العملاء
  return `
  <div class="home">
    <div class="home-pin">
    <header class="home-top">
      ${syncBadge()}
      <nav class="quick-bar" aria-label="الوصول السريع">${homeShortcuts()}</nav>
    </header>
    <h1 class="home-greet">${greet}${first ? `، ${esc(first)}` : ''}</h1>
    <p class="home-date">${esc(fmtDate(today(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</p>
    ${ledgerBanner()}
    ${solo ? `<div class="home-stmt">${statementTop(cloud.statements()[0])}</div>` : mine ? '' : homeHead()}
    </div>
    ${mine}${mine && !onlyClient() ? homeHead() : ''}
    ${onlyClient() ? `<a class="btn wide" href="#/clients">${icon('book', 18)} إنشاء دفتر خاص بي</a>` : homeClients()}
  </div>`;
}

/** عنوان قائمة العملاء وأعمدتها في الرئيسية. */
const homeHead = () => {
  if (!can.clients || !data.clients.length) return '';
  const cols = !acct.viewSince();
  return `<div class="sec-head home-head${cols ? ' cols' : ''}"><span>العملاء (${num(data.clients.length)})${data.clients.length > 1 ? `<button class="sort-btn" data-act="sortMenu" aria-label="ترتيب العملاء حسب ${SORTS[clientSort()]}">${icon('sort', 16)}${SORTS[clientSort()]}</button>` : ''}</span>${cols ? '<span>الكمية</span><span>الرصيد</span>' : ''}</div>`;
};
/** قائمة العملاء في الرئيسية: بطاقة مرقّمة لكل عميل، فيها رصيده وآخر حركة له. */
function homeClients() {
  if (!can.clients) return empty('chart', 'صلاحيتك عرض التقارير', 'افتح التقارير من الأعلى.');
  if (!data.clients.length) {
    return can.addClient ? empty('users', 'ابدأ بإضافة أول عميل', 'يظهر هنا كل عميل مع رصيده وآخر حركة له.',
      `<button class="btn primary" data-act="newClient">${icon('plus', 18)} إضافة عميل</button>`)
      : empty('users', 'لا يوجد عملاء بعد', 'يظهر هنا العملاء الذين يضيفهم صاحب الدفتر.');
  }
  const since = acct.viewSince();   // من يضيف فقط يرى آخر 30 يوماً، فلا يُعرض له رصيد أو كمية ناقصة
  const paid = new Map(), qty = new Map(), last = new Map();
  for (const e of data.entries) {
    if (since && e.date < since) continue;
    if (!rep.isCredit(e)) paid.set(e.clientId, (paid.get(e.clientId) || 0) + e.amount);
    qty.set(e.clientId, (qty.get(e.clientId) || 0) + e.qty);
    const l = last.get(e.clientId);
    if (!l || e.date > l.date || (e.date === l.date && e.createdAt > l.createdAt)) last.set(e.clientId, e);
  }
  const list = sortedClients();
  return `<div class="client-cards">${list.map((c, i) => {
    const l = last.get(c.id), n = paid.get(c.id) || 0;
    return `<a class="client-card${since ? '' : ' cols'}" href="#/c/${encodeURIComponent(c.id)}">
        <span class="client-no mono">${num(i + 1)}</span>
        <span class="title">${esc(c.name)}</span>
        ${since ? '' : `<span class="client-qty"><small>الكمية</small> <b class="mono">${num(Math.round((qty.get(c.id) || 0) * 100) / 100)}</b></span>
        <b class="client-bal mono ${paidTone(n)}">${paidText(n)}</b>`}
        <span class="muted xs client-last">${l ? `آخر حركة: ${TYPE[db.kindOf(l)]} ${valueText(l)} · ${fmtDate(l.date, { day: 'numeric', month: 'short' })}` : 'لا توجد حركات'}</span>
      </a>`;
  }).join('')}</div>`;
}

/** أجزاء عرض حساب العميل (للمالك في صفحة العميل، وللعميل في «حسابي»). open = false: الحركات للعرض فقط بلا ضغط. */
function accountParts(es, from, { open = true, sym = curSym() } = {}) {
  // القيود والسندات معاً: عمودان متجاوران، ولكل منهما تسلسله
  const byKind = { qty: es.filter((e) => db.kindOf(e) === 'qty'), receipt: es.filter((e) => db.kindOf(e) !== 'qty') };
  const debits = byKind.receipt.filter((e) => !rep.isCredit(e)), paid = rep.summarize(debits, '0000', null).amount;
  const stat = (title, a, b) => {
    const q = rep.summarize(byKind.qty, a, b), r = rep.summarize(debits, a, b);
    return `<div class="stat"><span class="muted sm">${title}</span>
      <div class="stat-part"><b class="mono">${num(q.qty)}</b><span class="muted xs">الكمية · ${num(q.count)} قيد</span></div>
      <div class="stat-part"><b class="mono">${num(r.amount / 100)}</b><span class="muted xs">${esc(sym)} · ${num(r.count)} سند</span></div></div>`;
  };
  const column = (kind) => {
    const isQty = kind === 'qty';
    const val = (e) => (isQty ? Number(e.qty) || 0 : (e.amount || 0) / 100);
    const items = byKind[kind].filter((e) => e.date >= from)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
    const sum = (l) => Math.round(l.reduce((s, e) => s + val(e), 0) * 100) / 100;
    const total = sum(items.filter((e) => !rep.isCredit(e)));
    return `<section class="split-col">
      <div class="split-head"><span>${icon(isQty ? 'box' : 'cash', 16)} ${isQty ? 'القيود' : `السندات <small>${esc(sym)}</small>`}</span><b class="mono">${num(total)}</b></div>
      ${items.length ? `<div class="group">${items.map((e) => `
        <${open ? `button class="row" data-act="viewEntry" data-id="${e.id}"` : 'div class="row static"'}>
          <span class="split-line"><span>${isQty ? 'قيد' : rep.isCredit(e) ? 'له' : 'سند'}${noTag(e)}</span><b class="mono ${rep.isCredit(e) ? 'muted' : ''}">${num(val(e))}</b></span>
          <span class="muted xs">${fmtDate(e.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
          ${e.note ? `<span class="muted xs split-note">${esc(e.note)}</span>` : ''}
        </${open ? 'button' : 'div'}>`).join('')}</div>` : `<p class="split-empty">لا توجد ${isQty ? 'قيود' : 'سندات'} في هذه الفترة</p>`}
    </section>`;
  };
  return { stat, column, paid };
}

// ---------------------------------------------------------------- «حسابي»: ما يراه العميل من حسابه لدى صاحب الدفتر (قراءة فقط)
const statementParts = (s) => {
  const w = rep.currentRange('week'), m = rep.currentRange('month'), sym = (CURRENCIES[s.currency] || CURRENCIES.SAR)[1];
  return { w, m, sym, ...accountParts(s.entries, { week: w.from, month: m.from, all: '0000' }[ui.filter], { open: false, sym }) };
};
/** الجزء الثابت: المجاميع والفترة. */
function statementTop(s) {
  const { w, m, sym, stat, paid } = statementParts(s);
  return `<div class="stats3">${stat('الأسبوع', w.from, w.to)}${stat('الشهر', m.from, m.to)}${stat('الإجمالي', '0000', null)}</div>
    <div class="group"><div class="row static"><span class="grow">إجمالي ما استلمته</span><b class="mono ${paidTone(paid)}">${num(paid / 100)} ${esc(sym)}</b></div></div>
    ${seg('filter', [['week', 'هذا الأسبوع'], ['month', 'هذا الشهر'], ['all', 'الكل']])}`;
}
function statementBody(s) {
  const { column } = statementParts(s);
  return `<p class="foot" style="margin-top:0">${esc(s.clientName)} · لدى ${esc(s.ownerName || s.ownerEmail)} <span dir="ltr">${esc(s.ownerEmail)}</span><br>آخر تحديث: ${fmtDateTime(s.updatedAt)}</p>
    ${s.cut ? '<p class="foot">الحركات الأقدم غير معروضة هنا، والإجمالي لا يشملها.</p>' : ''}
    <div class="split">${column('qty')}${column('receipt')}</div>
    <p class="foot">${icon('lock', 14)} هذا الكشف للعرض فقط. لأي ملاحظة عليه تواصل مع ${esc(s.ownerName || s.ownerEmail)}.</p>`;
}
function vMine(id) {
  const s = cloud.statements().find((x) => x.id === id);
  if (!s) return navBar({ back: ['#/', 'الرئيسية'], title: 'حسابي' }) + empty('lock', 'الكشف غير متاح', 'ربما أوقف صاحب الدفتر عرضه لك.');
  return navBar({ back: ['#/', 'الرئيسية'], title: `حسابي لدى ${s.ownerName || s.ownerEmail}`, below: pinMore(statementTop(s)) }) + `<div class="page">${statementBody(s)}</div>`;
}
/** عميل فقط: له كشف عند غيره وليس له دفتر خاص. */
const onlyClient = () => !shared() && !data.clients.length && cloud.statements().length > 0;
/** قائمة حساباتي في الرئيسية؛ وإن كان حساباً واحداً لعميل بلا دفتر يُعرض الكشف مباشرة. */
function homeMine() {
  const list = shared() ? [] : cloud.statements();
  if (!list.length) return '';
  if (onlyClient() && list.length === 1) return statementBody(list[0]);
  return `<div class="sec-head"><span>حساباتي لدى الآخرين</span></div><div class="group">${list.map((s) => `
    <a class="row" href="#/my/${encodeURIComponent(s.id)}">${icon('book', 18)}<span class="grow"><span class="title">${esc(s.ownerName || s.ownerEmail)}</span>
      <span class="muted xs">${esc(s.clientName)} · ${num(s.entries.length)} حركة</span></span>${icon('forward', 16, 'chev')}</a>`).join('')}</div>`;
}

// ---------------------------------------------------------------- صفحة العميل
function vClient(id) {
  const c = data.byId.get(id);
  if (!c) return navBar({ back: ['#/clients', 'العملاء'], title: 'غير موجود' }) + empty('users', 'العميل غير موجود', 'ربما حُذف.');
  const since = acct.viewSince();   // من يضيف فقط: آخر 30 يوماً
  // القيود والسندات معاً: عمودان متجاوران، ولكل منهما تسلسله
  const es = data.entries.filter((e) => e.clientId === id && (!since || e.date >= since));
  const w = rep.currentRange('week'), m = rep.currentRange('month');
  const from = since || { week: w.from, month: m.from, all: '0000' }[ui.filter];
  const { stat, column, paid } = accountParts(es, from);

  return navBar({
    back: ['#/clients', 'العملاء'], title: c.name,
    actions: can.manage ? `<button class="nav-btn" data-act="clientMenu" data-id="${c.id}" aria-label="المزيد">${icon('more', 24)}</button>`
      : can.editClient ? `<button class="nav-btn" data-act="editClient" data-id="${c.id}" aria-label="تعديل بيانات العميل">${icon('edit', 22)}</button>` : '',
    below: pinMore(`
    ${since ? `<div class="stats3">${stat(`آخر ${num(acct.RECENT_DAYS)} يوماً`, '0000', null)}</div>` : ''}
    ${can.viewEntries ? `<div class="stats3">${stat('الأسبوع', w.from, w.to)}${stat('الشهر', m.from, m.to)}${stat('الإجمالي', '0000', null)}</div>
    <div class="group"><div class="row static"><span class="grow">الرصيد الحالي</span><b class="mono ${paidTone(paid)}">${paidText(paid)}</b></div></div>` : ''}
    ${since ? '' : seg('filter', [['week', 'هذا الأسبوع'], ['month', 'هذا الشهر'], ['all', 'الكل']])}`),
  }) + `
  <div class="page with-bottom ${hasEntryBar() ? 'with-links' : 'links-only'}">
    ${can.manage ? requestBanner(c) : ''}
    ${since ? `<div class="note">${icon('lock', 20)}<div class="sm">تظهر لك بيانات آخر ${num(acct.RECENT_DAYS)} يوماً فقط حسب صلاحيتك.</div></div>` : ''}
    ${can.manage ? `<div class="group"><button class="row" data-act="clientEmail" data-id="${c.id}">${icon('mail', 18)}
      <span class="grow">بريد العميل<span class="muted xs">${c.email ? `يرى كشف حسابه عند دخوله بـ <bdi dir="ltr">${esc(c.email)}</bdi>` : 'أضف بريده ليرى كشف حسابه عند دخوله'}</span>
      ${c.email && cloud.portalError() ? `<span class="xs tone-danger">لم يصل آخر تحديث إلى العميل: ${esc(cloud.portalError())}</span>` : ''}</span>${icon('forward', 16, 'chev')}</button></div>` : ''}
    ${can.reports ? `<a class="btn wide report-btn" href="#/reports/${encodeURIComponent(c.id)}" style="background:var(--card);color:var(--accent);font-weight:500">${icon('chart', 20)} تقرير العميل</a>` : ''}
    <div class="split">${column('qty')}${column('receipt')}</div>
  </div>
  ${entryBar(c.id, true)}`;
}

/** الكشف الكامل لعميل: كل قيود الكمية أو كل سندات الصرف، من الأقدم، مع المجموع التراكمي ومجموع كل شهر. */
function vStatement(id, kind) {
  const c = data.byId.get(id);
  if (!c) return navBar({ back: ['#/clients', 'العملاء'], title: 'غير موجود' }) + empty('users', 'العميل غير موجود', 'ربما حُذف.');
  const isQty = kind === 'qty', since = acct.viewSince();
  const val = (e) => (isQty ? Number(e.qty) || 0 : e.amount || 0);
  const mine = (e) => (isQty ? db.kindOf(e) === 'qty' : db.kindOf(e) !== 'qty');
  const es = data.entries.filter((e) => e.clientId === id && mine(e) && (!since || e.date >= since))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.sn || 0) - (b.sn || 0) || a.createdAt - b.createdAt);
  const counted = (e) => (rep.isCredit(e) ? 0 : val(e));   // المبالغ القديمة من نوع «له» خارج المجموع
  const fmt = (v) => (isQty ? num(Math.round(v * 100) / 100) : money(v));
  const total = es.reduce((s, e) => s + counted(e), 0);
  const months = new Map();
  let run = 0;
  for (const e of es) {
    const k = e.date.slice(0, 7);
    if (!months.has(k)) months.set(k, { items: [], sum: 0 });
    const m = months.get(k);
    run += counted(e); m.items.push({ e, run }); m.sum += counted(e);
  }
  const monthName = (k) => fmtDate(`${k}-01`, { month: 'long', year: 'numeric' });
  const pick = can.manage && es.length ? ui.pick : null;
  if (pick) for (const x of pick) if (!es.some((e) => e.id === x)) pick.delete(x);   // حُذف من جهاز آخر أثناء التحديد
  const sections = [...months].reverse().map(([k, m]) => `
    <div class="sec-head"><span>${monthName(k)}</span><b class="mono">${fmt(m.sum)}</b></div>
    <div class="group">${[...m.items].reverse().map(({ e, run: r }) => `
      <button class="row" data-id="${e.id}" ${pick ? `data-act="pickEntry" role="checkbox" aria-checked="${pick.has(e.id)}"` : 'data-act="viewEntry"'}>
        <span class="grow"><span class="title">${fmtDate(e.date, { weekday: 'short', day: 'numeric', month: 'short' })}${noTag(e)}</span>
          <span class="muted xs">المجموع حتى هنا ${fmt(r)}${e.note ? ` · ${esc(e.note)}` : ''}</span></span>
        <b class="mono ${rep.isCredit(e) ? 'muted' : ''}">${rep.isCredit(e) ? 'له ' : ''}${fmt(val(e))}</b>
        ${pick ? `<span class="pick-dot">${icon('check', 14)}</span>` : ''}
      </button>`).join('')}</div>`).join('');
  const what = isQty ? 'قيود الكمية' : 'سندات الصرف';
  return navBar({ back: [`#/c/${encodeURIComponent(id)}`, c.name], title: what, below: pinMore(`
    <div class="kpis">
      <div class="stat"><span class="muted sm">${isQty ? 'إجمالي الكمية' : 'إجمالي المسلّم له'}</span><b class="mono big">${fmt(total)}</b></div>
      <div class="stat"><span class="muted sm">العدد</span><b class="mono big">${num(es.length)} ${isQty ? 'قيد' : 'سند'}</b></div>
    </div>`) }) + `
  <div class="page ${hasEntryBar() ? 'with-bottom' : ''}">
    <div class="pick-bar"><span class="foot">${esc(c.name)}${since ? ` · آخر ${num(acct.RECENT_DAYS)} يوماً حسب صلاحيتك` : ''}</span>
      ${pick ? `<button class="chip" data-act="pickAll"></button><button class="chip" data-act="pickCount">تحديد عدد</button>`
    : can.manage && es.length ? `<button class="chip" data-act="pickOn">${icon('circle-check', 16)} تحديد</button>` : ''}</div>
    ${sections || empty(isQty ? 'box' : 'cash', `لا توجد ${what} لهذا العميل`, '')}
  </div>
  ${pick ? `<div class="bottom-bar"><div class="bar-btns"><button class="btn danger" data-act="pickDelete"></button><button class="btn" data-act="pickOff">إلغاء</button></div></div>` : entryBar(c.id)}`;
}

/** صفوف الكشف المعروض، من الأحدث إلى الأقدم. */
const pickRows = () => [...view.querySelectorAll('[data-act="pickEntry"]')];
/** يحدّث علامات التحديد والأزرار في مكانها دون إعادة رسم الصفحة. */
function updatePick() {
  if (!ui.pick) return;
  const rows = pickRows(), n = ui.pick.size, all = $('[data-act="pickAll"]'), del = $('[data-act="pickDelete"]');
  if (!all) return;
  rows.forEach((r) => r.setAttribute('aria-checked', ui.pick.has(r.dataset.id)));
  all.textContent = n === rows.length ? 'إلغاء تحديد الكل' : 'تحديد الكل';
  del.disabled = !n;
  del.innerHTML = `${icon('trash', 20)} حذف (${num(n)})`;
}
/** تحديد عدد معيّن من الأحدث أو من الأقدم. */
function pickCountForm() {
  const ids = pickRows().map((r) => r.dataset.id);
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav center-title"><b>تحديد عدد معيّن</b></div>
    <div class="group">
      <label class="field"><span>العدد (من ${num(ids.length)})</span><input name="n" inputmode="numeric" autocomplete="off"></label>
      <label class="row radio"><span class="grow">من الأحدث</span><input type="radio" name="end" value="new" checked></label>
      <label class="row radio"><span class="grow">من الأقدم</span><input type="radio" name="end" value="old"></label>
    </div>
    <p class="err" role="alert" hidden></p>
    <div class="form-actions"><button type="submit" class="btn primary">تحديد</button><button type="button" class="btn" data-close>إلغاء</button></div>
  </form>`, (w, close) => {
    const f = $('form', w), err = $('.err', w);
    $('[data-close]', w).onclick = close;
    f.oninput = () => { err.hidden = true; };
    f.onsubmit = (e) => {
      e.preventDefault();
      const n = parseNumber(f.n.value);
      if (!Number.isInteger(n) || n < 1 || n > ids.length) { err.textContent = `اكتب عدداً من ${num(1)} إلى ${num(ids.length)}.`; err.hidden = false; return; }
      ui.pick = new Set(f.end.value === 'new' ? ids.slice(0, n) : ids.slice(-n));
      close(); updatePick();
    };
    f.n.focus();
  });
}
async function deletePicked() {
  const list = data.entries.filter((e) => ui.pick?.has(e.id));
  if (!list.length) return;
  const qty = db.kindOf(list[0]) === 'qty', what = qty ? 'القيود' : 'السندات', all = list.length === pickRows().length;
  const sum = list.reduce((s, e) => s + (qty ? Number(e.qty) || 0 : e.amount || 0), 0);
  const ok = await confirmBox(`حذف ${what} المحددة (${num(list.length)}) نهائياً؟`,
    `⚠️ ${all ? `ستُحذف كل ${what} المعروضة لهذا العميل، و` : ''}لا يمكن استعادتها بعد الحذف.\n${data.byId.get(list[0].clientId)?.name || ''} · ${qty ? `مجموع الكمية ${num(Math.round(sum * 100) / 100)}` : `مجموع المبالغ ${money(sum)}`}\nسيظهر في التقارير أنها حُذفت مع تفاصيلها.`, `حذف ${num(list.length)} نهائياً`, true);
  if (!ok) return;
  try { await db.deleteEntries(list); } catch (e) { toast(e.message, 'bad'); return; }
  ui.pick = null;
  await render();
  toast(`حُذفت ${what} المحددة (${num(list.length)}) نهائياً`);
}

const seg = (key, opts) => `<div class="seg" role="tablist">${opts.map(([v, l]) =>
  `<button role="tab" aria-selected="${ui[key] === v}" class="${ui[key] === v ? 'on' : ''}" data-act="seg" data-key="${key}" data-val="${v}">${l}</button>`).join('')}</div>`;

// ---------------------------------------------------------------- التقارير
/** بيانات التقرير: أسبوعي/شهري (آخر 12 فترة) أو فترة محددة من تاريخ إلى تاريخ. */
function reportData(es) {
  if (ui.period === 'day') {   // اليوم المختار + الأيام الـ 13 التي قبله للرسم البياني
    const [y, m, d] = ui.day.split('-').map(Number);
    const { list } = rep.customSeries(es, ymdOf(new Date(y, m - 1, d - 13)), ui.day);
    return { list, cur: list[list.length - 1], prev: list[list.length - 2], unit: 'day', custom: false, daily: true };
  }
  if (ui.period === 'custom') {
    const c = rep.customSeries(es, ui.from, ui.to);
    return { list: c.list, cur: c.total, prev: c.prev, unit: c.unit, days: c.days, custom: true };
  }
  const list = rep.series(es, ui.period, 12);
  return { list, cur: list[list.length - 1], prev: list[list.length - 2], unit: ui.period, custom: false };
}

/** القيود المحذوفة التي يقع تاريخها أو وقت حذفها داخل الفترة [from, to). */
function deletedIn(scope, from, to) {
  return (data.deleted || [])
    .filter((d) => !scope || d.clientId === scope)
    .filter((d) => { const at = ymdOf(new Date(d.deletedAt)); return (d.date >= from && d.date < to) || (at >= from && at < to); })
    .sort((a, b) => b.deletedAt - a.deletedAt);
}
/** الرقم التسلسلي للقيد أو السند. */
const noTag = (e) => (e.sn ? ` <span class="entry-no">#${num(e.sn)}</span>` : '') + (e.edits?.length ? ' <span class="entry-no">معدّل</span>' : '');
const deletedName = (d) => data.byId.get(d.clientId)?.name || d.clientName || '—';

function deletedSection(dels, scope) {
  if (!dels.length) return '';
  return `<div class="sec-head"><span>${icon('trash', 14)} قيود محذوفة (${num(dels.length)})</span></div>
    <div class="group">${dels.map((d) => `<div class="row deleted">
      <span class="grow"><span class="title">${d.sn ? `${{ qty: 'قيد', receipt: 'سند', credit: 'له' }[db.kindOf(d)]} #${num(d.sn)} · ` : ''}${scope ? '' : `${esc(deletedName(d))} · `}${fmtDate(d.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
        <span class="muted xs">حُذف ${fmtDateTime(d.deletedAt)}${d.reason === 'client' ? ' (مع حذف العميل)' : ''}${d.note ? ` · ${esc(d.note)}` : ''}</span></span>
      <b class="mono">${TYPE[db.kindOf(d)]} ${valueText(d)}</b></div>`).join('')}</div>
    <p class="foot">القيود المحذوفة لا تدخل في الإجماليات أعلاه، وتظهر هنا للمراجعة فقط.</p>`;
}

/** مصدر التقرير: بيانات الدفتر، أو البيانات التجريبية أثناء المعاينة (في الذاكرة فقط، لا تُحفظ ولا تُرفع). */
const src = () => ui.demo || data;
/** نطاق التقرير: عميل محدد أو كل العملاء. */
function reportScope(fixedId) {
  const { byId, entries } = src();
  const fixed = fixedId ? byId.get(fixedId) : null;
  const scope = fixed?.id || (byId.has(ui.reportClient) ? ui.reportClient : '');
  const es = scope ? entries.filter((e) => e.clientId === scope) : entries;
  return { fixed, scope, es, name: scope ? byId.get(scope).name : 'كل العملاء' };
}
/** عمليات الفترة [from, to) من الأحدث إلى الأقدم. */
const opsIn = (es, cur) => es.filter((e) => e.date >= cur.from && e.date < cur.to)
  .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
const reportKind = (r) => (r.daily ? 'تقرير يومي' : r.custom ? 'تقرير فترة محددة' : ui.period === 'week' ? 'تقرير أسبوعي' : 'تقرير شهري');
function reportPeriodTitle(r) {
  const short = { day: 'numeric', month: 'short', year: 'numeric' };
  if (r.daily) return rep.label(r.cur, 'day');
  if (r.custom) return `${fmtDate(ui.from, short)} – ${fmtDate(ui.to, short)} (${num(r.days)} ${r.days === 1 ? 'يوم' : 'يوماً'})`;
  return `الفترة الحالية: ${rep.label(r.cur, ui.period)}`;
}
const trendTitle = (r) => (r.daily ? `الاتجاه — آخر ${num(14)} يوماً`
  : r.custom ? `الاتجاه — حسب ${r.unit === 'day' ? 'اليوم' : 'الشهر'}` : `الاتجاه — آخر ${num(12)} ${ui.period === 'week' ? 'أسبوعاً' : 'شهراً'}`);

const MAX_ROWS = 200;   // ما يُعرض في جدول الشاشة؛ التصدير يشمل كل العمليات
/** جدول العمليات: التاريخ، العميل والبيان، النوع، القيمة. */
function opsTable(ops, scope) {
  if (!ops.length) return '<div class="group"><div class="row static muted">لا توجد عمليات في هذه الفترة.</div></div>';
  const { byId } = src();
  return `<div class="group table-wrap"><table class="ops">
    <thead><tr><th scope="col">التاريخ</th><th scope="col">${scope ? 'البيان' : 'العميل والبيان'}</th><th scope="col">النوع</th><th scope="col" class="n">القيمة</th></tr></thead>
    <tbody>${ops.slice(0, MAX_ROWS).map((e) => {
    const k = db.kindOf(e), who = scope ? '' : byId.get(e.clientId)?.name || '—';
    return `<tr ${ui.demo ? '' : `data-act="viewEntry" data-id="${e.id}"`}>
        <td class="d">${fmtDate(e.date, { day: 'numeric', month: 'short' })}</td>
        <td class="w">${who ? `<span>${esc(who)}</span>` : ''}${e.note ? `<span class="${who ? 'muted xs' : ''}">${esc(e.note)}</span>` : who ? '' : '<span class="muted">—</span>'}</td>
        <td><span class="kind ${k}">${TYPE[k]}</span></td>
        <td class="n mono">${k === 'qty' ? num(e.qty) : num(e.amount / 100)}</td></tr>`;
  }).join('')}</tbody></table></div>
    <p class="foot">${ops.length > MAX_ROWS ? `يظهر أحدث ${num(MAX_ROWS)} من ${num(ops.length)} عملية، والتصدير يشملها كلها. ` : ''}المبالغ بعملة ${esc(curName())}.</p>`;
}

/** الرسم: أعمدة المسلّم للعملاء أو أعمدة الكمية، كل منهما وحده. */
function reportChart(r) {
  const { list, unit, custom, daily } = r;
  const qty = ui.metric === 'qty', last = list.length - 1;
  const max = Math.max(...list.map((s) => (qty ? s.qty : s.amount)), 1);
  const step = custom || daily ? Math.max(1, Math.ceil(list.length / 6)) : (ui.period === 'week' ? 3 : 2);
  const h = (v) => (v ? Math.max(2, (v / max) * 100) : 0);
  const read = (s) => `${rep.label(s, unit)}: ${qty ? `الكمية ${num(s.qty)}` : `مسلّم له ${money(s.amount)}`}`;
  const cols = list.map((s, i) => `<button type="button" class="bar-col ${!custom && i === last ? 'cur' : ''}" data-act="pickBar" data-read="${esc(read(s))}" title="${esc(read(s))}" aria-label="${esc(read(s))}">
      <span class="half up full"><i class="bar ${qty ? '' : 'paid'}" style="height:${h(qty ? s.qty : s.amount)}%"></i></span>
      <span class="lbl xs muted">${(last - i) % step === 0 ? esc(rep.label(s, unit, true)) : ''}</span></button>`).join('');
  return `<div class="group pad">${seg('metric', [['amount', 'المسلّم'], ['qty', 'الكمية']])}
    <div class="chart ${list.length > 16 ? 'dense' : ''}">${cols}</div>
    <p class="chart-read" id="chartRead" aria-live="polite">${esc(read(custom ? r.cur : list[last]))}</p></div>`;
}

function vReports(fixedId) {
  const { fixed, scope, es } = reportScope(fixedId);
  const { clients, byId, entries } = src();
  const demo = !!ui.demo;
  const head = (below = '') => navBar({ below,
    back: fixed ? [`#/c/${encodeURIComponent(fixed.id)}`, fixed.name] : null,
    title: fixed ? `تقرير ${fixed.name}` : 'التقارير',
  });
  if (!entries.length) {   // لا قيود في الدفتر بعد
    return head() + `<div class="page">${empty('chart', 'لا توجد قيود مسجلة بعد',
      'عند تسجيل أول قيد تظهر هنا الإجماليات والرسم البياني وجدول العمليات. يمكنك الآن مشاهدة شكل التقرير ببيانات تجريبية لا تُحفظ في دفترك.',
      `<button class="btn primary" data-act="demoOn">${icon('eye', 20)} معاينة ببيانات تجريبية</button>
       ${can.addEntry ? '<a class="btn-link" href="#/clients">تسجيل أول قيد</a>' : ''}`)}</div>`;
  }
  const r = reportData(es);
  const { list, cur, prev, unit, custom, daily } = r;
  const ranking = scope ? [] : rep.ranking(es, byId, cur.from, cur.to);
  const ops = opsIn(es, cur);
  const details = [...list].reverse().filter((s) => s.count);   // الفترات الخالية من القيود لا تُعرض
  const ch = (k) => rep.change(cur[k], prev[k]);
  const id = fixedId || '';

  return head(pinMore(`
    ${seg('period', [['day', 'يومي'], ['week', 'أسبوعي'], ['month', 'شهري'], ['custom', 'فترة محددة']])}
    ${fixed && !daily ? '' : `<div class="group">
      ${fixed ? '' : `<label class="field"><span>العميل</span>
      <select data-act="reportClient"><option value="">كل العملاء</option>${clients.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'))
        .map((c) => `<option value="${esc(c.id)}" ${c.id === scope ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`}
      ${daily ? `<label class="field"><span>اليوم</span><input type="date" data-act="setDay" value="${ui.day}" max="${today()}"></label>` : ''}
    </div>`}
    <div class="sec-head"><span>${esc(reportPeriodTitle(r))}</span></div>`)) + `
  <div class="page">
    ${demo ? `<div class="note demo-note">${icon('eye', 20)}<div class="grow"><b>بيانات تجريبية</b><span class="sm">للمعاينة فقط، ولا تُحفظ في دفترك.</span></div>
      <button class="btn sm primary" data-act="demoOff">العودة للبيانات الحقيقية</button></div>` : ''}
    ${custom ? `<div class="group">
      <label class="field"><span>من تاريخ</span><input type="date" data-act="setRange" data-key="from" value="${ui.from}" max="${ui.to}"></label>
      <label class="field"><span>إلى تاريخ</span><input type="date" data-act="setRange" data-key="to" value="${ui.to}" min="${ui.from}"></label>
    </div>` : ''}
    ${custom ? `<div class="chips">${[['week', `آخر ${num(7)} أيام`], ['month', 'هذا الشهر'], ['lastMonth', 'الشهر الماضي'], ['year', 'هذه السنة']]
      .map(([v, l]) => `<button class="chip" data-act="rangePreset" data-val="${v}">${l}</button>`).join('')}</div>` : ''}
    <div class="kpis">
      ${kpi('إجمالي المسلّم للعملاء', money(cur.amount), ch('amount'), custom, daily, 'tone-success', 'net')}
      ${kpi('إجمالي الكمية', num(cur.qty), ch('qty'), custom, daily)}
      ${kpi('عدد العمليات', num(cur.count))}
    </div>
    <div class="export-bar">
      <button class="btn" data-act="exportPdf" data-id="${id}">${icon('file', 18)} PDF</button>
      <button class="btn" data-act="exportXlsx" data-id="${id}">${icon('table', 18)} Excel</button>
      <button class="btn" data-act="shareImage" data-id="${id}">${icon('share', 18)} صورة</button>
    </div>
    <div class="sec-head"><span>${trendTitle(r)}</span></div>
    ${reportChart(r)}
    <div class="sec-head"><span>تفاصيل العمليات (${num(ops.length)})</span></div>
    ${opsTable(ops, scope)}
    ${ranking.length ? `<div class="sec-head"><span>ملخص العملاء في الفترة</span></div>
      <div class="group">${ranking.slice(0, 10).map((x, i) => `<div class="row static"><span class="rank">${num(i + 1)}</span>
        <span class="grow"><span class="title">${esc(x.name)}</span><span class="muted xs">كمية ${num(x.qty)} · ${num(x.count)} قيد</span></span>
        <b class="mono ${paidTone(x.amount)}">${paidText(x.amount)}</b></div>`).join('')}</div>` : ''}
    ${!daily && details.length ? `<details class="group more"><summary class="row">الإجماليات حسب ${unit === 'day' ? 'اليوم' : unit === 'week' ? 'الأسبوع' : 'الشهر'}</summary>
      ${details.map((s) => `<div class="row static"><span class="grow"><span class="title">${esc(rep.label(s, unit))}</span>
      <span class="muted xs">${num(s.count)} قيد · كمية ${num(s.qty)}</span></span>
      <span class="sm mono ${paidTone(s.amount)}">${paidText(s.amount)}</span></div>`).join('')}</details>` : ''}
    ${demo ? '' : deletedSection(deletedIn(scope, cur.from, cur.to), scope)}
  </div>`;
}
const changeText = (custom, daily) => (daily ? 'عن اليوم السابق' : custom ? 'عن مدة مماثلة قبلها' : 'عن السابقة');
const kpi = (label, value, ch, custom = false, daily = false, tone = '', cls = '') => `<div class="stat ${cls}"><span class="muted sm">${label}</span><b class="mono big ${tone}">${value}</b>
  ${ch != null ? `<span class="xs muted">${pct(ch)} ${changeText(custom, daily)}</span>` : ''}</div>`;

/** بيانات التقرير المشتركة بين الصورة و PDF و Excel. */
function reportBundle(fixedId) {
  const { scope, es, name } = reportScope(fixedId);
  const r = reportData(es);
  const { cur, daily, custom } = r;
  const span = daily ? `day-${ui.day}` : custom ? `${ui.from}_${ui.to}` : `${ui.period}-${cur.from}`;
  return { scope, es, r, name: ui.demo ? `${name} — بيانات تجريبية` : name, ops: opsIn(es, cur),
    ranking: scope ? [] : rep.ranking(es, src().byId, cur.from, cur.to),
    dels: ui.demo ? [] : deletedIn(scope, cur.from, cur.to), file: `ANAS-${ui.demo ? 'demo-' : ''}${span}` };
}

/** نموذج صورة التقرير: نفس أرقام الشاشة بصيغة تصلح للرسم. full=false: الأرقام والرسم فقط (صفحة PDF الأولى). */
function reportImageModel(fixedId, full = true) {
  const { scope, r, name, ops, ranking, dels, file } = reportBundle(fixedId);
  const { list, cur, prev, unit, custom, daily } = r;
  const ch = (k) => { const c = rep.change(cur[k], prev[k]); return c == null ? null : { note: `${pct(c)} ${changeText(custom, daily)}` }; };
  const kpis = [
    { label: 'إجمالي المسلّم للعملاء', value: money(cur.amount), valueTone: 'ok', ...ch('amount') },
    { label: 'الكمية · عدد العمليات', value: `${num(cur.qty)} · ${num(cur.count)}` },
  ];
  const MAX = 31;
  const cap = (rows) => ({ rows: rows.slice(0, MAX), more: rows.length > MAX ? `و ${num(rows.length - MAX)} أخرى…` : '' });
  const sections = [];
  if (full) {
    if (ranking.length) sections.push({ title: 'ملخص العملاء', ...cap(ranking.map((x, i) => ({ title: `${num(i + 1)}. ${x.name}`, sub: `كمية ${num(x.qty)} · ${num(x.count)} قيد`, value: paidText(x.amount), tone: x.amount ? 'ok' : '' }))) });
    sections.push({ title: `تفاصيل العمليات (${num(ops.length)})`, ...cap(ops.map((e) => ({
      title: scope ? fmtDate(e.date) : src().byId.get(e.clientId)?.name || '—',
      sub: [scope ? '' : fmtDate(e.date, { day: 'numeric', month: 'short' }), e.note].filter(Boolean).join(' · '),
      value: `${TYPE[db.kindOf(e)]} ${valueText(e)}`, tone: db.kindOf(e) === 'receipt' ? 'ok' : '' }))) });
    if (dels.length) sections.push({
      title: `قيود محذوفة (${num(dels.length)})`, tone: 'bad',
      ...cap(dels.map((d) => ({ strike: true, value: `${TYPE[db.kindOf(d)]} ${valueText(d)}`,
        title: `${scope ? '' : `${deletedName(d)} · `}${fmtDate(d.date, { day: 'numeric', month: 'short', year: 'numeric' })}`,
        sub: `حُذف ${fmtDateTime(d.deletedAt)}${d.reason === 'client' ? ' (مع حذف العميل)' : ''}${d.note ? ` · ${d.note}` : ''}` }))),
      foot: 'القيود المحذوفة لا تدخل في الإجماليات.',
    });
  }
  const qty = ui.metric === 'qty';
  return {
    model: {
      title: reportKind(r), subtitle: name, period: reportPeriodTitle(r), kpis,
      chart: { title: `${trendTitle(r)} (${qty ? 'الكمية' : 'المسلّم للعملاء'})`,
        bars: list.map((s, i) => ({ value: qty ? s.qty : s.amount, label: rep.label(s, unit, true), cur: !custom && i === list.length - 1 })) },
      sections,
      footer: `ANAS · أُنشئ ${fmtDateTime(Date.now())}`,
    },
    file: `${file}.png`,
  };
}

/** PDF: صفحة للأرقام والرسم، ثم جداول كل العمليات وملخص العملاء والمحذوفات. */
async function exportPdf(fixedId) {
  const [{ renderReport, tablePages }, { pdf }] = await Promise.all([import('./report-image.js'), import('./export.js')]);
  const { scope, name, ops, ranking, dels, file, r } = reportBundle(fixedId);
  const { model } = reportImageModel(fixedId, false);
  const who = (e) => src().byId.get(e.clientId)?.name || e.clientName || '—';
  const amount = (e, k) => (db.kindOf(e) === k ? num(e.amount / 100) : '');
  const old = [...ops, ...dels].some(rep.isCredit);   // عمود «له» للمبالغ القديمة من هذا النوع فقط إن وُجدت
  const cells = (e) => [fmtDate(e.date, { day: 'numeric', month: 'short', year: 'numeric' }), ...(scope ? [] : [who(e)]), e.note || '',
    amount(e, 'receipt'), ...(old ? [amount(e, 'credit')] : []), db.kindOf(e) === 'qty' ? num(e.qty) : ''];
  const cols = [['التاريخ', 170], ...(scope ? [] : [['العميل', 246]]), ['البيان', (scope ? 448 : 202) + (old ? 0 : 120)], ['مسلّم له', 120, 'ok'], ...(old ? [['له', 120]] : []), ['الكمية', 110]];
  const sub = `${name} · ${reportPeriodTitle(r)}`;
  const pages = [() => renderReport(model, 1.5),
    ...tablePages({ title: `تفاصيل العمليات (${num(ops.length)}) — المبالغ بعملة ${curName()}`, sub, cols, rows: ops.map(cells), footer: model.footer }),
    ...(ranking.length ? tablePages({ title: 'ملخص العملاء في الفترة', sub, footer: model.footer,
      cols: [['العميل', 328], ['العمليات', 110], ['الكمية', 130], ['مسلّم له', 200, 'ok']],
      rows: ranking.map((x) => [x.name, num(x.count), num(x.qty), num(x.amount / 100)]) }) : []),
    ...(dels.length ? tablePages({ title: `قيود محذوفة لا تدخل في الإجماليات (${num(dels.length)})`, sub, cols, rows: dels.map(cells), footer: model.footer }) : [])];
  await shareFile(pdf(`${file}.pdf`, pages));
}

/** Excel: ورقة الملخص، وورقة كل العمليات، وورقة المحذوفات إن وُجدت. */
async function exportXlsx(fixedId) {
  const { xlsx } = await import('./export.js');
  const { name, ops, ranking, dels, file, r } = reportBundle(fixedId);
  const { cur } = r, sar = (v) => v / 100;
  const old = [...ops, ...dels].some(rep.isCredit);   // كما في PDF
  const row = (e) => { const k = db.kindOf(e); return [e.date, src().byId.get(e.clientId)?.name || e.clientName || '—', TYPE[k], e.sn || '',
    k === 'receipt' ? sar(e.amount) : '', ...(old ? [k === 'credit' ? sar(e.amount) : ''] : []), k === 'qty' ? e.qty : '', e.note || '']; };
  const head = ['التاريخ', 'العميل', 'النوع', 'الرقم', 'مسلّم له', ...(old ? ['له'] : []), 'الكمية', 'البيان'], widths = [13, 26, 9, 9, 14, ...(old ? [14] : []), 12, 40];
  const sheets = [
    { name: 'الملخص', widths: [28, 16, 14, 12], head: [0, 7], rows: [
      [`${reportKind(r)} — ${name}`], [reportPeriodTitle(r)], ['العملة', curName()], ['إجمالي المسلّم للعملاء', sar(cur.amount)],
      ['إجمالي الكمية', cur.qty], ['عدد العمليات', cur.count], [],
      ...(ranking.length ? [['العميل', 'مسلّم له', 'الكمية', 'العمليات'], ...ranking.map((x) => [x.name, sar(x.amount), x.qty, x.count])] : [])] },
    { name: 'العمليات', widths, head: [0], rows: [head, ...ops.map(row)] },
    ...(dels.length ? [{ name: 'المحذوفات', widths: [...widths, 20], head: [0], rows: [[...head, 'وقت الحذف'], ...dels.map((d) => [...row(d), new Date(d.deletedAt).toLocaleString('en-GB')])] }] : []),
  ];
  await shareFile(xlsx(`${file}.xlsx`, sheets));
}

/** معاينة الصورة ثم مشاركتها (واتساب، الصور، البريد…) أو حفظها. */
async function shareReportImage(fixedId) {
  const { renderReport, canvasToFile } = await import('./report-image.js');
  const { model, file: name } = reportImageModel(fixedId);
  const { url, file } = canvasToFile(renderReport(model), name);
  const canShare = !!navigator.canShare?.({ files: [file] });
  sheet(`<div class="form">
    <div class="sheet-nav"><button type="button" class="nav-btn" data-close>إغلاق</button><b>صورة التقرير</b><span></span></div>
    <img class="report-preview" src="${url}" alt="صورة التقرير">
    <button type="button" class="btn primary wide" data-share>${icon('share', 20)} ${canShare ? 'مشاركة / إرسال' : 'تنزيل الصورة'}</button>
    <p class="foot center">${canShare ? 'اختر واتساب أو «حفظ الصورة» من قائمة المشاركة.' : 'أو اضغط مطولاً على الصورة لحفظها.'}</p>
  </div>`, (w, close) => {
    $('[data-close]', w).onclick = close;
    $('[data-share]', w).onclick = async () => {
      if (canShare) {
        try { await navigator.share({ files: [file], title: model.title }); return; }
        catch (e) { if (e.name === 'AbortError') return; }
      }
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
    };
  });
}

/** فترات جاهزة للاختيار السريع. */
function rangePreset(v) {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  const d = (yy, mm, dd) => new Date(yy, mm, dd);
  const r = {
    week: [d(y, m, now.getDate() - 6), now],
    month: [d(y, m, 1), now],
    lastMonth: [d(y, m - 1, 1), d(y, m, 0)],
    year: [d(y, 0, 1), now],
  }[v];
  if (r) [ui.from, ui.to] = r.map(ymdOf);
}
const ymdOf = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;

// ---------------------------------------------------------------- الإعدادات
function syncBoxHtml() {
  const [label, ic, tone] = sync.STATUS[sync.state.status] || sync.STATUS.idle;
  return `
    <div class="row"><span class="tone-${tone}">${icon(ic, 20)}</span><span class="grow">${esc(label)}${sync.state.message ? `<span class="muted xs">${esc(sync.state.message)}</span>` : ''}</span></div>
    <div class="row"><span class="grow">الاتصال</span><span class="muted">${navigator.onLine ? 'متصل' : 'غير متصل'}</span></div>
    <div class="row"><span class="grow">التلقائي</span><span class="muted">مرة واحدة يومياً</span></div>
    <div class="row"><span class="grow">آخر نسخة احتياطية</span><span class="muted">${relTime(sync.state.lastLocal)}</span></div>
    <div class="row"><span class="grow">آخر رفع إلى Drive</span><span class="muted">${relTime(sync.state.lastCloud)}</span></div>
    ${sync.state.dirty ? `<div class="row tone-accent">${icon('clock', 18)}<span class="grow">توجد تعديلات بعد آخر نسخة<span class="muted xs">تُنسخ تلقائياً غداً، أو اضغط «نسخ احتياطي الآن».</span></span></div>` : ''}
    <button class="row link" data-act="backupNow">${icon('refresh', 18)}<span class="grow">نسخ احتياطي الآن</span></button>`;
}

/** حجم بيانات الدفتر المفتوح (العملاء والقيود وسجل المحذوفات). */
function dataSize() {
  const b = new Blob([JSON.stringify([data.clients, data.entries, data.deleted])]).size;
  return b < 1024 * 1024 ? `${num(b / 1024, 1)} ك.ب` : `${num(b / 1024 / 1024, 1)} م.ب`;
}

function vSettings() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const now = today().split('-');
  return navBar({ title: 'الإعدادات' }) + `
  <div class="page">
    <div class="sec-head"><span>التفضيلات والإحصاءات</span></div>
    <div class="stats3">
      <div class="stat"><span class="muted sm">العملاء</span><b class="mono big">${num(data.clients.length)}</b></div>
      <div class="stat"><span class="muted sm">القيود</span><b class="mono big">${num(data.entries.length)}</b></div>
      <div class="stat"><span class="muted sm">حجم البيانات</span><b class="mono big">${dataSize()}</b></div>
    </div>
    <div class="group">
      <label class="field"><span>العملة</span><select data-act="setCurrency">${opts(Object.entries(CURRENCIES).map(([k, [n]]) => [k, `${n} (${k})`]), settings.currency)}</select></label>
      <label class="field"><span>التنبيهات</span><input type="checkbox" role="switch" class="switch" data-act="setNotify" ${settings.notify ? 'checked' : ''}></label>
      <label class="field"><span>تنسيق التاريخ</span><select data-act="setDateFormat">${opts([['long', 'يوم وشهر بالاسم'], ['dmy', `${now[2]}/${now[1]}/${now[0]}`], ['ymd', `${now[0]}/${now[1]}/${now[2]}`]], settings.dateFormat)}</select></label>
      <label class="field"><span>شكل الأرقام</span><select data-act="setDigits">${opts([['latn', '123'], ['arab', '١٢٣']], settings.digits)}</select></label>
      <label class="field"><span>بداية الأسبوع</span><select data-act="setWeek">${opts([[6, 'السبت'], [0, 'الأحد'], [1, 'الاثنين']], settings.weekStart)}</select></label>
    </div>
    <p class="foot">تغيير العملة يغيّر الاسم والرمز فقط، ولا يحوّل المبالغ. التنبيهات تخبرك بالقيود التي يضيفها مستخدم آخر ما دام التطبيق مفتوحاً، ولا تصل وهو مغلق.</p>
    ${ledgersSection()}
    ${can.manage && cloud.configured() ? `
    <div class="sec-head"><span>المستخدمون والصلاحيات</span></div>
    <div class="group"><a class="row link" href="#/users">${icon('users', 18)}<span class="grow">إضافة مستخدم وإدارة الصلاحيات<span class="muted xs">شارك دفترك مع أشخاص آخرين ببريدهم في Google</span></span>${icon('forward', 16, 'chev')}</a></div>` : ''}

    <div class="sec-head"><span>قفل التطبيق</span></div>
    <div class="group">${pin.enabled() ? `
      <div class="row static">${icon('lock', 18)}<span class="grow">رمز PIN مفعّل</span><span class="tone-success">✓</span></div>
      <button class="row link" data-act="pinChange">${icon('edit', 18)}<span class="grow">تغيير الرمز</span></button>
      <button class="row danger" data-act="pinDisable">${icon('trash', 18)}<span class="grow">إيقاف الرمز</span></button>` : `
      <button class="row link" data-act="pinCreate">${icon('lock', 18)}<span class="grow">إنشاء رمز PIN</span>${icon('forward', 16, 'chev')}</button>`}
    </div>
    <p class="foot">يُطلب الرمز (${num(pin.LENGTH)} أرقام) عند كل فتح للتطبيق، وبعد ساعة من عدم الاستخدام. إذا نسيته، تتحقق بحساب Google نفسه ثم تنشئ رمزاً جديداً.</p>

    ${can.manage ? `<div class="sec-head"><span>حالة النسخ الاحتياطي</span></div>
    <div class="group" id="syncBox">${syncBoxHtml()}</div>
    ${auth.linked ? '' : `<div class="group"><button class="row link" data-act="signIn">${icon('cloud-upload', 18)}<span class="grow">السماح بالنسخ الاحتياطي على Google Drive</span></button></div>`}
    <p class="foot">يُحفظ النسخ في مجلد مخفي خاص بالتطبيق داخل Google Drive، ولا يصل التطبيق إلى أي ملفات أخرى لديك.</p>

    <div class="sec-head"><span>الاستعادة والملفات</span></div>
    <div class="group">
      <a class="row link" href="#/restore">${icon('history', 18)}<span class="grow">استعادة من نسخة احتياطية</span>${icon('forward', 16, 'chev')}</a>
      <button class="row link" data-act="exportJson">${icon('download', 18)}<span class="grow">تصدير نسخة كملف</span></button>
      <label class="row link">${icon('upload', 18)}<span class="grow">استيراد نسخة من ملف</span><input type="file" accept="application/json,.json" data-act="importFile" hidden></label>
      <button class="row link" data-act="sendBackup">${icon('share', 18)}<span class="grow">إرسال نسخة إلى حساب Google آخر</span>${icon('forward', 16, 'chev')}</button>
    </div>` : ''}
    ${cloud.configured() ? `<div class="sec-head"><span>المزامنة</span></div><div class="group" id="cloudBox">${cloudBoxHtml()}</div>` : ''}
    ${standalone ? '' : `<div class="note">${icon('share', 20)}<div><b>ثبّت التطبيق على الشاشة الرئيسية</b><br>
      <span class="sm">في Safari اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية». هكذا يعمل التطبيق كاملاً دون إنترنت، وتبقى بياناته محفوظة بشكل دائم.</span></div></div>`}
    <p class="foot center version">ANAS · الإصدار 1.1</p>

    <div class="sec-head"><span>الحساب</span></div>
    <div class="group">
      <div class="row static">${icon('google', 20)}<span class="grow">${esc(acct.current()?.name || 'حساب Google')}<span class="muted xs" dir="ltr">${esc(acct.current()?.email)}</span></span></div>
      <button class="row danger" data-act="logout">${icon('logout', 18)}<span class="grow">تسجيل الخروج<span class="muted xs">تبقى بياناتك على هذا الجهاز، وتظهر عند دخولك مرة أخرى</span></span></button>
      <button class="row danger" data-act="deleteAccount">${icon('trash', 18)}<span class="grow">حذف الحساب من هذا الجهاز<span class="muted xs">تبقى نسخك في Drive والسحابة للاستعادة لاحقاً</span></span></button>
    </div>
  </div>`;
}

/** تفعيل التنبيهات أو إيقافها. إشعار النظام يحتاج إذن الجهاز، وبدونه يظهر التنبيه داخل التطبيق فقط. */
async function setNotify(on) {
  settings.notify = on;
  if (!on) { toast('أُوقفت التنبيهات'); return; }
  const ok = 'Notification' in window && (Notification.permission === 'granted' || await Notification.requestPermission().catch(() => '') === 'granted');
  toast(ok ? 'فُعّلت التنبيهات' : 'فُعّلت داخل التطبيق فقط: الجهاز لم يسمح بالإشعارات', ok ? 'ok' : '');
}
/** قيود أضافها مستخدم آخر ووصلت بالمزامنة. */
async function notifyIncoming(list) {
  if (!settings.notify) return;
  const names = await db.allClients().then((l) => new Map(l.map((c) => [c.id, c.name])));
  const e = list[0];
  const msg = list.length === 1 ? `قيد جديد: ${names.get(e.clientId) || '—'} · ${TYPE[db.kindOf(e)]} ${valueText(e)}` : `وصلت ${num(list.length)} قيود جديدة من المستخدمين`;
  if (document.visibilityState === 'visible') { toast(msg, 'ok'); return; }
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker?.getRegistration();
  // مع قفل PIN لا تظهر أسماء العملاء ومبالغهم خارج التطبيق
  reg?.showNotification('ANAS', { body: pin.enabled() ? 'وصلت قيود جديدة' : msg, icon: 'icons/icon-192.png', lang: 'ar', dir: 'rtl', tag: 'incoming' }).catch(() => {});
}

// ---------------------------------------------------------------- الدفاتر المشتركة والمستخدمون
const roleName = (r) => acct.ROLES[r] || r;
/** وصف صلاحيات دفتر مشترك (من القائمة أو الدفتر المفتوح). */
const ledgerCaps = (x) => acct.capsText(acct.normPerms(x.perms, x.role));

/** شريط في الرئيسية يذكّرك أنك داخل دفتر غيرك. */
function ledgerBanner() {
  const l = shared();
  if (l) {
    return `<div class="ledger-banner">${icon('users', 20)}<span class="grow"><span>دفتر <b>${esc(l.ownerName || l.ownerEmail)}</b></span>
      <span class="muted xs">صلاحياتك: ${esc(ledgerCaps(l))}</span></span>
      <button class="btn sm" data-act="switchLedger" data-id="">دفتري</button></div>`;
  }
  return '';
}

function ledgersSection() {
  const list = cloud.sharedCached(), cur = shared();
  const row = (id, title, sub, on) => `<button class="row" data-act="switchLedger" data-id="${esc(id)}">${icon(id ? 'users' : 'user', 18)}
    <span class="grow">${title}<span class="muted xs">${sub}</span></span>${on ? '<span class="tone-success">✓</span>' : ''}</button>`;
  const items = [row('', 'دفتري', 'أنا المالك', !cur),
    ...list.map((x) => row(x.id, `دفتر ${esc(x.ownerName || x.ownerEmail)}`, `<span dir="ltr">${esc(x.ownerEmail)}</span>${cur?.id === x.id ? ` · ${esc(ledgerCaps(cur))}` : ''}`, cur?.id === x.id))];
  if (cur && !list.some((x) => x.id === cur.id)) items.push(row(cur.id, `دفتر ${esc(cur.ownerName || cur.ownerEmail)}`, esc(ledgerCaps(cur)), true));
  return `<div class="sec-head"><span>الدفاتر</span></div><div class="group">${items.join('')}</div>
    <p class="foot">${list.length || cur ? 'اضغط على دفتر لفتحه.' : 'الدفاتر التي يشاركها معك آخرون تظهر هنا.'}</p>`;
}

function cloudBoxHtml() {
  const [label, ic, tone] = cloud.STATUS[cloud.state.status] || cloud.STATUS.idle;
  return `
    <div class="row"><span class="tone-${tone}">${icon(ic, 20)}</span><span class="grow">${esc(label)}${cloud.state.message && cloud.state.status !== 'ok' ? `<span class="muted xs">${esc(cloud.state.message)}</span>` : ''}</span></div>
    <div class="row"><span class="grow">آخر مزامنة</span><span class="muted">${relTime(cloud.lastSync())}</span></div>
    <button class="row link" data-act="cloudSync">${icon('refresh', 18)}<span class="grow">مزامنة الآن</span></button>`;
}

function vUsers() {
  return navBar({ back: ['#/settings', 'الإعدادات'], title: 'المستخدمون',
    actions: `<button class="nav-btn" data-act="addUser" aria-label="إضافة مستخدم">${icon('plus', 26)}</button>` }) + `
  <div class="page">
    <div class="group"><div class="row">${icon('user', 18)}<span class="grow">${esc(acct.current()?.name || 'أنت')}<span class="muted xs" dir="ltr">${esc(acct.current()?.email)}</span></span><span class="muted xs">${roleName('owner')}</span></div></div>
    <div class="sec-head"><span>المستخدمون المضافون</span></div>
    <div class="group" id="userList"><div class="row muted">جارٍ التحميل…</div></div>
    <button class="btn primary wide" data-act="addUser" style="margin-top:12px">${icon('plus', 18)} إضافة مستخدم</button>
    <div class="sec-head"><span>الصلاحيات المتاحة</span></div>
    <div class="group">${Object.values(acct.CAPS).map(([l, h]) => `<div class="row"><span class="grow"><b>${esc(l)}</b><span class="muted xs">${esc(h)}</span></span></div>`).join('')}</div>
    <p class="foot">تختار لكل مستخدم صلاحية واحدة أو أكثر أو كلها. يدخل المستخدم المضاف إلى التطبيق بحساب Google الخاص به (بنفس البريد الذي أضفته)، فيظهر له دفترك في الرئيسية. ويعدّل المستخدم ما سجّله بنفسه فقط. تعديل العملاء وحذفهم وحذف القيود والنسخ الاحتياطي لك وحدك. الصلاحيات والتواريخ المسموحة محمية في الخادم أيضاً، أما الحد اليومي فيطبّقه التطبيق.</p>
  </div>`;
}

let usersCache = {};
async function loadUsers() {
  const box = $('#userList');
  if (!box) return;
  if (!navigator.onLine) { box.innerHTML = '<div class="row muted">عرض المستخدمين يحتاج اتصالاً بالإنترنت.</div>'; return; }
  try {
    usersCache = await cloud.members();
    const list = Object.entries(usersCache).sort(([a], [b]) => a.localeCompare(b));
    if (!$('#userList')) return;
    $('#userList').innerHTML = list.length ? list.map(([email, u]) => `<button class="row" data-act="editUser" data-id="${esc(email)}">
        <span class="avatar">${esc(email[0].toUpperCase())}</span><span class="grow"><span class="title" dir="ltr">${esc(email)}</span>
        <span class="muted xs">${esc(acct.capsText(u.perms))}${u.perms.kinds.length ? ` · ${esc(limitsText(u.perms))}` : ''}</span></span>${icon('forward', 16, 'chev')}</button>`).join('')
      : '<div class="row muted">لم تُضف أي مستخدم بعد.</div>';
  } catch (e) {
    if ($('#userList')) $('#userList').innerHTML = `<div class="row tone-danger">${esc(cloudErrorText(e))}</div>`;
  }
}
const cloudErrorText = (e) => (e.code === 'auth' ? 'انتهت جلسة Google — سجّل الخروج ثم الدخول مرة أخرى.' : e.message);

const DAY_OPTS = [[0, 'لا'], [1, 'يوم واحد'], [2, 'يومان'], [3, '3 أيام'], [7, 'أسبوع'], [30, 'شهر'], [-1, 'أي تاريخ']];
const LIMIT_OPTS = [[1, '1'], [2, '2'], [3, '3'], [5, '5'], [10, '10'], [-1, 'مفتوح']];
const dayText = (n, word) => (n < 0 ? `أي تاريخ ${word}` : n === 0 ? '' : `${DAY_OPTS.find(([v]) => v === n)?.[1] || `${num(n)} أيام`} ${word}`);
/** وصف مختصر لحدود الإدخال (التاريخ والعدد). */
function limitsText(p) {
  const dates = [dayText(p.back, 'قبل'), dayText(p.fwd, 'بعد')].filter(Boolean).join(' و') || 'اليوم فقط';
  return `${dates} · ${p.limit < 0 ? 'بلا حد يومي' : `حد ${num(p.limit)} يومياً`}`;
}
const CAP_ORDER = ['view', 'qty', 'receipt', 'addClient', 'editClient', 'reports'];
const capsBox = (p) => {
  const on = (k) => (k === 'view' ? p.view : k === 'reports' ? p.reports : k === 'addClient' || k === 'editClient' ? !!p[k] : p.kinds.includes(k));
  const all = CAP_ORDER.every(on);
  return `<div class="group">
    <label class="row radio"><input type="checkbox" data-all ${all ? 'checked' : ''}><span class="grow"><b>كل الصلاحيات</b><span class="muted xs">تحديد كل الصلاحيات دفعة واحدة</span></span></label>
    ${CAP_ORDER.map((k) => `<label class="row radio"><input type="checkbox" name="cap" value="${k}" ${on(k) ? 'checked' : ''}>
      <span class="grow">${esc(acct.CAPS[k][0])}<span class="muted xs">${esc(acct.CAPS[k][1])}</span></span></label>`).join('')}
  </div>`;
};
const limitsBox = (p) => `
  <div class="perm-box" data-perms>
    <div class="sec-head"><span>حدود الإدخال: التاريخ والعدد</span></div>
    <div class="group">
      <label class="field"><span>أيام قبل اليوم</span><select name="back">${DAY_OPTS.map(([v, l]) => `<option value="${v}" ${p.back === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field"><span>أيام بعد اليوم</span><select name="fwd">${DAY_OPTS.map(([v, l]) => `<option value="${v}" ${p.fwd === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field"><span>الحد اليومي للعميل</span><select name="limit">${LIMIT_OPTS.map(([v, l]) => `<option value="${v}" ${p.limit === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <p class="foot">اليوم مسموح دائماً. الحد اليومي لكل نوع على حدة (قيود / سندات) للعميل الواحد. أنت كمدير بلا حدود.</p>
  </div>`;

/** إضافة مستخدم (email فارغ) أو تعديل صلاحياته/إزالته. */
function userForm(email = '') {
  const editing = !!email;
  const p0 = usersCache[email]?.perms || acct.DEFAULT_PERMS;
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav center-title"><b>${editing ? 'صلاحيات المستخدم' : 'إضافة مستخدم'}</b></div>
    <div class="group">${editing
      ? `<div class="row"><span class="grow">البريد</span><span class="muted" dir="ltr">${esc(email)}</span></div>`
      : `<label class="field"><span>بريد Google</span><input name="email" type="email" inputmode="email" dir="ltr" placeholder="name@gmail.com" autocomplete="off" autocapitalize="off"></label>`}</div>
    <div class="sec-head"><span>الصلاحيات (اختر واحدة أو أكثر)</span></div>
    ${capsBox(p0)}
    ${limitsBox(p0)}
    <p class="err" hidden></p>
    <div class="form-actions">
      <button type="submit" class="btn primary" data-save>${editing ? 'حفظ' : 'إضافة'}</button>
      <button type="button" class="btn" data-close>إلغاء</button>
    </div>
    ${editing ? `<div class="group" style="margin-top:12px"><button type="button" class="row danger" data-remove>${icon('trash', 18)}<span class="grow">إزالة المستخدم</span></button></div>` : ''}
  </form>`, (w, close) => {
    const f = $('form', w), err = $('.err', w), save = $('[data-save]', w);
    $('[data-close]', w).onclick = close;
    const fail = (m) => { err.textContent = m; err.hidden = false; save.disabled = false; };
    const run = async (mail, perms, msg) => {
      save.disabled = true;
      try { await cloud.setMember(mail, perms ? acct.roleFor(perms) : null, perms); close(); toast(msg, 'ok'); loadUsers(); }
      catch (e) { fail(cloudErrorText(e)); }
    };
    const caps = () => [...f.querySelectorAll('input[name=cap]')];
    const allBox = $('[data-all]', w), box = $('[data-perms]', w);
    const refresh = () => {
      const on = caps().filter((x) => x.checked).map((x) => x.value);
      allBox.checked = on.length === caps().length;
      allBox.indeterminate = on.length > 0 && on.length < caps().length;
      box.hidden = !on.some((k) => k === 'qty' || k === 'receipt');   // الحدود تخص الإدخال فقط
    };
    allBox.onchange = () => { caps().forEach((x) => { x.checked = allBox.checked; }); refresh(); err.hidden = true; };
    caps().forEach((x) => x.addEventListener('change', () => { refresh(); err.hidden = true; }));
    refresh();
    const readPerms = () => {
      const on = new Set(caps().filter((x) => x.checked).map((x) => x.value));
      return { view: on.has('view'), reports: on.has('reports'), addClient: on.has('addClient'), editClient: on.has('editClient'), kinds: ['qty', 'receipt'].filter((k) => on.has(k)),
        back: Number(f.back.value), fwd: Number(f.fwd.value), limit: Number(f.limit.value) };
    };
    f.oninput = () => { err.hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const mail = editing ? email : f.email.value.trim().toLowerCase();
      if (!cloud.validEmail(mail)) return fail('اكتب بريداً صحيحاً.');
      if (!editing && usersCache[mail]) return fail('هذا المستخدم مضاف مسبقاً.');
      const perms = readPerms();
      if (!perms.view && !perms.reports && !perms.kinds.length && !perms.addClient && !perms.editClient) return fail('اختر صلاحية واحدة على الأقل.');
      const text = acct.capsText(perms) + (perms.kinds.length ? `\n${limitsText(perms)}` : '');
      if (!editing && !(await confirmBox('إضافة مستخدم؟', `${mail}\nالصلاحيات: ${text}\n\nسيرى بيانات دفترك عند دخوله بهذا البريد.`, 'إضافة'))) return;
      run(mail, perms, editing ? 'حُدّثت الصلاحيات' : 'أُضيف المستخدم ✓');
    };
    const rm = $('[data-remove]', w);
    if (rm) rm.onclick = async () => {
      if (!(await confirmBox('إزالة المستخدم؟', `${email}\nلن يرى دفترك بعد الآن.`, 'إزالة', true))) return;
      run(email, null, 'أُزيل المستخدم');
    };
    if (!editing) setTimeout(() => f.email.focus(), 300);
  });
}

/** فتح دفتر آخر (id فارغ = دفتري). */
async function switchLedger(id) {
  const cur = shared();
  if ((cur?.id || '') === id) { go('#/'); return; }
  const target = id ? cloud.sharedCached().find((x) => x.id === id) || (cur?.id === id ? cur : null) : null;
  if (id && !target) return;
  acct.setLedger(target);
  location.hash = '#/';
  location.reload();
}

// ---------------------------------------------------------------- الاستعادة
function vRestore() {
  return navBar({ back: ['#/settings', 'الإعدادات'], title: 'الاستعادة' }) + `
  <div class="page">
    <div class="note">${icon('history', 20)}<div class="sm">عند اختيار نسخة تختار: <b>دمج</b> (يضيف الجديد فقط ويتجاوز المكرر) أو <b>استبدال</b> كل البيانات.</div></div>
    ${cloud.configured() ? `<div class="sec-head"><span>مرسلة إليك من حسابات أخرى</span></div>
    <div class="group" id="inboxList"><div class="row muted">جارٍ التحميل…</div></div>
    <div id="inboxLog"></div>` : ''}
    <div class="sec-head"><span>Google Drive</span></div>
    <div class="group" id="cloudList"><div class="row muted">${auth.linked ? 'جارٍ التحميل…' : 'اسمح بالنسخ على Google Drive من الإعدادات لعرض النسخ السحابية.'}</div></div>
    <div class="sec-head"><span>على هذا الجهاز</span></div>
    <div class="group" id="localList"><div class="row muted">جارٍ التحميل…</div></div>
    <p class="foot">يُحتفظ بنسخة لكل ساعة نشاط (آخر ٧٢ نسخة)، وتعمل دون إنترنت.</p>
    <div class="group"><label class="row link">${icon('upload', 18)}<span class="grow">استيراد من ملف…</span>
      <input type="file" accept="application/json,.json" data-act="importFile" hidden></label></div>
  </div>`;
}

async function loadInbox() {
  const box = $('#inboxList');
  if (!box) return;
  if (!navigator.onLine) { box.innerHTML = '<div class="row muted">لا يوجد اتصال بالإنترنت.</div>'; return; }
  try { await cloud.ensureLinked(); } catch (e) { box.innerHTML = `<div class="row tone-danger">${esc(e.message)}</div>`; return; }
  try {
    const list = await cloud.inbox();
    if (!$('#inboxList')) return;
    const head = (x) => `<span class="avatar">${esc((x.fromName || x.fromEmail)[0] || '؟')}</span>
        <span class="grow"><span class="title">من ${esc(x.fromName || x.fromEmail)}</span><span class="muted xs"><span dir="ltr">${esc(x.fromEmail)}</span> · أُرسلت ${fmtDateTime(x.sentAt)}</span></span>`;
    const fresh = list.filter((x) => !x.usedAt), used = list.filter((x) => x.usedAt);
    $('#inboxList').innerHTML = fresh.length ? fresh.map((x) => `<button class="row" data-act="restoreInbox" data-id="${esc(x.id)}">${head(x)}
        <span class="muted xs">${num(x.clients)} عميل · ${num(x.entries)} قيد</span></button>`).join('')
      : '<div class="row muted">لا توجد نسخ جديدة مرسلة إليك.</div>';
    const log = $('#inboxLog');
    if (log) log.innerHTML = used.length ? `<div class="sec-head"><span>سجل النسخ المستخدمة</span></div>
      ${used.map((x) => `<div class="group inbox-used">
        <button class="row" data-act="inboxUsedMenu" data-id="${esc(x.id)}">${head(x)}<span class="badge-used">${x.mode === 'replace' ? 'استُبدلت بها البيانات' : 'دُمجت'}</span></button>
        ${importReport(x.report, x.usedAt)}</div>`).join('')}
      <p class="foot">النسخة تُستخدم مرة واحدة فقط، ثم تبقى هنا سجلاً بما أُضيف منها.</p>` : '';
  } catch (e) {
    if ($('#inboxList')) $('#inboxList').innerHTML = `<div class="row tone-danger">${esc(cloudErrorText(e))}</div>`;
  }
}

/** تقرير بما أُضيف من نسخة: لكل عميل عدد القيود ومجموع الكمية والمبلغ. */
function importReport(r, at) {
  if (!r) return '';
  const rows = Array.isArray(r.rows) ? r.rows : [];
  const qty = rows.reduce((s, x) => s + (x.qty || 0), 0), amount = rows.reduce((s, x) => s + (x.amount || 0), 0);
  return `<div class="row"><span class="grow"><span class="title">تقرير الإضافة</span><span class="muted xs">${at ? fmtDateTime(at) + ' · ' : ''}${num(r.clients || 0)} عميل جديد · ${num(r.entries || 0)} قيد مضاف${r.skipped ? ` · تُجووز ${num(r.skipped)} مكرر` : ''}</span></span></div>
    ${rows.map((x) => `<div class="row report-row"><span class="grow"><span class="title">${esc(x.name)}${x.isNew ? ' <span class="tag-new">جديد</span>' : ''}</span>
      <span class="muted xs">${x.n ? `${num(x.n)} قيد · كمية ${num(x.qty)}` : 'بلا قيود جديدة'}</span></span>
      <span class="end-col"><b class="mono">${money(x.amount)}</b>${x.credit ? `<span class="xs muted">له ${money(x.credit)}</span>` : ''}</span></div>`).join('')}
    ${rows.length > 1 ? `<div class="row"><span class="grow"><b>الإجمالي</b><span class="muted xs">كمية ${num(qty)}</span></span><b class="mono">${money(amount)}</b></div>` : ''}`;
}

/** إرسال نسخة من عملاء محددين (بقيودهم فقط) إلى حساب Google آخر. */
async function sendForm() {
  try { await cloud.ensureLinked(); } catch (e) { return toast(e.message, 'bad'); }
  const clients = (await db.allClients()).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  if (!clients.length) return toast('لا يوجد عملاء لإرسالهم.', 'bad');
  const counts = new Map(clients.map((c) => [c.id, 0]));
  for (const e of await db.allEntries()) if (counts.has(e.clientId)) counts.set(e.clientId, counts.get(e.clientId) + 1);
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav center-title"><b>إرسال نسخة</b></div>
    <div class="group"><label class="field"><span>بريد Google</span><input name="email" type="email" inputmode="email" dir="ltr" placeholder="name@gmail.com" autocomplete="off" autocapitalize="off"></label></div>
    <div class="sec-head"><span>العملاء المرسلون</span></div>
    <div class="group send-list">
      <label class="row radio"><input type="checkbox" data-all checked><span class="grow"><b>كل العملاء</b></span><span class="muted xs">${num(clients.length)}</span></label>
      ${clients.map((c) => `<label class="row radio"><input type="checkbox" name="cid" value="${esc(c.id)}" checked>
        <span class="grow">${esc(c.name)}</span><span class="muted xs">${num(counts.get(c.id))} قيد</span></label>`).join('')}
    </div>
    <p class="foot">تُرسل بيانات العملاء المختارين وقيودهم فقط. تصل إلى صاحب البريد داخل التطبيق: الإعدادات ← استعادة من نسخة احتياطية ← «مرسلة إليك»، ويختار الدمج أو الاستبدال.</p>
    <p class="err" hidden></p>
    <div class="form-actions">
      <button type="submit" class="btn primary" data-save>إرسال</button>
      <button type="button" class="btn" data-close>إلغاء</button>
    </div>
  </form>`, (w, close) => {
    const f = $('form', w), err = $('.err', w), save = $('[data-save]', w), all = $('[data-all]', w);
    const boxes = () => [...f.querySelectorAll('input[name=cid]')];
    const picked = () => boxes().filter((x) => x.checked).map((x) => x.value);
    const refresh = () => {
      const n = picked().length;
      all.checked = n === boxes().length; all.indeterminate = n > 0 && n < boxes().length;
      save.textContent = n === boxes().length ? 'إرسال الكل' : n === 1 ? 'إرسال عميل واحد' : n === 2 ? 'إرسال عميلين' : n ? `إرسال ${num(n)} ${n <= 10 ? 'عملاء' : 'عميلاً'}` : 'إرسال';
      err.hidden = true;
    };
    all.onchange = () => { boxes().forEach((x) => { x.checked = all.checked; }); refresh(); };
    boxes().forEach((x) => x.addEventListener('change', refresh));
    refresh();
    $('[data-close]', w).onclick = close;
    const fail = (m) => { err.textContent = m; err.hidden = false; save.disabled = false; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const mail = f.email.value.trim().toLowerCase(), ids = picked();
      if (!cloud.validEmail(mail)) return fail('اكتب بريداً صحيحاً.');
      if (!ids.length) return fail('اختر عميلاً واحداً على الأقل.');
      const entries = ids.reduce((s, id) => s + counts.get(id), 0);
      if (!(await confirmBox('إرسال النسخة؟', `إلى: ${mail}
${num(ids.length)} عميل · ${num(entries)} قيد

سيتمكن صاحب هذا البريد من إضافتها إلى تطبيقه.`, 'إرسال'))) return;
      save.disabled = true;
      try {
        const snap = await db.makeSnapshot(new Set(ids));
        await cloud.sendBackup(mail, JSON.stringify(snap), { clients: ids.length, entries });
        close(); toast('أُرسلت النسخة ✓', 'ok');
      } catch (x) { fail(cloudErrorText(x)); }
    };
    setTimeout(() => f.email.focus(), 300);
  });
}

async function loadCloudList() {
  loadInbox();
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
  // لوحة مفاتيح الآيفون تغطي أسفل الشاشة: نحصر النافذة في الجزء الظاهر لتبقى أزرارها فوق اللوحة.
  const vv = window.visualViewport;
  const fit = () => {
    const kb = vv.scale === 1 && window.innerHeight - vv.height > 100;
    wrap.style.top = kb ? `${vv.offsetTop}px` : '';
    wrap.style.bottom = kb ? 'auto' : '';
    wrap.style.height = kb ? `${vv.height}px` : '';
  };
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
  const close = () => {
    vv?.removeEventListener('resize', fit); vv?.removeEventListener('scroll', fit);
    wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250);
  };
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

/**
 * ترتيب قائمة يدوياً: سحب من المقبض، أو السهمان، أو كتابة رقم الموضع.
 * عند النقل تتحرك الصفوف المجاورة لا الصف نفسه، فلا ينقطع السحب باللمس ولا يضيع التركيز.
 */
function orderSheet(title, items, onSave) {
  sheet(`<div class="form">
    <div class="sheet-nav"><button type="button" class="nav-btn" data-close>إلغاء</button><b>${esc(title)}</b><button type="button" class="nav-btn strong" data-save>حفظ</button></div>
    <p class="foot">اسحب من العلامة ${icon('grip', 14)}، أو استخدم السهمين، أو اكتب رقم الموضع الجديد.</p>
    <div class="group order-list">${items.map((x) => `<div class="row static" data-id="${esc(x.id)}">
      <span class="order-grip" aria-hidden="true">${icon('grip', 20)}</span>
      <span class="grow title">${esc(x.name)}</span>
      <input class="order-no" inputmode="numeric" autocomplete="off" aria-label="موضع ${esc(x.name)}">
      <button type="button" class="order-btn" data-step="-1" aria-label="نقل ${esc(x.name)} لأعلى">${icon('up', 20)}</button>
      <button type="button" class="order-btn" data-step="1" aria-label="نقل ${esc(x.name)} لأسفل">${icon('down', 20)}</button></div>`).join('')}</div></div>`, (w, close) => {
    const list = $('.order-list', w), box = $('.sheet', w), rows = () => [...list.children];
    const number = () => rows().forEach((r, i, a) => {
      $('.order-no', r).value = num(i + 1);
      $('[data-step="-1"]', r).disabled = !i; $('[data-step="1"]', r).disabled = i === a.length - 1;
    });
    const moveTo = (row, to) => {
      for (let i = rows().indexOf(row); i < to && row.nextElementSibling; i++) row.before(row.nextElementSibling);
      for (let i = rows().indexOf(row); i > to && row.previousElementSibling; i--) row.after(row.previousElementSibling);
      number();
    };
    number();
    list.onclick = (e) => {
      const b = e.target.closest('[data-step]');
      if (b) { const r = b.closest('.row'); moveTo(r, rows().indexOf(r) + Number(b.dataset.step)); }
    };
    list.onchange = (e) => {
      const r = e.target.closest('.row'), n = parseNumber(e.target.value);
      if (!n) { number(); return; }
      moveTo(r, Math.min(Math.max(Math.round(n), 1), rows().length) - 1);
      r.scrollIntoView({ block: 'center' });
    };
    let droppedAt = -1e9;
    list.onpointerdown = (e) => {
      const grip = e.target.closest('.order-grip');
      if (!grip || e.button) return;
      e.preventDefault();
      const row = grip.closest('.row'), id = e.pointerId;
      let y = e.clientY, on = true;
      const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      const place = () => {
        while (row.nextElementSibling && y > mid(row.nextElementSibling)) row.before(row.nextElementSibling);
        while (row.previousElementSibling && y < mid(row.previousElementSibling)) row.after(row.previousElementSibling);
      };
      const tick = () => {   // قرب الحافة: تتحرك القائمة مع السحب
        if (!on) return;
        const r = box.getBoundingClientRect();
        const d = y < r.top + 90 ? -8 : y > r.bottom - 60 ? 8 : 0;
        if (d) { box.scrollTop += d; place(); }
        requestAnimationFrame(tick);
      };
      const move = (ev) => { if (ev.pointerId === id) { y = ev.clientY; place(); } };
      const end = (ev) => {
        if (ev.pointerId !== id) return;
        on = false; droppedAt = performance.now(); row.classList.remove('dragging'); number();
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      };
      row.classList.add('dragging');
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
      requestAnimationFrame(tick);
    };
    // إفلات الصف خارج النافذة لا يُحسب ضغطة إغلاق
    w.addEventListener('click', (e) => { if (e.target === w && performance.now() - droppedAt < 100) e.stopImmediatePropagation(); }, true);
    $('[data-close]', w).onclick = close;
    $('[data-save]', w).onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { await onSave(rows().map((r) => r.dataset.id)); close(); toast('حُفظ الترتيب', 'ok'); }
      catch (x) { $('[data-save]', w).disabled = false; toast(x.message || String(x), 'bad'); }
    };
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
    <div class="group"><label class="field col"><span>الاسم</span><input name="name" required maxlength="200" autocomplete="name" value="${esc(client?.name)}"></label></div>
    <div class="group"><label class="field col"><span>ملاحظات</span><textarea name="notes" rows="3" maxlength="5000">${esc(client?.notes)}</textarea></label></div>
    <p class="err" hidden></p></form>`, (w, close) => {
    const f = $('form', w), el = f.elements;   // f.name محجوز لاسم النموذج نفسه
    $('[data-close]', w).onclick = close;
    setTimeout(() => el['name'].focus(), 300);
    f.oninput = () => { $('.err', w).hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!el['name'].value.trim()) { const er = $('.err', w); er.textContent = 'أدخل اسم العميل'; er.hidden = false; return; }
      // منع تكرار الأسماء: يُقارن بعد توحيد المسافات والحروف المتشابهة (أ/إ/آ/ا، ة/ه، ى/ي).
      const er = $('.err', w);
      const dup = data.clients.find((c) => c.id !== client?.id && db.nameKey(c.name) === db.nameKey(el['name'].value));
      if (dup) {
        er.innerHTML = `يوجد عميل بنفس الاسم: «${esc(dup.name)}». اختر اسماً مختلفاً. <a href="#/c/${encodeURIComponent(dup.id)}" data-open-dup>فتح العميل الموجود</a>`;
        er.hidden = false;
        $('[data-open-dup]', er).onclick = () => close();
        el['name'].focus();
        return;
      }
      const name = el['name'].value.replace(/\s+/g, ' ').trim();
      const sure = client || await confirmBox(`إنشاء العميل «${name}»؟`, 'تأكد من الاسم قبل الإنشاء.', 'إنشاء العميل');   // التعديل يُحفظ فوراً
      if (!sure) return;
      let id;
      try { id = await db.saveClient({ id: client?.id, name, notes: el['notes'].value, by: acct.current()?.email || '' }); }
      catch (err) { er.textContent = err.message; er.hidden = false; return; }   // حماية إضافية من قاعدة البيانات
      close();
      if (!client) { go(`#/c/${encodeURIComponent(id)}`); toast('أُنشئ العميل', 'ok'); }
      else toast('حُفظ التعديل', 'ok');
    };
  });
}

/** بريد العميل: من يدخل به يرى كشف هذا العميل فقط. */
function clientEmailForm(c) {
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav"><button type="button" class="nav-btn" data-close>إلغاء</button><b>بريد العميل</b><button class="nav-btn strong">حفظ</button></div>
    <div class="group"><label class="field col"><span>بريد Google للعميل «${esc(c.name)}»</span><input name="email" type="email" inputmode="email" dir="ltr" placeholder="name@gmail.com" autocomplete="off" autocapitalize="off" value="${esc(c.email)}"></label></div>
    <div class="group"><label class="row radio"><input type="checkbox" name="showNotes" ${c.showNotes ? 'checked' : ''}><span class="grow">إظهار ملاحظات القيود له<span class="muted xs">الملاحظة المكتوبة داخل كل قيد أو سند</span></span></label></div>
    <p class="foot">يدخل العميل إلى التطبيق بهذا البريد، فيرى قيوده وسنداته ومجاميعه للعرض فقط. لا يرى عملاءك الآخرين، ولا ملاحظاتك عنه، ولا من سجّل القيد.</p>
    <p class="err" hidden></p>
    ${c.email ? `<div class="group"><button type="button" class="row danger" data-stop>${icon('x', 18)}<span class="grow">إيقاف عرض الحساب للعميل</span></button></div>` : ''}</form>`, (w, close) => {
    const f = $('form', w), el = f.elements, er = $('.err', w);
    const fail = (m) => { er.textContent = m; er.hidden = false; };
    $('[data-close]', w).onclick = close;
    if (!c.email) setTimeout(() => el.email.focus(), 300);
    f.oninput = () => { er.hidden = true; };
    const save = async (mail, msg) => {
      try { await db.setClientEmail(c.id, mail, el.showNotes.checked); close(); toast(navigator.onLine ? msg : `${msg}. يُطبَّق عند عودة الإنترنت`, 'ok'); }
      catch (e) { fail(e.message); }
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const mail = el.email.value.trim().toLowerCase();
      if (!cloud.validEmail(mail)) return fail('اكتب بريداً صحيحاً.');
      if (mail === acct.current()?.email) return fail('هذا بريدك أنت. اكتب بريد العميل.');
      const other = data.clients.find((x) => x.id !== c.id && x.email === mail);
      if (mail !== c.email && !(await confirmBox('عرض الحساب لهذا البريد؟', `${mail}\n\nصاحب هذا البريد سيرى كل حركات «${c.name}». تأكد من كتابته صحيحاً.${other ? `\nالبريد نفسه مضاف للعميل «${other.name}»، وسيرى الحسابين.` : ''}`, 'نعم، اعرضه له'))) return;
      save(mail, 'حُفظ بريد العميل');
    };
    if ($('[data-stop]', w)) $('[data-stop]', w).onclick = async () => {
      if (await confirmBox('إيقاف العرض؟', `لن يرى ${c.email} حساب «${c.name}» بعد الآن.`, 'إيقاف', true)) save('', 'أُوقف العرض');
    };
  });
}

/**
 * تقويم خاص (بدل منتقي iOS الذي لا يُعطّل الأيام الفائتة):
 * الأيام قبل min رمادية ولا يمكن الضغط عليها. يكتب القيمة في الحقل المخفي input.
 */
function mountCalendar(box, input, min, max = '9999-12-31') {
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  let view = parse(input.value); view.setDate(1);
  const minMonth = parse(min); minMonth.setDate(1);
  const maxMonth = parse(max.slice(0, 4) === '9999' ? '9999-12-01' : max); maxMonth.setDate(1);
  const now = today();
  const loc = `ar-u-ca-gregory-nu-${settings.digits}`;
  const days = [...Array(7)].map((_, i) => new Date(2024, 0, 7 + ((settings.weekStart + i) % 7)).toLocaleDateString(loc, { weekday: 'narrow' }));
  const draw = () => {
    const y = view.getFullYear(), m = view.getMonth();
    const lead = (new Date(y, m, 1).getDay() - settings.weekStart + 7) % 7;
    const count = new Date(y, m + 1, 0).getDate();
    const cells = [...Array(lead)].map(() => '<span></span>');
    for (let d = 1; d <= count; d++) {
      const v = ymdOf(new Date(y, m, d));
      const off = v < min || v > max;
      cells.push(`<button type="button" class="cal-day${v === input.value ? ' on' : ''}${v === now ? ' today' : ''}" data-day="${v}" ${off ? 'disabled aria-disabled="true"' : ''}>${num(d)}</button>`);
    }
    box.innerHTML = `<div class="cal-head">
        <button type="button" class="nav-btn" data-m="-1" ${view <= minMonth ? 'disabled' : ''} aria-label="الشهر السابق">›</button>
        <b>${view.toLocaleDateString(loc, { month: 'long', year: 'numeric' })}</b>
        <button type="button" class="nav-btn" data-m="1" ${view >= maxMonth ? 'disabled' : ''} aria-label="الشهر التالي">‹</button></div>
      <div class="cal-grid">${days.map((d) => `<span class="cal-wd">${d}</span>`).join('')}${cells.join('')}</div>`;
  };
  box.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.m) { view = new Date(view.getFullYear(), view.getMonth() + Number(b.dataset.m), 1); draw(); return; }
    if (b.dataset.day && b.dataset.day >= min && b.dataset.day <= max) { input.value = b.dataset.day; input.dispatchEvent(new Event('change', { bubbles: true })); draw(); }
  };
  draw();
}

/**
 * إدخال جديد من نوعين، ولا يُعدَّل بعد الحفظ:
 *  - kind = 'qty'     قيد: التاريخ والكمية والملاحظة (بلا مبلغ).
 *  - kind = 'receipt' سند صرف: التاريخ والمبلغ والملاحظة (بلا كمية).
 * client = null: يُختار العميل من قائمة (من صفحة العملاء).
 * التاريخ: المالك أي يوم، والمستخدم المضاف حسب ما حدده له المالك.
 */
const KIND_UI = {
  qty: { title: 'قيد جديد', save: 'حفظ القيد', saved: 'حُفظ القيد', unit: 'قيد', one: 'قيد سابق', two: 'قيدان سابقان', many: 'قيود سابقة', ic: 'box' },
  receipt: { title: 'سند صرف', save: 'حفظ السند', saved: 'حُفظ سند الصرف', unit: 'سند', one: 'سند سابق', two: 'سندان سابقان', many: 'سندات سابقة', ic: 'cash' },
  credit: { title: 'مبلغ «له»', save: 'حفظ القيد', saved: 'حُفظ المبلغ', unit: 'قيد', one: 'قيد سابق', two: 'قيدان سابقان', many: 'قيود سابقة', ic: 'cash' },
};
/** «قيدين» / «3 قيود» / «12 قيداً» ونحوها. */
const countOf = (n, kind) => {
  const [two, few, many] = kind === 'qty' ? ['قيدين', 'قيود', 'قيداً'] : ['سندين', 'سندات', 'سنداً'];
  return n === 2 ? two : n <= 10 ? `${num(n)} ${few}` : `${num(n)} ${many}`;
};
function entryForm(client, kind = 'qty') {
  const K = KIND_UI[kind];
  if (!can.addKind(kind)) { toast('ليست لديك صلاحية لهذا الإدخال', 'bad'); return; }
  const { min, max, now } = db.entryDateRange();
  const limit = db.dailyLimit();
  const clients = [...data.clients].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  if (!client && !clients.length) { toast('لا يوجد عملاء بعد', 'bad'); return; }
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav center-title"><b>${K.title}${client ? ` — ${esc(client.name)}` : ''}</b></div>
    ${client ? '' : `<div class="group"><label class="field"><span>العميل <b class="tone-danger">*</b></span><select name="client">
      <option value="">اختر العميل…</option>${clients.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label></div>`}
    <div class="group">
      <button type="button" class="row" data-cal-toggle><span class="grow">التاريخ</span><b class="tone-accent" data-cal-label>${fmtDate(now)}</b></button>
      <div class="cal" data-cal hidden></div>
      <input name="date" type="hidden" value="${now}">
    </div>
    <div class="day-note" data-date-note hidden></div>
    <div class="day-note" data-day-note hidden></div>
    <div class="sec-head"><span>التفاصيل</span></div>
    <div class="group" data-values></div>
    <p class="foot">كل ${kind === 'qty' ? 'كمية' : 'مبلغ'} تُحفظ ${kind === 'qty' ? 'كقيد مستقل' : 'كسند مستقل'} بنفس التاريخ والملاحظة.</p>
    <div class="sec-head"><span>ملاحظات</span></div>
    <div class="group"><label class="field col"><textarea name="note" rows="2" placeholder="اختياري"></textarea></label></div>
    <p class="foot">يمكن تعديل ${K.unit === 'قيد' ? 'القيد' : 'السند'} بعد الحفظ، ويحذفه صاحب الدفتر فقط. التاريخ المسموح: ${esc(db.dateRuleText())}.${Number.isFinite(limit) ? ` الحد ${num(limit)} ${kind === 'qty' ? 'قيود' : 'سندات'} للعميل في اليوم.` : ''}</p>
    <p class="err" hidden></p>
    <div class="form-actions">
      <button type="button" class="btn add-value" data-add>${icon('plus', 18)} ${kind === 'qty' ? 'إضافة كمية' : 'إضافة مبلغ'}</button>
      <button type="submit" class="btn primary" data-save>${K.save}</button>
      <button type="button" class="btn" data-close>إلغاء</button>
    </div></form>`, (w, close) => {
    const f = $('form', w), err = $('.err', w), note = $('[data-day-note]', w), dateNote = $('[data-date-note]', w), save = $('[data-save]', w);
    $('[data-close]', w).onclick = close;
    const cal = $('[data-cal]', w);
    mountCalendar(cal, f.date, min, max);
    $('[data-cal-toggle]', w).onclick = () => { cal.hidden = !cal.hidden; };
    const clientId = () => client?.id || f.client?.value || '';
    // أسطر القيم: كل سطر يُحفظ قيداً (أو سنداً) مستقلاً.
    const vals = $('[data-values]', w), addBtn = $('[data-add]', w);
    const label = kind === 'qty' ? 'الكمية' : `المبلغ (${curName()})`;
    const inputs = () => [...vals.querySelectorAll('input[data-value]')];
    const remaining = () => limit - (clientId() ? sameDay().length : 0);
    const renumber = () => {
      const rows = [...vals.children], many = rows.length > 1;
      rows.forEach((r, i) => { r.querySelector('[data-label]').innerHTML = `${label}${many ? ` ${num(i + 1)}` : ''} <b class="tone-danger">*</b>`; });
      addBtn.disabled = rows.length >= remaining();
      save.textContent = many ? `حفظ ${countOf(rows.length, kind)}` : K.save;
    };
    const addRow = (focus = true) => {
      const row = document.createElement('div');
      row.className = 'field value-row';
      row.innerHTML = `<span data-label></span><input data-value inputmode="decimal" placeholder="أكبر من 0" autocomplete="off">
        ${vals.children.length ? `<button type="button" class="nav-btn" data-remove aria-label="حذف السطر">${icon('x', 18)}</button>` : ''}`;
      vals.append(row);
      row.querySelector('[data-remove]')?.addEventListener('click', () => { row.remove(); renumber(); err.hidden = true; });
      renumber();
      if (!focus) return;
      row.querySelector('input').focus({ preventScroll: true });
      row.scrollIntoView({ block: 'center' });   // فوق الأزرار الثابتة أسفل النموذج
    };
    addBtn.onclick = () => { if (vals.children.length < remaining()) addRow(); };
    // تنبيه إذا لم يكن التاريخ اليوم
    const refreshDate = () => {
      const v = f.date.value, other = v !== now;
      const days = Math.round((new Date(v) - new Date(now)) / 864e5);
      const nd = (n) => (n === 2 ? 'يومين' : n <= 10 ? `${num(n)} أيام` : `${num(n)} يوماً`);
      const rel = days === -1 ? 'أمس' : days === 1 ? 'غداً' : days < 0 ? `قبل ${nd(-days)}` : `بعد ${nd(days)}`;
      dateNote.hidden = !other;
      dateNote.innerHTML = !other ? '' : `${icon('alert', 18)}<span><b>تنبيه:</b> التاريخ <b>${rel}</b> (${esc(fmtDate(v))})، وليس اليوم. تأكد من التاريخ قبل الحفظ.</span>`;
    };
    // تنبيه من الإدخال الثاني من نفس النوع في نفس اليوم، ومنع بعد الحد اليومي.
    const sameDay = () => data.entries.filter((e) => e.clientId === clientId() && e.date === f.date.value && db.kindOf(e) === kind);
    const refreshDay = () => {
      const n = clientId() ? sameDay().length : 0, full = n >= limit;
      const prev = n === 1 ? `يوجد ${K.one}` : n === 2 ? `يوجد ${K.two}` : `يوجد ${num(n)} ${K.many}`;
      note.hidden = !n;
      note.className = `day-note ${full ? 'full' : ''}`;
      note.innerHTML = !n ? '' : full
        ? `${icon('alert', 18)}<span><b>وصلت للحد اليومي:</b> ${num(limit)} ${kind === 'qty' ? 'قيود' : 'سندات'} لهذا العميل في ${esc(fmtDate(f.date.value))}. اختر يوماً آخر.</span>`
        : `${icon('alert', 18)}<span><b>تنبيه:</b> ${prev} لهذا العميل في نفس اليوم. هذا رقم ${num(n + 1)}${Number.isFinite(limit) ? ` من ${num(limit)}` : ''}.</span>`;
      save.disabled = full;
      if (vals.children.length) renumber();
    };
    addRow(false);
    refreshDate(); refreshDay();
    f.date.addEventListener('change', () => { $('[data-cal-label]', w).textContent = fmtDate(f.date.value); cal.hidden = true; err.hidden = true; refreshDate(); refreshDay(); });
    if (f.client) f.client.addEventListener('change', () => { err.hidden = true; refreshDay(); });
    setTimeout(() => (f.client || inputs()[0]).focus(), 300);
    f.oninput = () => { err.hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const fail = (m, field) => { err.textContent = m; err.hidden = false; field?.focus(); };
      const note = f.note.value.trim();
      if (!clientId()) return fail('اختر العميل.', f.client);
      if (!f.date.value) return fail('اختر التاريخ');
      if (f.date.value < min || f.date.value > max) { f.date.value = now; refreshDate(); refreshDay(); return fail(`التاريخ المسموح لك: ${db.dateRuleText()}.`); }
      const what = kind === 'qty' ? 'الكمية' : 'المبلغ', many = inputs().length > 1;
      const values = [];
      for (const [i, inp] of inputs().entries()) {
        const where = many ? ` (السطر ${num(i + 1)})` : '';
        if (!inp.value.trim()) return fail(`أدخل ${what}${where}، أو احذف السطر.`, inp);
        const v = parseNumber(inp.value);
        if (v == null || !Number.isFinite(v) || v <= 0) return fail(`${kind === 'qty' ? 'الكمية يجب أن تكون' : 'المبلغ يجب أن يكون'} أكبر من صفر${where}.`, inp);
        values.push(v);
      }
      if (values.length > remaining()) { refreshDay(); return fail(`المتبقي لهذا العميل اليوم ${num(Math.max(0, remaining()))} فقط (الحد ${num(limit)}). احذف بعض الأسطر.`); }
      save.disabled = true; addBtn.disabled = true;
      let saved = 0;
      const nos = [];
      try {
        for (const v of values) {
          nos.push(await db.addEntry({ clientId: clientId(), kind, date: f.date.value, ...(kind === 'qty' ? { qty: v } : { amount: v }), note, by: acct.current()?.email || '' }));
          saved++;
          inputs()[0].closest('.value-row').remove();   // ما حُفظ يُزال حتى لا يتكرر عند إعادة المحاولة
        }
      } catch (ex) {
        if (!vals.children.length) addRow(false);
        else vals.firstElementChild.querySelector('[data-remove]')?.remove();
        save.disabled = false; renumber();
        return fail((saved ? `حُفظ ${num(saved)}، وتعذّر الباقي: ` : '') + ex.message);
      }
      close();
      toast(saved > 1 ? `حُفظ ${countOf(saved, kind)} (رقم ${num(nos[0])}–${num(nos[nos.length - 1])})` : `${K.saved} رقم ${num(nos[0])}`, 'ok');
    };
  });
}
/** عرض القيد (للقراءة فقط) مع خيار الحذف النهائي. */
function entryView(client, entry) {
  const receipt = db.kindOf(entry) !== 'qty', credit = rep.isCredit(entry), what = receipt && !credit ? 'السند' : 'القيد';
  sheet(`<div class="form">
    <div class="sheet-nav"><span></span><b>${credit ? 'مبلغ «له»' : receipt ? 'سند صرف' : 'تفاصيل القيد'}${entry.sn ? ` رقم ${num(entry.sn)}` : ''}</b><button type="button" class="nav-btn strong" data-close>تم</button></div>
    <div class="group">
      ${entry.sn ? `<div class="row"><span class="grow">الرقم التسلسلي للعميل</span><b class="mono">${num(entry.sn)}</b></div>` : ''}
      <div class="row"><span class="grow">العميل</span><span class="muted">${esc(client?.name || '—')}</span></div>
      <div class="row"><span class="grow">التاريخ</span><span class="muted">${fmtDate(entry.date)}</span></div>
      ${receipt ? `<div class="row"><span class="grow">${credit ? 'له' : 'مسلّم له'}</span><b class="mono ${credit ? '' : 'tone-success'}">${money(entry.amount)}</b></div>`
    : `<div class="row"><span class="grow">الكمية</span><b class="mono">${num(entry.qty)}</b></div>`}
      ${entry.note ? `<div class="row"><span class="grow">ملاحظات<span class="muted xs">${esc(entry.note)}</span></span></div>` : ''}
      <div class="row"><span class="grow">وقت التسجيل</span><span class="muted xs">${fmtDateTime(entry.createdAt)}</span></div>
      ${entry.by ? `<div class="row"><span class="grow">سجّله</span><span class="muted xs" dir="ltr">${esc(entry.by)}</span></div>` : ''}
    </div>
    ${entry.edits?.length ? `<div class="sec-head"><span>سجل التعديلات (${num(entry.edits.length)})</span></div>
    <div class="group">${[...entry.edits].reverse().map((x) => `<div class="row"><span class="grow">كان ${receipt ? money(x.amount) : num(x.qty)} · ${fmtDate(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}
      <span class="muted xs">عُدّل ${fmtDateTime(x.at)}${x.by ? ` · <bdi>${esc(x.by)}</bdi>` : ''}</span></span></div>`).join('')}</div>` : ''}
    ${can.editEntry(entry, db.kindOf(entry)) ? `<div class="group"><button type="button" class="row tone-accent" data-edit>${icon('edit', 18)}<span class="grow">تعديل ${what}</span></button></div>`
    : `<p class="foot">${icon('lock', 14)} يعدّله صاحب الدفتر أو من سجّله.</p>`}
    ${can.manage ? `<div class="group"><button type="button" class="row danger" data-del>${icon('trash', 18)}<span class="grow">حذف ${what} نهائياً</span></button></div>` : ''}
  </div>`, (w, close) => {
    $('[data-close]', w).onclick = close;
    if ($('[data-edit]', w)) $('[data-edit]', w).onclick = () => { close(); editForm(client, data.entries.find((x) => x.id === entry.id) || entry); };
    if ($('[data-del]', w)) $('[data-del]', w).onclick = async () => {
      const ok = await confirmBox(`حذف ${what} نهائياً؟`,
        `⚠️ لا يمكن استعادة ${receipt && !credit ? 'هذا السند' : 'هذا القيد'} بعد حذفه.\n${fmtDate(entry.date)} · ${receipt ? `المبلغ ${money(entry.amount)}` : `الكمية ${num(entry.qty)}`}\nسيظهر في التقارير أنه حُذف مع تفاصيله.`, 'حذف نهائياً', true);
      if (!ok) return;
      await db.deleteEntries([entry]);
      close();
      toast(`حُذف ${what} نهائياً`);
    };
  });
}
/** تعديل قيد أو سند: التاريخ والقيمة والملاحظة. القيم السابقة تبقى في سجل التعديلات. */
function editForm(client, entry) {
  const kind = db.kindOf(entry), qty = kind === 'qty', what = kind === 'receipt' ? 'السند' : 'القيد';
  const { min, max } = db.entryDateRange();
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav center-title"><b>تعديل ${what}${entry.sn ? ` رقم ${num(entry.sn)}` : ''} — ${esc(client?.name || '')}</b></div>
    <div class="group">
      <label class="field"><span>${qty ? 'الكمية' : `المبلغ (${esc(curName())})`}</span><input name="value" inputmode="decimal" autocomplete="off" value="${qty ? entry.qty : entry.amount / 100}"></label>
      <button type="button" class="row" data-cal-toggle><span class="grow">التاريخ</span><b class="tone-accent" data-cal-label>${fmtDate(entry.date)}</b></button>
      <div class="cal" data-cal hidden></div><input name="date" type="hidden" value="${entry.date}">
    </div>
    <div class="sec-head"><span>ملاحظات</span></div>
    <div class="group"><label class="field col"><textarea name="note" rows="2" placeholder="اختياري">${esc(entry.note || '')}</textarea></label></div>
    <p class="foot">تبقى القيم السابقة ظاهرة في سجل التعديلات.</p>
    <p class="err" role="alert" hidden></p>
    <div class="form-actions"><button type="submit" class="btn primary" data-save>حفظ التعديل</button><button type="button" class="btn" data-close>إلغاء</button></div>
  </form>`, (w, close) => {
    const f = $('form', w), err = $('.err', w), save = $('[data-save]', w), cal = $('[data-cal]', w);
    $('[data-close]', w).onclick = close;
    mountCalendar(cal, f.date, min, max);
    $('[data-cal-toggle]', w).onclick = () => { cal.hidden = !cal.hidden; };
    f.date.addEventListener('change', () => { $('[data-cal-label]', w).textContent = fmtDate(f.date.value); cal.hidden = true; });
    f.oninput = () => { err.hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (save.disabled) return;
      const fail = (m) => { err.textContent = m; err.hidden = false; };
      const v = parseNumber(f.value.value);
      if (!f.value.value.trim() || v == null || !Number.isFinite(v) || v <= 0) { f.value.focus(); return fail(`${qty ? 'الكمية يجب أن تكون أكبر' : 'المبلغ يجب أن يكون أكبر'} من صفر.`); }
      save.disabled = true;
      try {
        const changed = await db.updateEntry(entry.id, { date: f.date.value, ...(qty ? { qty: v } : { amount: v }), note: f.note.value });
        close();
        toast(changed ? `عُدّل ${what}` : 'لم يتغير شيء', changed ? 'ok' : '');
      } catch (ex) { save.disabled = false; fail(ex.message); }
    };
  });
}
// ---------------------------------------------------------------- رمز PIN
/** نافذة إدخال الرمز. mode: create | change | disable */
function pinSheet(mode) {
  sheet(`<div class="pin-sheet"><div class="sheet-nav"><button type="button" class="nav-btn" data-close>إلغاء</button><b>رمز PIN</b><span></span></div><div data-pad></div></div>`, (w, close) => {
    $('[data-close]', w).onclick = close;
    let step = mode === 'create' ? 'new' : 'old', first = '';
    const titles = { old: 'أدخل الرمز الحالي', new: `أدخل رمزاً جديداً من ${num(pin.LENGTH)} أرقام`, confirm: 'أعد إدخال الرمز للتأكيد' };
    const ctl = pin.pad($('[data-pad]', w), {
      title: titles[step], sub: '', lockout: step === 'old',
      onSubmit: async (p) => {
        if (step === 'old') {
          const err = await pin.verify(p);
          if (err) return err;
          if (mode === 'disable') { pin.clearPin(); close(); toast('أُوقف رمز PIN'); render(); return; }
          step = 'new'; ctl.set(titles.new); return;
        }
        if (step === 'new') {
          if (/^(\d)\1+$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p)) return 'رمز سهل التخمين، اختر رمزاً آخر';
          first = p; step = 'confirm'; ctl.set(titles.confirm); return;
        }
        if (p !== first) { step = 'new'; first = ''; ctl.set(titles.new, '', 'الرمزان غير متطابقين، أعد المحاولة'); return; }
        await pin.setPin(p);
        close(); toast(mode === 'create' ? 'فُعّل رمز PIN' : 'تغيّر رمز PIN', 'ok'); render();
      },
    });
  });
}

/** نسيت الرمز: إثبات الهوية بتسجيل الدخول بنفس حساب Google، ثم يُلغى الرمز. */
async function pinForgot() {
  if (!navigator.onLine) { toast('استعادة الرمز تحتاج اتصالاً بالإنترنت', 'bad'); return; }
  const ask = confirmBox('نسيت رمز PIN؟', `للتأكد أنك صاحب الحساب، سجّل الدخول بحساب Google نفسه:\n${acct.current()?.email || ''}\nبعدها يُلغى الرمز ويمكنك إنشاء رمز جديد من الإعدادات.`, 'متابعة إلى Google');
  [...document.querySelectorAll('.sheet-wrap')].pop()?.classList.add('over-lock');   // فوق شاشة القفل فقط هذه النافذة
  if (!(await ask)) return;
  sessionStorage.setItem('pin.reset', acct.current().uid);
  try { auth.signIn({ chooseAccount: true }); } catch (e) { toast(e.message, 'bad'); }
}

// ---------------------------------------------------------------- طلب حذف العميل (48 ساعة)
const fmtLeft = (ms) => {
  const total = Math.ceil(ms / 60e3), h = Math.floor(total / 60), m = total % 60;
  return h ? `${num(h)} ساعة${m ? ` و${num(m)} دقيقة` : ''}` : `${num(Math.max(1, m))} دقيقة`;
};

async function requestDelete(c) {
  const n = data.entries.filter((e) => e.clientId === c.id).length;
  if (!(await confirmBox(`طلب حذف «${c.name}»؟`,
    `⚠️ تحذير: بعد انتهاء المهلة يمكنك حذف العميل وكل قيوده (${num(n)} قيد) نهائياً، وتُفقد هذه البيانات ولا يمكن استعادتها.\nيصبح الحذف متاحاً بعد 48 ساعة من الآن، ويمكنك إلغاء الطلب قبل ذلك.`, 'تقديم الطلب', true))) return;
  await db.requestDelete(c.id);
  toast(`قُدّم الطلب — متاح بعد 48 ساعة`, 'ok');
}

async function cancelChange(c) {
  if (!(await confirmBox('إلغاء الطلب؟', 'إذا احتجت الحذف لاحقاً ستبدأ مهلة 48 ساعة جديدة.', 'إلغاء الطلب'))) return;
  await db.cancelChange(c.id);
  toast('أُلغي الطلب');
}

async function deleteClientNow(c) {
  const n = data.entries.filter((e) => e.clientId === c.id).length;
  if (!(await confirmBox(`حذف «${c.name}» نهائياً؟`, `⚠️ سيُحذف العميل و${num(n)} قيداً، وتُفقد هذه البيانات ولا يمكن استعادتها بعد الحذف.\nستظهر القيود في التقارير أنها حُذفت مع تفاصيلها.`, 'حذف نهائياً', true))) return;
  try { await db.deleteClient(c.id); go('#/clients'); toast('حُذف العميل'); } catch (e) { toast(e.message, 'bad'); }
}

/** شريط الطلب القائم في صفحة العميل (مع عدّاد تنازلي). */
function requestBanner(c) {
  const r = db.deleteReq(c);
  if (!r) return '';
  const left = db.changeLeft(c);
  return left > 0
    ? `<div class="req-note">${icon('hourglass', 18)}<div><b>طلب حذف العميل قيد الانتظار</b><br>
        <span class="sm">يصبح متاحاً بعد <b data-until="${r.at + db.CHANGE_WAIT}">${fmtLeft(left)}</b>.</span>
        <div class="actions"><button class="btn" data-act="reqCancel" data-id="${c.id}">إلغاء الطلب</button></div></div></div>`
    : `<div class="req-note ready">${icon('alert', 18)}<div><b>طلب حذف العميل متاح الآن</b><br>
        <span class="sm">⚠️ الحذف نهائي وتُفقد كل بيانات العميل وقيوده.</span>
        <div class="actions"><button class="btn danger" data-act="reqDelete" data-id="${c.id}">حذف العميل نهائياً</button>
          <button class="btn" data-act="reqCancel" data-id="${c.id}">إلغاء الطلب</button></div></div></div>`;
}
// تحديث العدّاد كل دقيقة، وإعادة العرض عند انتهاء المهلة.
setInterval(() => {
  const els = document.querySelectorAll('[data-until]');
  for (const el of els) {
    const left = Number(el.dataset.until) - Date.now();
    if (left <= 0) { render(); return; }
    el.textContent = fmtLeft(left);
  }
}, 30000);

// ---------------------------------------------------------------- الإجراءات
const shareOrDownload = (name, text, type) => shareFile(new File([text], name, { type }));
/** يعطّل زر التصدير حتى ينتهي، ويعرض الخطأ إن فشل. */
async function busy(el, fn) {
  el.disabled = true;
  try { await fn(); } catch (e) { toast('تعذّر التصدير: ' + e.message, 'bad'); } finally { el.disabled = false; }
}
async function shareFile(file) {
  const { name } = file;
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** حذف الحساب من هذا الجهاز: تُمسح بياناته محلياً، وتبقى نسخه في Google Drive والسحابة. */
async function deleteAccountFlow() {
  const me = acct.current();
  const unsaved = sync.state.unsaved || (await cloud.pending().catch(() => 0)) > 0;
  if (!(await confirmBox('حذف الحساب من هذا الجهاز؟',
    `سيُحذف من هذا الجهاز: كل العملاء والقيود والسندات والنسخ المحلية ورمز PIN، ثم يُسجَّل خروجك.\n\nتبقى نسخك في Google Drive والسحابة. عند الدخول مرة أخرى بنفس الحساب تختار: استعادة البيانات أو البدء من جديد.${unsaved ? '\n\n⚠️ توجد تعديلات لم تُرفع بعد، وستضيع. اضغط «إلغاء» ثم «مزامنة الآن» و«نسخ احتياطي الآن» أولاً.' : ''}`, 'متابعة', true))) return;
  sheet(`<form class="form" novalidate>
    <div class="sheet-nav center-title"><b>تأكيد الحذف</b></div>
    <p class="foot" style="margin-top:0">الحساب: <span dir="ltr">${esc(me?.email)}</span><br>اكتب كلمة <b>حذف</b> للتأكيد.</p>
    <div class="group"><label class="field"><span>التأكيد</span><input name="word" autocomplete="off" placeholder="حذف"></label></div>
    <p class="err" hidden></p>
    <div class="form-actions">
      <button type="submit" class="btn danger" data-save disabled>حذف من الجهاز</button>
      <button type="button" class="btn" data-close>إلغاء</button>
    </div>
  </form>`, (w, close) => {
    const f = $('form', w), save = $('[data-save]', w), err = $('.err', w);
    $('[data-close]', w).onclick = close;
    f.word.oninput = () => { save.disabled = f.word.value.trim() !== 'حذف'; err.hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (f.word.value.trim() !== 'حذف') return;
      save.disabled = true;
      try { await wipeLocal(me); }
      catch (x) { err.textContent = 'تعذّر الحذف: ' + (x.message || x); err.hidden = false; save.disabled = false; return; }
      sessionStorage.clear();
      sessionStorage.setItem('accountDeleted', '1');
      location.hash = '#/';
      location.reload();
    };
    setTimeout(() => f.word.focus(), 300);
  });
}
/**
 * جهاز فارغ (أول دخول، أو بعد «حذف الحساب») وفي السحابة بيانات لهذا الحساب:
 * يختار المستخدم استعادتها أو البدء من جديد. يُسأل مرة واحدة.
 */
async function startChoice() {
  if (!cloud.configured() || !navigator.onLine || localStorage.getItem(acct.key('cloud.decided'))) return;
  if ((await db.allClients()).length) { localStorage.setItem(acct.key('cloud.decided'), '1'); return; }
  let has = false;
  try { has = await cloud.ownHasData(); } catch { return; }   // نسأل في فتح قادم
  if (!has) { localStorage.setItem(acct.key('cloud.decided'), '1'); return; }
  const choice = await new Promise((resolve) => {
    sheet(`<div class="dialog"><h3>مرحباً بعودتك 👋</h3>
      <p class="muted">وُجدت بيانات محفوظة لحسابك في السحابة. ماذا تريد؟</p>
      <button class="btn primary wide" data-r="restore">استعادة بياناتي</button>
      <button class="btn danger wide" data-r="fresh">البدء من جديد</button></div>`, (w, close) => {
      w.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => { close(); resolve(b.dataset.r); });
    });
  });
  if (choice === 'fresh') {
    if (!(await confirmBox('البدء من جديد؟', 'تُحذف بياناتك القديمة من السحابة ومن أجهزة المستخدمين المضافين، ويبدأ الدفتر فارغاً. تبقى نسخ Google Drive القديمة، ويمكنك استعادتها لاحقاً من «استعادة من نسخة احتياطية».', 'البدء من جديد', true))) return startChoice();
    try { await cloud.resetOwnLedger(); toast('بدأت بدفتر جديد فارغ', 'ok'); }
    catch (e) { toast('تعذّر البدء من جديد: ' + e.message, 'bad'); return; }
  } else toast('جارٍ استعادة بياناتك…');
  sync.skipRestoreOffer();
  localStorage.setItem(acct.key('cloud.decided'), '1');
}

/** يمسح قواعد بيانات الحساب ومفاتيحه على هذا الجهاز (دون المساس بحسابات أخرى على نفس الجهاز). */
async function wipeLocal(me) {
  const uid = me.uid, prefix = acct.prefix();
  acct.setLedger(null);
  const own = prefix ? `daily-ledger-${uid}` : 'daily-ledger';
  const names = (await indexedDB.databases?.().catch(() => []) || []).map((d) => d.name)
    .filter((n) => n === own || n.startsWith(`daily-ledger-${uid}-shared-`));
  if (!names.includes(own)) names.push(own);
  await db.close();
  await Promise.all(names.map((n) => new Promise((res) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => res(); })));
  for (const k of Object.keys(localStorage)) {
    // abs.… مفاتيح تطبيق SAAD على نفس الموقع: لا تُمس.
    if (prefix ? k.startsWith(prefix) : !k.startsWith('u.') && !k.startsWith('acct.') && !k.startsWith('abs.')) localStorage.removeItem(k);
  }
  acct.signOut();
}

/** اختيار طريقة الاستعادة: merge | replace | remove (للوارد) | null. */
function restoreMode(extra = []) {
  return new Promise((resolve) => {
    let done = false;
    const opts = [['merge', 'btn primary wide', 'دمج: إضافة الجديد فقط'], ['replace', 'btn danger wide', 'استبدال كل البيانات'], ...extra, ['', 'btn wide', 'إلغاء']];
    sheet(`<div class="dialog"><h3>طريقة الاستعادة</h3>
      <p class="muted"><b>الدمج</b> يُبقي بياناتك الحالية ويضيف العملاء والقيود الجديدة فقط، ويتجاوز المكرر.<br><b>الاستبدال</b> يحذف بياناتك الحالية ويضع النسخة مكانها.</p>
      ${opts.map(([v, cls, l]) => `<button class="${cls}" data-r="${v}">${esc(l)}</button>`).join('')}</div>`, (w, close) => {
      w.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => { done = true; close(); resolve(b.dataset.r || null); });
      w.addEventListener('click', (e) => { if (e.target === w && !done) resolve(null); });
    });
  });
}
/** getJson: دالة تعيد نص النسخة. onDone(mode, result, json): بعد النجاح. */
async function doRestore(getJson, extra = [], onExtra, onDone) {
  const mode = await restoreMode(extra);
  if (!mode) return;
  if (mode !== 'merge' && mode !== 'replace') return onExtra?.(mode);
  if (mode === 'replace' && !(await confirmBox('استبدال كل البيانات الحالية بهذه النسخة؟', 'ستُحفظ نسخة من بياناتك الحالية تلقائياً قبل الاستعادة.', 'استبدال', true))) return;
  try {
    const json = await getJson();
    const r = await sync.restoreJson(json, mode);
    if (onDone) { await onDone(mode, r, json); return; }
    if (mode === 'merge') {
      const parts = [r.clients && `${num(r.clients)} عميل جديد`, r.entries && `${num(r.entries)} قيد جديد`].filter(Boolean);
      toast(parts.length ? `أُضيف ${parts.join(' و')}${r.skipped ? ` · تُجووز ${num(r.skipped)} مكرر` : ''}` : 'لا جديد: كل ما في النسخة موجود لديك', parts.length ? 'ok' : undefined);
    } else toast('تمت الاستعادة', 'ok');
    go('#/');
  } catch (e) { toast('فشلت الاستعادة: ' + (e.message || e), 'bad'); }
}

const actions = {
  newClient: () => clientForm(null),
  addUser: () => userForm(''),
  editUser: (el) => userForm(el.dataset.id),
  switchLedger: (el) => switchLedger(el.dataset.id || ''),
  cloudSync: async () => {
    if (cloud.state.status === 'needsAuth' && navigator.onLine) { try { auth.signIn({ silent: true }); } catch { /* */ } return; }
    await cloud.syncNow();
    if (!shared()) cloud.sharedWithMe().then(render).catch(() => {});
    toast(cloud.STATUS[cloud.state.status][0], cloud.state.status === 'ok' ? 'ok' : '');
  },
  sortMenu: () => {
    const pick = async (v) => { settings.clientSort = v; await render(); window.scrollTo(0, 0); };
    actionMenu([
      ...Object.entries(SORTS).filter(([v]) => v !== 'manual' || hasOrder()).map(([v, l]) => ({ label: `${clientSort() === v ? '✓ ' : ''}${l}`, run: () => pick(v) })),
      ...(can.manage && data.clients.length > 1 ? [{ label: 'نقل العملاء يدوياً…', icon: 'sort', run: () => orderSheet('ترتيب العملاء',
        sortedClients().map((c) => ({ id: c.id, name: c.name })), async (ids) => { await db.setClientOrder(ids); await pick('manual'); }) }] : []),
    ]);
  },
  seg: (el) => { ui[el.dataset.key] = el.dataset.val; render(); if (['filter', 'period'].includes(el.dataset.key)) window.scrollTo(0, 0); },
  newEntry: (el) => entryForm(el.dataset.id ? data.byId.get(el.dataset.id) : null, el.dataset.kind || 'qty'),
  ledgerMenu: () => actionMenu([
    ...(shared() ? [{ label: 'دفتري', icon: 'user', run: () => switchLedger('') }] : []),
    ...cloud.sharedCached().filter((x) => x.id !== shared()?.id).map((x) => ({ label: `دفتر ${x.ownerName || x.ownerEmail}`, icon: 'book', run: () => switchLedger(x.id) })),
  ]),
  pickOn: () => { ui.pick = new Set(); render(); },
  pickOff: () => { ui.pick = null; render(); },
  pickEntry: (el) => { const { id } = el.dataset; if (!ui.pick.delete(id)) ui.pick.add(id); updatePick(); },
  pickAll: () => { const ids = pickRows().map((r) => r.dataset.id); ui.pick = new Set(ui.pick.size === ids.length ? [] : ids); updatePick(); },
  pickCount: () => pickCountForm(),
  pickDelete: () => deletePicked(),
  viewEntry: (el) => { const e = data.entries.find((x) => x.id === el.dataset.id); if (e) entryView(data.byId.get(e.clientId), e); },
  clientEmail: (el) => { const c = data.byId.get(el.dataset.id); if (c) clientEmailForm(c); },
  clientMenu: (el) => {
    const c = data.byId.get(el.dataset.id);
    actionMenu([
      { label: 'تعديل البيانات', icon: 'edit', run: () => clientForm(c) },
      ...(!db.deleteReq(c) ? [{ label: 'طلب حذف العميل', icon: 'trash', danger: true, run: () => requestDelete(c) }] : [
        ...(db.changeLeft(c) === 0 ? [{ label: 'حذف العميل نهائياً', icon: 'trash', danger: true, run: () => deleteClientNow(c) }] : []),
        { label: 'إلغاء طلب الحذف', icon: 'x', run: () => cancelChange(c) },
      ]),
    ]);
  },
  editClient: (el) => clientForm(data.byId.get(el.dataset.id)),
  reqDelete: (el) => deleteClientNow(data.byId.get(el.dataset.id)),
  reqCancel: (el) => cancelChange(data.byId.get(el.dataset.id)),
  shareImage: (el) => shareReportImage(el.dataset.id || '').catch((e) => toast('تعذّر إنشاء الصورة: ' + e.message, 'bad')),
  exportPdf: (el) => busy(el, () => exportPdf(el.dataset.id || '')),
  exportXlsx: (el) => busy(el, () => exportXlsx(el.dataset.id || '')),
  pickBar: (el) => {
    el.parentElement.querySelectorAll('.picked').forEach((x) => x.classList.remove('picked'));
    el.classList.add('picked');
    $('#chartRead').textContent = el.dataset.read;
  },
  demoOn: async () => { const { demoData } = await import('./demo.js'); ui.demo = demoData(); ui.period = 'month'; ui.reportClient = ''; render(); },
  demoOff: () => { ui.demo = null; ui.reportClient = ''; render(); },
  rangePreset: (el) => { rangePreset(el.dataset.val); render(); },
  pinCreate: () => pinSheet('create'),
  pinChange: () => pinSheet('change'),
  pinDisable: () => pinSheet('disable'),
  syncTap: () => {
    if (badgeState()[0] === (cloud.STATUS[cloud.state.status])) { actions.cloudSync(); return; }
    const s = sync.state.status;
    if (s === 'needsAuth') auth.signIn({ silent: true });
    else if (s === 'notLinked') go('#/settings');
    else toast(sync.STATUS[s][0]);
  },
  signIn: () => { try { auth.signIn(); } catch (e) { toast(e.message, 'bad'); } },
  signInSilent: () => auth.signIn({ silent: true }),
  backupNow: async () => {
    await sync.backupNow();
    const s = sync.state.status;
    if (s === 'needsAuth' && navigator.onLine) { try { auth.signIn({ silent: true }); } catch { /* يبقى الزر */ } return; }
    toast(s === 'synced' || s === 'scheduled' ? 'تم النسخ الاحتياطي ✓' : sync.STATUS[s][0], s === 'synced' ? 'ok' : '');
  },
  logout: async () => {
    const warn = sync.state.unsaved ? ' توجد تعديلات لم تُنسخ بعد إلى Drive، وتُنسخ عند دخولك القادم. للأمان اضغط «نسخ احتياطي الآن» قبل الخروج.' : '';
    if (!(await confirmBox('تسجيل الخروج؟', 'تبقى بياناتك محفوظة على هذا الجهاز، وتظهر عند الدخول مرة أخرى.' + warn, 'تسجيل الخروج', true))) return;
    auth.forgetToken();
    cloud.forget();
    acct.signOut();
    location.hash = '#/';
    location.reload();
  },
  deleteAccount: () => deleteAccountFlow(),
  exportJson: async () => {
    const snap = await db.makeSnapshot();
    shareOrDownload(`ANAS-backup-${today()}.json`, JSON.stringify(snap), 'application/json');
  },
  restoreLocal: (el) => doRestore(async () => (await db.listLocalBackups()).find((x) => x.id === el.dataset.id).data),
  restoreCloud: (el) => doRestore(() => sync.cloudJson(el.dataset.id)),
  restoreInbox: (el) => doRestore(() => cloud.inboxData(el.dataset.id), [['remove', 'btn wide danger-text', 'حذف من الوارد']], async () => {
    if (!(await confirmBox('حذف هذه النسخة من الوارد؟', 'لن تتأثر بياناتك.', 'حذف', true))) return;
    try { await cloud.inboxDelete(el.dataset.id); toast('حُذفت', 'ok'); loadInbox(); } catch (e) { toast(cloudErrorText(e), 'bad'); }
  }, async (mode, r, json) => {
    const report = mode === 'merge' ? r : db.snapshotSummary(JSON.parse(json));
    try { await cloud.inboxMarkUsed(el.dataset.id, mode, report); }
    catch (e) { toast('أُضيفت البيانات، لكن تعذّر تحديث السجل: ' + cloudErrorText(e), 'bad'); }
    toast(report.entries || report.clients ? `أُضيف ${num(report.clients)} عميل و${num(report.entries)} قيد · التقرير بالأسفل` : 'لا جديد: كل ما في النسخة موجود لديك', 'ok');
    loadInbox();
    $('#inboxLog')?.scrollIntoView({ behavior: 'smooth' });
  }),
  inboxUsedMenu: (el) => actionMenu([{ label: 'حذف من السجل', icon: 'trash', danger: true, run: async () => {
    if (!(await confirmBox('حذف هذا السجل؟', 'لن تتأثر بياناتك.', 'حذف', true))) return;
    try { await cloud.inboxDelete(el.dataset.id); toast('حُذف', 'ok'); loadInbox(); } catch (e) { toast(cloudErrorText(e), 'bad'); }
  } }]),
  sendBackup: () => sendForm(),
};

const changeActions = {
  reportClient: (el) => { ui.reportClient = el.value; render(); },
  setDay: (el) => { if (el.value) { ui.day = el.value > today() ? today() : el.value; render(); } },
  setRange: (el) => {
    if (!el.value) return;   // مسح الحقل لا يغيّر الفترة
    ui[el.dataset.key] = el.value;
    if (ui.from > ui.to) [ui.from, ui.to] = [ui.to, ui.from];
    render();
  },
  setDigits: (el) => { settings.digits = el.value; render(); },
  setCurrency: (el) => { settings.currency = el.value; render(); },
  setDateFormat: (el) => { settings.dateFormat = el.value; render(); },
  setNotify: (el) => setNotify(el.checked),
  setWeek: (el) => { settings.weekStart = Number(el.value); render(); },
  importFile: async (el) => {
    const f = el.files?.[0]; el.value = '';
    if (!f) return;
    const text = await f.text();
    doRestore(() => text);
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
  if (e.target.id === 'search') { ui.search = e.target.value; renderClientList(); window.scrollTo(0, 0); }
});

// ---------------------------------------------------------------- شاشة الدخول
function vAuth(error = '') {
  document.body.classList.add('auth-mode');
  view.innerHTML = `
  <div class="auth">
    <img class="auth-logo" src="icons/icon-192.png" alt="" width="84" height="84">
    <h1>ANAS</h1>
    <p class="muted">يوميات وحسابات العملاء</p>
    ${sessionStorage.getItem('accountDeleted') ? `<div class="note" style="text-align:start">${icon('trash', 20)}<div class="sm">حُذف حسابك من هذا الجهاز. نسخك باقية في Google Drive والسحابة، وعند دخولك مرة أخرى تختار الاستعادة أو البدء من جديد.</div></div>` : ''}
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
  // «نسيت الرمز»: نجح الدخول بنفس الحساب ← يُلغى الرمز.
  const resetUid = sessionStorage.getItem('pin.reset');
  let pinWasReset = false;
  if (resetUid && redirect) {
    sessionStorage.removeItem('pin.reset');
    if (redirect.ok && acct.current()?.uid === resetUid) { pin.clearPin(); pinWasReset = true; }
  }
  // ربط الدخول بـ Firebase (للمزامنة والمشاركة): جلسة طويلة تتجدد وحدها.
  if (redirect?.ok && cloud.configured() && auth.token) {
    try { await cloud.linkGoogle(auth.token); } catch (e) { console.warn(e); }
  }
  if (redirect?.ok && redirect.newSession) { location.reload(); return; }   // بداية نظيفة لبيانات هذا الحساب

  // لا شيء يُفتح قبل تسجيل الدخول.
  if (!acct.current()) { vAuth(redirect && !redirect.ok ? redirect.error : ''); return; }
  // قفل PIN قبل عرض أي بيانات (عند كل فتح، وبعد ساعة بلا استخدام).
  // العودة من صفحة Google (تجديد الجلسة) داخل نفس الجلسة لا تعيد طلب الرمز.
  pin.init(pinForgot, { fresh: !redirect });
  if (pinWasReset) toast('أُلغي رمز PIN — يمكنك إنشاء رمز جديد من الإعدادات', 'ok');
  if (redirect && !redirect.ok && redirect.error) toast(redirect.error, 'bad');
  if (redirect?.ok && redirect.noDrive) toast('لم تُمنح صلاحية Google Drive، فالنسخ الاحتياطي متوقف', 'bad');
  // النسخ الاحتياطي على Drive لدفتري فقط؛ الدفتر المشترك نسخه عند مالكه.
  if (!shared()) {
    if (redirect?.ok && redirect.firstLink) sync.accountDidChange();
    sync.start();
    sync.subscribe(updateSyncBadges);
  }
  cloud.subscribe(updateSyncBadges);
  if (!shared()) await startChoice();
  cloud.start({
    revoked: (msg) => { acct.setLedger(null); toast(msg, 'bad'); setTimeout(() => { location.hash = '#/'; location.reload(); }, 2500); },
    roleChanged: () => render(),
    statementsChanged: () => render(),
    editRejected: () => toast('لم يقبل الخادم التعديل، وعادت البيانات كما كانت', 'bad'),
  });
  if (cloud.configured() && navigator.onLine) cloud.sharedWithMe().then(() => { if (route().name === 'home' || route().name === 'settings') render(); }).catch(() => {});
  db.onChange(() => render());
  db.onIncoming((list) => { notifyIncoming(list).catch(() => {}); });
  if (can.manage) db.ensureNumbers().catch(() => {});   // ترقيم القيود القديمة مرة واحدة
  window.addEventListener('hashchange', render);
  window.addEventListener('online', updateSyncBadges);
  window.addEventListener('offline', updateSyncBadges);
  await render();
  if (shared()) return;
  await sync.reconcile();

  // جلسة Google منتهية (تدوم ساعة) وهناك ما ينتظر الرفع: تجديد صامت مرة واحدة لكل فتح.
  if (auth.linked && !auth.token && navigator.onLine && sync.state.status === 'needsAuth' && !sessionStorage.getItem('auth.triedSilent')) {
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
