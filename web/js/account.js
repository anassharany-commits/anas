// حساب المستخدم = حساب Google الذي سجّل به الدخول.
// إنشاء الحساب واستعادة كلمة المرور يتولاهما Google نفسه.
// بيانات كل حساب منفصلة على الجهاز (قاعدة بيانات ومفاتيح ونسخ Drive خاصة به).

const SESSION = 'acct.session';   // {uid, email, name}
const OWNER = 'acct.owner';       // أول حساب دخل على هذا الجهاز: يستخدم المفاتيح بلا بادئة

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };

export const current = () => read(SESSION, null);

/** يبدأ جلسة لحساب Google (sub = معرّفه الثابت). */
export function begin({ sub, email, name }) {
  const s = { uid: String(sub), email: String(email || '').toLowerCase(), name: name || '' };
  if (!localStorage.getItem(OWNER)) localStorage.setItem(OWNER, s.uid);
  localStorage.setItem(SESSION, JSON.stringify(s));
  return s;
}

export function signOut() { localStorage.removeItem(SESSION); }

/** بادئة مفاتيح التخزين للحساب الحالي ('' لأول حساب على الجهاز). */
export function prefix() {
  const s = current();
  if (!s || s.uid === localStorage.getItem(OWNER)) return '';
  return `u.${s.uid}.`;
}
export const key = (k) => prefix() + k;
export const dbName = () => {
  const l = ledger();
  if (l) return `daily-ledger-${current().uid}-shared-${l.id}`;   // دفتر مشترك: قاعدة منفصلة على الجهاز
  return prefix() ? `daily-ledger-${current().uid}` : 'daily-ledger';
};
/** بادئة ملفات Drive (احتياط إن تشارك حسابان نفس مساحة Drive). */
export const filePrefix = () => (prefix() ? `u-${current().uid}-` : '');

// ---- الدفاتر المشتركة والصلاحيات ----
// الدفتر النشط: null = دفتري (أنا المالك)، أو {id, role, perms, ownerName, ownerEmail} لدفتر شاركه معي غيري.
// الصلاحيات مربعات يمكن الجمع بينها (perms)، و role مشتق منها لقواعد الخادم:
//   entry = يستطيع الإضافة (قيد أو سند) · viewer = قراءة فقط · reports = قديم (تقارير فقط).
export const ROLES = { owner: 'المالك' };
export const CAPS = {
  view: ['عرض العملاء والقيود', 'يرى العملاء وكل قيودهم وسنداتهم. بدونها يرى من يضيف بيانات آخر 30 يوماً فقط.'],
  qty: ['إضافة قيد (كمية)', 'يسجّل قيوداً جديدة بالكمية، ويعدّل ما سجّله بنفسه.'],
  receipt: ['إضافة سند صرف (مبلغ)', 'يسجّل سندات الصرف (المبالغ المسلّمة للعميل)، ويعدّل ما سجّله بنفسه.'],
  addClient: ['إضافة عميل', 'يضيف عملاء جدداً، دون حذفهم.'],
  editClient: ['تعديل بيانات العملاء', 'يعدّل اسم أي عميل وملاحظاته فوراً، دون حذفه.'],
  reports: ['عرض التقارير ومشاركتها', 'يرى التقارير اليومية والأسبوعية والشهرية ويشاركها.'],
};
export const ledger = () => read(key('ledger.active'), null);
export function setLedger(l) {
  if (l) localStorage.setItem(key('ledger.active'), JSON.stringify(l));
  else localStorage.removeItem(key('ledger.active'));
}
export const role = () => ledger()?.role || 'owner';
const owner = () => role() === 'owner';
export const can = {
  /** صفحة العملاء: للعرض أو لاختيار العميل عند الإضافة. */
  get clients() { return owner() || perms().view || perms().kinds.length > 0 || perms().addClient || perms().editClient; },
  /** رؤية كل القيود والسندات. من يضيف فقط (بلا «عرض») يرى آخر 30 يوماً (انظر viewSince). */
  get viewEntries() { return owner() || perms().view; },
  /** إضافة عميل جديد (المالك، أو مستخدم مُنح الصلاحية). الحذف للمالك وحده. */
  get addClient() { return owner() || (role() === 'entry' && perms().addClient); },
  /** تعديل اسم العميل وملاحظاته (المالك، أو مستخدم مُنح الصلاحية). */
  get editClient() { return owner() || (role() === 'entry' && perms().editClient); },
  get reports() { return owner() || perms().reports; },
  get addEntry() { return owner() || (role() === 'entry' && perms().kinds.length > 0); },
  /** إضافة نوع معيّن: qty (قيد كمية) أو receipt (سند صرف). «له» القديم (credit) يتبع صلاحية السندات. */
  addKind(kind) { return this.addEntry && perms().kinds.includes(kind === 'credit' ? 'receipt' : kind); },
  /** تعديل قيد أو سند: المالك كل القيود، والمستخدم المضاف ما سجّله بنفسه من الأنواع المسموحة له. */
  editEntry(e, kind) { return owner() || (this.addKind(kind) && !!e.by && e.by === current()?.email); },
  /** حذف العملاء وترتيبهم وبريدهم، وحذف القيود، والنسخ الاحتياطي والاستعادة، وإدارة المستخدمين: للمالك وحده. */
  get manage() { return owner(); },
};

