// المزامنة السحابية والمشاركة: Firebase Authentication + Firestore (واجهة REST، بلا مكتبات).
//
// - الجهاز يبقى المصدر الأول: كل تعديل يُحفظ محلياً فوراً (IndexedDB) ويُضاف إلى «صندوق الإرسال»،
//   ثم يُرفع إلى Firestore عند توفر الإنترنت. والتعديلات من الأجهزة الأخرى تُسحب كل دقيقة.
// - كل حساب له دفتر في Firestore: ledgers/{uid}، وفيه clients وentries وdeleted.
// - المالك يضيف مستخدمين بالبريد وصلاحية (viewer | entry | reports) في ledgers/{uid}.members،
//   ويُكتب في access/{email} حتى يعرف المستخدم المضاف أي دفاتر شاركها معه غيره.
// - الصلاحيات تفرضها قواعد Firestore على الخادم (ملف firestore.rules)، لا الواجهة فقط.
import { CONFIG } from './config.js';
import * as acct from './account.js';
import { auth } from './drive.js';
import * as db from './db.js';
import { settings, sha256 } from './util.js';

const KEY = CONFIG.firebaseApiKey;
const DOCS = `projects/${CONFIG.firebaseProjectId}/databases/(default)/documents`;
const FS = `https://firestore.googleapis.com/v1/${DOCS}`;
const PAGE = 300;
const OVERLAP = 60_000;   // نعيد سحب آخر دقيقة احتياطاً لترتيب الوصول على الخادم

export const configured = () => !!KEY && !KEY.startsWith('YOUR_') && !!CONFIG.firebaseProjectId;

const lsGet = (n) => localStorage.getItem(acct.key(n));
const lsSet = (n, v) => (v == null ? localStorage.removeItem(acct.key(n)) : localStorage.setItem(acct.key(n), String(v)));
const norm = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(norm(e));

export class CloudError extends Error {
  constructor(status, message, code = '') { super(message); this.status = status; this.code = code; }
}

// ---------------------------------------------------------------- الحالة
const subs = new Set();
export const state = { status: 'idle', message: '' };   // idle | syncing | ok | offline | needsAuth | denied | error
export const STATUS = {
  idle: ['المزامنة جاهزة', 'cloud-check', 'accent', ''],
  syncing: ['جارٍ المزامنة…', 'refresh', 'accent', 'مزامنة…'],
  ok: ['البيانات متزامنة', 'cloud-check', 'success', ''],
  offline: ['بانتظار الاتصال — التعديلات محفوظة على الجهاز', 'cloud-off', 'warning', 'دون اتصال'],
  needsAuth: ['انتهت الجلسة — اضغط للمزامنة', 'cloud-lock', 'warning', 'اضغط للمزامنة'],
  denied: ['لا تملك صلاحية على هذا الدفتر', 'user-exclamation', 'danger', 'بلا صلاحية'],
  rejected: ['بعض ما أضفته لم يُرفع — صلاحيتك لا تسمح به', 'user-exclamation', 'warning', 'لم يُرفع'],
  error: ['تعذّرت المزامنة — البيانات آمنة على الجهاز', 'cloud-x', 'danger', 'فشل المزامنة'],
};
export const subscribe = (fn) => subs.add(fn);
function setState(s, message = '') { state.status = s; state.message = message; subs.forEach((f) => f()); }
export const lastSync = () => Number(lsGet('cloud.last')) || 0;
export const pending = () => db.outboxCount();

// ---------------------------------------------------------------- الدخول إلى Firebase بحساب Google
export const uid = () => lsGet('fb.uid');

