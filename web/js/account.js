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
export const dbName = () => (prefix() ? `daily-ledger-${current().uid}` : 'daily-ledger');
/** بادئة ملفات Drive (احتياط إن تشارك حسابان نفس مساحة Drive). */
export const filePrefix = () => (prefix() ? `u-${current().uid}-` : '');