// ---- صلاحيات المستخدم المضاف (يحددها المالك لكل مستخدم) ----
export const KINDS = { qty: 'قيد', receipt: 'سند صرف' };
/**
 * view/reports: عرض العملاء والقيود / التقارير. kinds: ما يضيفه (qty، receipt).
 * back/fwd: الأيام المسموحة قبل اليوم وبعده (-1 = أي تاريخ). limit: الحد اليومي لكل نوع للعميل الواحد (-1 = مفتوح).
 */
export const DEFAULT_PERMS = { view: true, reports: false, addClient: false, editClient: false, kinds: ['qty', 'receipt'], back: 1, fwd: 1, limit: 5 };
const OWNER_PERMS = { view: true, reports: true, addClient: true, editClient: true, kinds: ['qty', 'receipt'], back: -1, fwd: -1, limit: -1 };
/** من يضيف دون صلاحية «العرض» يرى بيانات آخر هذا العدد من الأيام فقط. */
export const RECENT_DAYS = 30;
/** أقدم تاريخ يراه المستخدم في صفحات العملاء (null = كل شيء). */
export function viewSince() {
  if (can.viewEntries) return null;
  const d = new Date(); d.setDate(d.getDate() - (RECENT_DAYS - 1));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}   // المدير: كل شيء مفتوح
/** يوحّد الصلاحيات، ويفهم المستخدمين المضافين قبل نظام المربعات (role فقط). */
export function normPerms(p, r = 'entry') {
  const n = (v, d) => (Number.isInteger(v) && v >= -1 ? v : d);
  const kinds = r !== 'entry' ? [] : Array.isArray(p?.kinds) ? p.kinds.filter((k) => k in KINDS) : DEFAULT_PERMS.kinds;
  const limit = n(p?.limit, DEFAULT_PERMS.limit);
  return {
    view: typeof p?.view === 'boolean' ? p.view : r !== 'reports',
    reports: typeof p?.reports === 'boolean' ? p.reports : r !== 'entry',
    addClient: r === 'entry' && p?.addClient === true,
    editClient: r === 'entry' && p?.editClient === true,
    kinds, back: n(p?.back, DEFAULT_PERMS.back), fwd: n(p?.fwd, DEFAULT_PERMS.fwd), limit: limit === 0 ? 1 : limit,
  };
}
/** role لقواعد الخادم: entry إن كان يضيف أو يعدّل شيئاً، وإلا viewer. */
export const roleFor = (p) => (p.kinds.length || p.addClient || p.editClient ? 'entry' : 'viewer');
export const perms = () => (owner() ? OWNER_PERMS : normPerms(ledger()?.perms, role()));
/** وصف الصلاحيات المختارة. */
export function capsText(p) {
  const on = [p.view && 'view', ...p.kinds, p.addClient && 'addClient', p.editClient && 'editClient', p.reports && 'reports'].filter(Boolean);
  if (on.length === Object.keys(CAPS).length) return 'كل الصلاحيات';
  return on.map((k) => CAPS[k][0]).join(' · ') || 'بلا صلاحيات';
}