/** بعد العودة من Google: رمز Google يُستبدل بجلسة Firebase طويلة (تتجدد وحدها). */
export async function linkGoogle(accessToken) {
  if (!configured()) return;
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postBody: `access_token=${accessToken}&providerId=google.com`, requestUri: location.origin, returnSecureToken: true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = String(j.error?.message || r.status);
    const err = new CloudError(r.status, linkErrorText(m), /INVALID_IDP|TOKEN_EXPIRED|INVALID_ID_TOKEN/.test(m) ? 'auth' : 'setup');
    lsSet('fb.linkError', err.message);
    throw err;
  }
  lsSet('fb.linkError', null);
  saveTokens(j.idToken, j.refreshToken, j.expiresIn, j.localId);
}
/** ترجمة أخطاء ربط Firebase إلى ما يجب إصلاحه. */
function linkErrorText(m) {
  if (/API key not valid|API_KEY_INVALID/i.test(m)) return 'مفتاح Firebase (Web API Key) في التطبيق غير صحيح.';
  if (/CONFIGURATION_NOT_FOUND/.test(m)) return 'خدمة Authentication غير مفعّلة في Firebase.';
  if (/OPERATION_NOT_ALLOWED/.test(m)) return 'الدخول بـ Google غير مفعّل في Firebase ← Authentication ← Sign-in method.';
  if (/blocked|referer|PERMISSION_DENIED/i.test(m)) return 'مفتاح Firebase مقيّد ولا يسمح بهذا الموقع أو بخدمة Identity Toolkit.';
  if (/INVALID_IDP|TOKEN_EXPIRED|INVALID_ID_TOKEN/.test(m)) return 'انتهت جلسة Google — سجّل الخروج ثم الدخول مرة أخرى.';
  return 'تعذّر الربط مع Firebase: ' + m;
}
export const linkError = () => lsGet('fb.linkError');
/** يتأكد من وجود جلسة Firebase، ويحاول الربط فوراً إن أمكن. يرمي خطأً واضحاً عند الفشل. */
export async function ensureLinked() {
  if (!configured()) throw new CloudError(0, 'إعداد Firebase غير مكتمل في التطبيق.', 'setup');
  if (uid() && lsGet('fb.refresh')) return;
  if (!auth.token) throw new CloudError(401, linkError() || 'سجّل الخروج ثم الدخول مرة أخرى لتفعيل الإرسال.', 'auth');
  try { await linkGoogle(auth.token); }
  catch (e) { if (e instanceof CloudError) throw e; throw new CloudError(0, 'لا يوجد اتصال بالإنترنت.', 'offline'); }
}
function saveTokens(id, refresh, expiresIn, user) {
  lsSet('fb.id', id); lsSet('fb.refresh', refresh);
  lsSet('fb.exp', Date.now() + Number(expiresIn || 3600) * 1000);
  if (user) lsSet('fb.uid', user);
}
export function forget() { ['fb.id', 'fb.refresh', 'fb.exp'].forEach((n) => lsSet(n, null)); }

async function idToken() {
  if (lsGet('fb.id') && Date.now() < Number(lsGet('fb.exp')) - 60_000) return lsGet('fb.id');
  const refresh = lsGet('fb.refresh');
  if (!refresh) {
    if (auth.token) { await linkGoogle(auth.token); return lsGet('fb.id'); }
    throw new CloudError(401, 'انتهت الجلسة', 'auth');
  }
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 400) lsSet('fb.refresh', null);   // جلسة ملغاة: تحتاج دخولاً جديداً
    throw new CloudError(r.status, 'انتهت الجلسة', 'auth');
  }
  saveTokens(j.id_token, j.refresh_token, j.expires_in, j.user_id);
  return j.id_token;
}

