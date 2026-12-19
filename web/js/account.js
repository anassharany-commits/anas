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
  view: ['عرض العملاء والقيود', 'يرى العملاء وكل قيودهم وسنداتهم.'],
  qty: ['إضافة قيد (كمية)', 'يسجّل قيوداً جديدة بالكمية.'],
  receipt: ['إضافة سند استلام (مبلغ)', 'يسجّل سندات استلام جديدة بالمبلغ.'],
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
  get clients() { return owner() || perms().view || perms().kinds.length > 0; },
  /** رؤية القيود والسندات والمجاميع داخل صفحة العميل. */
  get viewEntries() { return owner() || perms().view; },
  get reports() { return owner() || perms().reports; },
  get addEntry() { return owner() || (role() === 'entry' && perms().kinds.length > 0); },
  /** إضافة نوع معيّن: qty (قيد كمية) أو receipt (سند استلام). */
  addKind(kind) { return this.addEntry && perms().kinds.includes(kind); },
  /** إضافة العملاء وتعديلهم وحذفهم، وحذف القيود، والنسخ الاحتياطي والاستعادة، وإدارة المستخدمين: للمالك وحده. */
  get manage() { return owner(); },
};

// ---- صلاحيات المستخدم المضاف (يحددها المالك لكل مستخدم) ----
export const KINDS = { qty: 'قيد', receipt: 'سند استلام' };
/**
 * view/reports: عرض العملاء والقيود / التقارير. kinds: ما يضيفه (qty، receipt).
 * back/fwd: الأيام المسموحة قبل اليوم وبعده (-1 = أي تاريخ). limit: الحد اليومي لكل نوع للعميل الواحد (-1 = مفتوح).
 */
export const DEFAULT_PERMS = { view: true, reports: false, kinds: ['qty', 'receipt'], back: 1, fwd: 1, limit: 5 };
const OWNER_PERMS = { view: true, reports: true, kinds: ['qty', 'receipt'], back: -1, fwd: -1, limit: -1 };   // المدير: كل شيء مفتوح
/** يوحّد الصلاحيات، ويفهم المستخدمين المضافين قبل نظام المربعات (role فقط). */
export function normPerms(p, r = 'entry') {
  const n = (v, d) => (Number.isInteger(v) && v >= -1 ? v : d);
  const kinds = r !== 'entry' ? [] : Array.isArray(p?.kinds) ? p.kinds.filter((k) => k in KINDS) : DEFAULT_PERMS.kinds;
  const limit = n(p?.limit, DEFAULT_PERMS.limit);
  return {
    view: typeof p?.view === 'boolean' ? p.view : r !== 'reports',
    reports: typeof p?.reports === 'boolean' ? p.reports : r !== 'entry',
    kinds, back: n(p?.back, DEFAULT_PERMS.back), fwd: n(p?.fwd, DEFAULT_PERMS.fwd), limit: limit === 0 ? 1 : limit,
  };
}
/** role لقواعد الخادم: entry إن كان يضيف شيئاً، وإلا viewer. */
export const roleFor = (p) => (p.kinds.length ? 'entry' : 'viewer');
export const perms = () => (owner() ? OWNER_PERMS : normPerms(ledger()?.perms, role()));
/** وصف الصلاحيات المختارة. */
export function capsText(p) {
  const on = [p.view && 'view', ...p.kinds, p.reports && 'reports'].filter(Boolean);
  if (on.length === 4) return 'كل الصلاحيات';
  return on.map((k) => CAPS[k][0]).join(' · ') || 'بلا صلاحيات';
}
