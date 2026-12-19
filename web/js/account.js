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
// الدفتر النشط: null = دفتري (أنا المالك)، أو {id, role, ownerName, ownerEmail} لدفتر شاركه معي غيري.
export const ROLES = {
  owner: 'المالك',
  viewer: 'مُطّلع (قراءة فقط)',
  entry: 'مُدخل قيود',
  reports: 'التقارير فقط',
};
export const ROLE_HINTS = {
  viewer: 'يرى العملاء والقيود والتقارير فقط، ولا يضيف ولا يحذف شيئاً.',
  entry: 'يرى العملاء ويضيف قيوداً أو سندات استلام جديدة حسب ما تحدده له (النوع والتاريخ والعدد اليومي). لا يحذف، ولا يضيف عملاء، ولا يرى التقارير.',
  reports: 'يرى التقارير ويشاركها فقط، ولا يرى صفحة العملاء والقيود.',
};
export const ledger = () => read(key('ledger.active'), null);
export function setLedger(l) {
  if (l) localStorage.setItem(key('ledger.active'), JSON.stringify(l));
  else localStorage.removeItem(key('ledger.active'));
}
export const role = () => ledger()?.role || 'owner';
export const can = {
  get clients() { return role() !== 'reports'; },
  get reports() { return role() !== 'entry'; },
  get addEntry() { return ['owner', 'entry'].includes(role()); },
  /** إضافة نوع معيّن: qty (قيد كمية) أو receipt (سند استلام). */
  addKind(kind) { return this.addEntry && perms().kinds.includes(kind); },
  /** إضافة العملاء وتعديلهم وحذفهم، وحذف القيود، والنسخ الاحتياطي والاستعادة، وإدارة المستخدمين. */
  get manage() { return role() === 'owner'; },
};

// ---- صلاحيات الإدخال لمُدخل القيود (يحددها المالك لكل مستخدم) ----
export const KINDS = { qty: 'قيد', receipt: 'سند استلام' };
/** back/fwd: عدد الأيام المسموحة قبل اليوم وبعده (-1 = أي تاريخ). limit: الحد اليومي لكل نوع للعميل الواحد (-1 = مفتوح). */
export const DEFAULT_PERMS = { kinds: ['qty', 'receipt'], back: 1, fwd: 1, limit: 5 };
const OWNER_PERMS = { kinds: ['qty', 'receipt'], back: -1, fwd: -1, limit: -1 };   // المدير: كل شيء مفتوح
export function normPerms(p) {
  const n = (v, d) => (Number.isInteger(v) && v >= -1 ? v : d);
  const kinds = Array.isArray(p?.kinds) ? p.kinds.filter((k) => k in KINDS) : DEFAULT_PERMS.kinds;
  return { kinds, back: n(p?.back, DEFAULT_PERMS.back), fwd: n(p?.fwd, DEFAULT_PERMS.fwd),
    limit: n(p?.limit, DEFAULT_PERMS.limit) === 0 ? 1 : n(p?.limit, DEFAULT_PERMS.limit) };
}
export const perms = () => (role() === 'owner' ? OWNER_PERMS : normPerms(ledger()?.perms));