// ---------------------------------------------------------------- Firestore REST
const MSG = {
  PERMISSION_DENIED: 'لا تملك صلاحية لهذه العملية.',
  NOT_FOUND: 'قاعدة بيانات Firestore غير موجودة بعد.',
  UNAUTHENTICATED: 'انتهت الجلسة',
};
async function call(path, body, method = body ? 'POST' : 'GET') {
  const token = await idToken();
  let r;
  try {
    r = await fetch(FS + path, {
      method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new CloudError(0, 'لا يوجد اتصال بالإنترنت.', 'offline'); }
  if (r.status === 404 && method === 'GET') return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = (Array.isArray(j) ? j[0] : j)?.error?.status || '';
    if (r.status === 401) { lsSet('fb.id', null); throw new CloudError(401, MSG.UNAUTHENTICATED, 'auth'); }
    throw new CloudError(r.status, MSG[code] || `Firestore: ${code || r.status}`, code);
  }
  return j;
}
const commit = (writes) => call(':commit', { writes });

const enc = (v) => (v === null || v === undefined ? { nullValue: null }
  : typeof v === 'boolean' ? { booleanValue: v }
  : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : typeof v === 'string' ? { stringValue: v }
  : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } }
  : { mapValue: { fields: encFields(v) } });
const encFields = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, enc(v)]));
const dec = (v) => ('stringValue' in v ? v.stringValue
  : 'integerValue' in v ? Number(v.integerValue)
  : 'doubleValue' in v ? v.doubleValue
  : 'booleanValue' in v ? v.booleanValue
  : 'timestampValue' in v ? v.timestampValue
  : 'mapValue' in v ? decFields(v.mapValue.fields || {})
  : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : null);
const decFields = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, dec(v)]));
const docData = (d) => (d ? { id: d.name.split('/').pop(), ...decFields(d.fields || {}) } : null);
const fieldPath = (...parts) => parts.map((p) => '`' + String(p).replace(/[`\\]/g, '\\$&') + '`').join('.');

/** الدفتر الحالي: المشترك النشط، أو دفتري. */
export const ledgerId = () => acct.ledger()?.id || uid();

// ---------------------------------------------------------------- الرفع والسحب
const toWrite = (L, { col, id, rec }, precondition) => ({
  update: { name: `${DOCS}/ledgers/${L}/${col}/${id}`, fields: encFields(rec ? stripLocal(rec) : { removed: true }) },
  updateTransforms: [{ fieldPath: 'syncAt', setToServerValue: 'REQUEST_TIME' }],
  ...(precondition ? { currentDocument: precondition } : {}),
});
const EDIT_FIELDS = ['date', 'qty', 'amount', 'note', 'updatedAt', 'edits'];   // ما تسمح قواعد الخادم للمستخدم بتعديله
const CLIENT_EDIT_FIELDS = ['name', 'notes', 'updatedAt'];
const stripLocal = ({ id, ...rest }) => rest;

// ما رفضه الخادم من إضافات المستخدم المضاف (تغيّرت صلاحيته): يبقى على جهازه، ولا يوقف رفع غيره،
// ويُعاد إرساله إن تغيّرت الصلاحيات.
const rejected = () => { try { return JSON.parse(lsGet('cloud.rejected')) || []; } catch { return []; } };
const setRejected = (list) => lsSet('cloud.rejected', list.length ? JSON.stringify(list) : null);

async function push(L) {
  const shared = !!acct.ledger();
  for (let guard = 0; guard < 50; guard++) {
    const items = await db.outboxTake(200);
    if (!items.length) return;
    if (!shared) {
      await commit(items.map((it) => toWrite(L, it)));
      await db.outboxDone(items);
      continue;
    }
    // المستخدم المضاف: يرفع الجديد (القيود، والعملاء إن كان مسموحاً له) مرة واحدة، وتعديلات ما سجّله بنفسه، وبيانات العملاء إن سُمح له.
    const rej = rejected();
    const reject = (it) => { if (!rej.some((r) => r.col === it.col && r.id === it.id)) rej.push({ col: it.col, id: it.id }); };
    for (const it of items) {
      const isNew = it.rec && (it.col === 'entries' || it.col === 'clients');
      const clientRejected = it.col === 'entries' && rej.some((r) => r.col === 'clients' && r.id === it.rec?.clientId);
      // قيد معدّل أو عميل موجود على الخادم: تُرفع حقول التعديل فقط. وإن رُفض التعديل تعود نسخة الخادم إلى الجهاز.
      const isClient = it.col === 'clients';
      const server = isNew && (isClient || it.rec.edits?.length) ? await call(`/ledgers/${L}/${it.col}/${it.id}`) : null;
      const allowed = isNew && !clientRejected
        && (!isClient ? acct.can.addKind(db.kindOf(it.rec)) : server ? acct.can.editClient : acct.can.addClient);
      if (server) {
        const old = docData(server);
        // عميل رُفع سابقاً وانقطع الرد: لا فرق بينه وبين الخادم
        let ok = isClient && !old.removed && old.name === it.rec.name && (old.notes || '') === (it.rec.notes || '');
        if (allowed && !ok) {
          const fields = isClient ? CLIENT_EDIT_FIELDS : EDIT_FIELDS;
          const rec = Object.fromEntries(fields.map((k) => [k, it.rec[k]]));
          try { await commit([{ ...toWrite(L, { ...it, rec }, { exists: true }), updateMask: { fieldPaths: fields } }]); ok = true; }
          catch (e) { if (!['FAILED_PRECONDITION', 'NOT_FOUND', 'PERMISSION_DENIED'].includes(e.code)) { setRejected(rej); throw e; } }
        }
        await db.outboxDone([it]);
        if (!ok) { await db.applyRemote(it.col, [old]); onEditRejected?.(); }
        continue;
      }
      if (isNew && !allowed) reject(it);
      else if (allowed) {
        try {
          await commit([toWrite(L, it, { exists: false })]);
          const i = rej.findIndex((r) => r.col === it.col && r.id === it.id);   // رُفض سابقاً ثم قُبل بعد تعديله
          if (i >= 0) rej.splice(i, 1);
        }
        catch (e) {
          if (!['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'PERMISSION_DENIED'].includes(e.code)) { setRejected(rej); throw e; }
          // ربما رُفع سابقاً وانقطع الرد: إن كان موجوداً فقد تم. وإلا فالخادم رفضه.
          const exists = await call(`/ledgers/${L}/${it.col}/${it.id}`).catch(() => null);
          if (!exists) reject(it);
        }
      }
      await db.outboxDone([it]);
    }
    setRejected(rej);
  }
}

async function pull(L) {
  for (const col of ['clients', 'entries', 'deleted']) {
    const ck = `cloud.cur.${L}.${col}`;
    const cur = Number(lsGet(ck)) || 0;
    const from = new Date(Math.max(0, cur - OVERLAP)).toISOString();
    let max = cur, after = null;
    // الصفحة التالية تبدأ بعد آخر مستند بالضبط (الوقت ثم الاسم)، فلا تتكرر الصفحة نفسها
    // حتى لو رُفع أكثر من PAGE سجل في اللحظة نفسها.
    for (let guard = 0; guard < 2000; guard++) {
      const res = await call(`/ledgers/${L}:runQuery`, { structuredQuery: {
        from: [{ collectionId: col }],
        where: { fieldFilter: { field: { fieldPath: 'syncAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: from } } },
        orderBy: [{ field: { fieldPath: 'syncAt' }, direction: 'ASCENDING' }, { field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        ...(after ? { startAt: { values: after, before: false } } : {}),
        limit: PAGE,
      } });
      const raw = (res || []).filter((x) => x.document).map((x) => x.document);
      const docs = raw.map(docData);
      if (docs.length) await db.applyRemote(col, docs);
      const last = raw[raw.length - 1];
      if (last) {
        after = [last.fields.syncAt, { referenceValue: last.name }];
        max = Math.max(max, Date.parse(docs[docs.length - 1].syncAt) || 0);
      }
      if (raw.length < PAGE) break;
    }
    if (max > cur) lsSet(ck, max);
  }
}

/** دفتري: يُنشأ مستند الدفتر في Firestore أول مرة. */
async function ensureOwnLedger() {
  const L = uid();
  if (lsGet('cloud.ledgerOk') === L) return;
  const me = acct.current();
  const doc = await call(`/ledgers/${L}`);
  if (!doc) await commit([{ update: { name: `${DOCS}/ledgers/${L}`, fields: encFields({ ownerEmail: me.email, ownerName: me.name, members: {} }) }, currentDocument: { exists: false } }]);
  lsSet('cloud.ledgerOk', L);
}

/** دفتر مشترك: التحقق أن صلاحيتي ما زالت قائمة، وتحديثها إن غيّرها المالك. */
async function checkMembership() {
  const l = acct.ledger();
  const doc = docData(await call(`/ledgers/${l.id}`).catch((e) => { if (e.code === 'PERMISSION_DENIED') return null; throw e; }));
  const email = acct.current().email;
  const role = doc?.members?.[email];
  if (!role) throw new CloudError(403, 'أُلغيت صلاحيتك على هذا الدفتر.', 'revoked');
  const perms = acct.normPerms(doc.perms?.[email], role);
  if (role !== l.role || doc.ownerName !== l.ownerName || JSON.stringify(perms) !== JSON.stringify(l.perms)) {
    acct.setLedger({ ...l, role, perms, ownerName: doc.ownerName || l.ownerName });
    // الصلاحيات تغيّرت: نعيد محاولة ما رُفض سابقاً (العملاء أولاً ثم قيودهم).
    const rej = rejected();
    if (rej.length) { setRejected([]); await db.outboxRequeue([...rej].sort((a, b) => (a.col === 'clients' ? -1 : 1) - (b.col === 'clients' ? -1 : 1))); }
    onRoleChange?.();
  }
}

// ---------------------------------------------------------------- المنسّق
let running = false, again = false, timer = null, onRevoked = null, onRoleChange = null, onEditRejected = null, onStatements = null;

export async function syncNow() {
  if (!configured() || !acct.current()) return;
  if (running) { again = true; return; }
  if (!navigator.onLine) { setState('offline'); return; }
  running = true;
  setState('syncing');
  try {
    await idToken();
    const L = ledgerId();
    if (acct.ledger()) await checkMembership(); else await ensureOwnLedger();
    await push(L);
    await pull(L);
    if (!acct.ledger() && await db.ensureNumbers()) await push(L);   // ترقيم ما وصل من المستخدمين المضافين
    if (!acct.ledger()) {   // كشوف العملاء: فشلها لا يوقف المزامنة
      try { await publishStatements(); lsSet('portal.error', null); }
      catch (e) { if (e.code !== 'offline') lsSet('portal.error', e.message); }
    }
    await fetchStatements().catch(() => {});
    lsSet('cloud.last', Date.now());
    const rej = acct.ledger() ? rejected().length : 0;
    setState(rej ? 'rejected' : 'ok', rej ? `${rej} لم يُرفع إلى صاحب الدفتر. اطلب منه إعادة الصلاحية، ويُرفع تلقائياً بعدها.` : '');
  } catch (e) {
    if (e.code === 'revoked') { setState('denied', e.message); onRevoked?.(e.message); }
    else setState(e.code === 'auth' ? 'needsAuth' : e.code === 'offline' || !navigator.onLine ? 'offline' : e.code === 'PERMISSION_DENIED' ? 'denied' : 'error', e.message);
  } finally {
    running = false;
    if (again) { again = false; schedule(1000); }
  }
}
export function schedule(ms = 1500) { clearTimeout(timer); timer = setTimeout(syncNow, ms); }

export function start({ revoked, roleChanged, editRejected, statementsChanged } = {}) {
  if (!configured()) return;
  onRevoked = revoked; onRoleChange = roleChanged; onEditRejected = editRejected; onStatements = statementsChanged;
  db.onChange((remote) => { if (!remote) { lsSet('portal.state', null); schedule(); } });
  setInterval(() => { if (document.visibilityState === 'visible' || settings.notify) syncNow(); }, 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(300); });
  window.addEventListener('online', () => schedule(300));
  window.addEventListener('offline', () => setState('offline'));
  syncNow();
}

// ---------------------------------------------------------------- المستخدمون (للمالك)
/** {بريد: {role, perms}} */
export async function members() {
  await idToken();
  const d = docData(await call(`/ledgers/${uid()}`)) || {};
  return Object.fromEntries(Object.entries(d.members || {}).map(([e, role]) => [e, { role, perms: acct.normPerms(d.perms?.[e], role) }]));
}

/** إضافة مستخدم أو تغيير صلاحيته (role) وصلاحيات الإدخال (perms)، أو إزالته (role = null). */
export async function setMember(email, role, perms) {
  email = norm(email);
  if (!validEmail(email)) throw new Error('البريد الإلكتروني غير صحيح.');
  const me = acct.current();
  if (email === me.email) throw new Error('هذا بريدك أنت (المالك).');
  if (role && !['viewer', 'entry'].includes(role)) throw new Error('صلاحية غير معروفة.');
  if (!navigator.onLine) throw new Error('إدارة المستخدمين تحتاج اتصالاً بالإنترنت.');
  await idToken();
  await ensureOwnLedger();
  const L = uid();
  const info = { role, ownerName: me.name, ownerEmail: me.email };
  await commit([
    { update: { name: `${DOCS}/ledgers/${L}`, fields: encFields({
      members: role ? { [email]: role } : {},
      perms: role ? { [email]: acct.normPerms(perms, role) } : {},
    }) }, updateMask: { fieldPaths: [fieldPath('members', email), fieldPath('perms', email)] } },
    { update: { name: `${DOCS}/access/${email}`, fields: encFields({ ledgers: role ? { [L]: info } : {} }) },
      updateMask: { fieldPaths: [fieldPath('ledgers', L)] } },
  ]);
}

/** الدفاتر التي شاركها معي غيري: [{id, role, ownerName, ownerEmail}] (تُحفظ نسخة للعرض دون إنترنت). */
export async function sharedWithMe() {
  await idToken();
  const me = acct.current();
  const doc = docData(await call(`/access/${encodeURIComponent(me.email)}`));
  const list = Object.entries(doc?.ledgers || {})
    .filter(([id, v]) => v && v.role && id !== uid())
    .map(([id, v]) => ({ id, role: v.role, ownerName: v.ownerName || '', ownerEmail: v.ownerEmail || '' }));
  lsSet('cloud.shared', JSON.stringify(list));
  return list;
}
export const sharedCached = () => { try { return JSON.parse(lsGet('cloud.shared')) || []; } catch { return []; } };

// ---- كشف حساب العميل (العميل يدخل ببريده ويرى حسابه فقط) ----
// statements/{بريد العميل}/items/{معرّف المالك_معرّف العميل}: نسخة من حركاته، يكتبها المالك ويقرؤها صاحب البريد وحده.
// portals/{معرّف المالك}: سجل ما نُشر {items: {عميل: {email, hash}}}، حتى يُحذف الكشف القديم عند تغيير البريد أو إيقافه من أي جهاز.
// العميل لا يقرأ الدفتر نفسه: لا يصله اسم من سجّل القيد ولا ملاحظات العميل، وملاحظات القيود فقط إن سمح المالك.
const rowOf = (e, notes) => {
  const k = db.kindOf(e);
  return [k[0], e.sn || 0, e.date, k === 'qty' ? e.qty : e.amount, ...(notes && e.note ? [e.note] : [])];
};
async function publishStatements() {
  const L = uid(), me = acct.current();
  const clients = (await db.allClients()).filter((c) => validEmail(c.email)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const want = {}, docs = {};
  for (const c of clients) {
    let rows = (await db.entriesFor(c.id)).sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt || (a.sn || 0) - (b.sn || 0)).map((e) => rowOf(e, c.showNotes));
    let cut = false;
    while (new Blob([JSON.stringify(rows)]).size > MAX_SEND) { rows = rows.slice(Math.ceil(rows.length / 10)); cut = true; }   // الأقدم أولاً
    const d = { owner: L, ownerEmail: norm(me.email), ownerName: me.name || '', clientId: c.id, clientName: c.name, currency: settings.currency, cut, data: JSON.stringify(rows) };
    docs[c.id] = d;
    want[c.id] = { email: norm(c.email), hash: await sha256(JSON.stringify(d)) };
  }
  const state = JSON.stringify(want);
  if (lsGet('portal.state') === state) return;   // لا جديد منذ آخر نشر
  const reg = docData(await call(`/portals/${L}`))?.items || {};
  const path = (email, id) => `${DOCS}/statements/${email}/items/${L}_${id}`;
  for (const id of new Set([...Object.keys(reg), ...Object.keys(want)])) {
    const was = reg[id], now = want[id];
    if (was && now && was.email === now.email && was.hash === now.hash) continue;
    await commit([
      ...(was && was.email !== now?.email ? [{ delete: path(was.email, id) }] : []),
      ...(now ? [{ update: { name: path(now.email, id), fields: encFields({ ...docs[id], updatedAt: Date.now() }) } }] : []),
      { update: { name: `${DOCS}/portals/${L}`, fields: encFields({ items: now ? { [id]: now } : {} }) }, updateMask: { fieldPaths: [fieldPath('items', id)] } },
    ]);
  }
  lsSet('portal.state', state);
}
/** سبب تعذّر نشر الكشوف (إن وُجد). */
export const portalError = () => lsGet('portal.error');

/** كشوف حسابي لدى غيري (أنا العميل). تُحفظ نسخة للعرض دون إنترنت. */
let stmtAt = 0;
async function fetchStatements() {
  const had = lsGet('cloud.statements') || '[]';
  if (Date.now() - stmtAt < (had === '[]' ? 600_000 : 50_000)) return;
  const j = await call(`/statements/${encodeURIComponent(norm(acct.current().email))}/items?pageSize=50`);
  stmtAt = Date.now();
  const now = JSON.stringify((j?.documents || []).map(docData));
  if (now === had) return;
  lsSet('cloud.statements', now);
  onStatements?.();
}
/** [{id, ownerName, ownerEmail, clientName, currency, cut, updatedAt, entries}] */
export function statements() {
  let list = [];
  try { list = JSON.parse(lsGet('cloud.statements')) || []; } catch { /* */ }
  return list.map((s) => {
    let rows = [];
    try { rows = JSON.parse(s.data); } catch { /* */ }
    const entries = (Array.isArray(rows) ? rows : []).filter((r) => Array.isArray(r) && /^\d{4}-\d{2}-\d{2}$/.test(r[2]) && Number.isFinite(r[3]))
      .map(([k, sn, date, v, note], i) => ({ kind: k === 'q' ? 'qty' : 'receipt', ...(k === 'c' ? { dir: 'credit' } : {}), sn: Number(sn) || 0, date,
        qty: k === 'q' ? v : 0, amount: k === 'q' ? 0 : v, note: note ? String(note) : '', createdAt: i }));
    return { ...s, entries };
  });
}

// ---- إرسال نسخة إلى حساب Google آخر (صندوق الوارد) ----
// inbox/{بريد المستلم}/items/{id}: {fromEmail, fromName, sentAt, clients, entries, data}
const MAX_SEND = 900_000;   // حد مستند Firestore ‏1MB
export async function sendBackup(email, json, counts) {
  const to = norm(email), me = acct.current();
  if (!validEmail(to)) throw new CloudError(0, 'اكتب بريداً صحيحاً.');
  if (to === norm(me?.email)) throw new CloudError(0, 'هذا بريدك أنت. اكتب بريد الحساب الآخر.');
  if (new Blob([json]).size > MAX_SEND) throw new CloudError(0, 'النسخة كبيرة على الإرسال. اختر عملاء أقل، أو استخدم «حفظ نسخة كملف على الجهاز».');
  await idToken();
  await call(`/inbox/${encodeURIComponent(to)}/items`, { fields: encFields({
    fromEmail: norm(me?.email), fromName: me?.name || '', sentAt: Date.now(),
    clients: counts.clients, entries: counts.entries, data: json }) });
}
/** النسخ المرسلة إليّ (بلا محتواها). */
export async function inbox() {
  await idToken();
  const me = norm(acct.current()?.email);
  const j = await call(`/inbox/${encodeURIComponent(me)}/items?pageSize=50&mask.fieldPaths=fromEmail&mask.fieldPaths=fromName&mask.fieldPaths=sentAt&mask.fieldPaths=clients&mask.fieldPaths=entries&mask.fieldPaths=usedAt&mask.fieldPaths=mode&mask.fieldPaths=report`);
  return (j?.documents || []).map(docData).sort((a, b) => b.sentAt - a.sentAt);
}
export async function inboxData(id) {
  const me = norm(acct.current()?.email);
  const d = docData(await call(`/inbox/${encodeURIComponent(me)}/items/${encodeURIComponent(id)}`));
  if (d?.usedAt) throw new CloudError(409, 'هذه النسخة استُخدمت من قبل، ولا يمكن استخدامها مرة أخرى.');
  if (!d?.data) throw new CloudError(404, 'لم تعد هذه النسخة موجودة.');
  return d.data;
}
/** بعد استخدام النسخة: تُحذف بياناتها وتبقى سجلاً مع تقرير بما أُضيف. لا يمكن استخدامها مرة أخرى. */
export async function inboxMarkUsed(id, mode, report) {
  const me = norm(acct.current()?.email);
  const mask = ['usedAt', 'mode', 'report', 'data'].map((f) => `updateMask.fieldPaths=${f}`).join('&');
  await call(`/inbox/${encodeURIComponent(me)}/items/${encodeURIComponent(id)}?${mask}&currentDocument.exists=true`,
    { fields: encFields({ usedAt: Date.now(), mode, report }) }, 'PATCH');
}
export async function inboxDelete(id) {
  const me = norm(acct.current()?.email);
  await call(`/inbox/${encodeURIComponent(me)}/items/${encodeURIComponent(id)}`, null, 'DELETE');
}

// ---- بعد حذف الحساب من الجهاز: استعادة بيانات السحابة أو البدء من جديد ----
/** هل في دفتري على السحابة عملاء (غير محذوفين)؟ */
export async function ownHasData() {
  if (!configured() || !navigator.onLine) return false;
  await ensureLinked();
  const j = await call(`/ledgers/${uid()}/clients?pageSize=200&mask.fieldPaths=removed`);
  return (j?.documents || []).some((d) => !d.fields?.removed?.booleanValue);
}
/** البدء من جديد: كل عملاء دفتري وقيوده على السحابة تُعلَّم محذوفة (فتُحذف من أجهزة المستخدمين المضافين أيضاً). */
export async function resetOwnLedger() {
  await ensureLinked();
  const L = uid();
  const names = async (col) => {
    const out = [];
    let token = '';
    do {
      const j = await call(`/ledgers/${L}/${col}?pageSize=300&mask.fieldPaths=removed${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
      for (const d of j?.documents || []) if (!d.fields?.removed?.booleanValue) out.push(d.name.split('/').pop());
      token = j?.nextPageToken || '';
    } while (token);
    return out;
  };
  for (const col of ['entries', 'clients']) {
    const ids = await names(col);
    for (let i = 0; i < ids.length; i += 400) await commit(ids.slice(i, i + 400).map((id) => toWrite(L, { col, id })));
  }
  const dels = await names('deleted');
  for (let i = 0; i < dels.length; i += 400) await commit(dels.slice(i, i + 400).map((id) => ({ delete: `${DOCS}/ledgers/${L}/deleted/${id}` })));
}
