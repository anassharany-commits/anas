// منسّق النسخ الاحتياطي: نسخة واحدة تلقائياً كل يوم (أول فتح للتطبيق في اليوم، أو عند منتصف الليل إن كان مفتوحاً)،
// أو عند الطلب من الإعدادات. التعديلات تُحفظ فوراً على الجهاز (IndexedDB) وتنتظر نسخة اليوم التالي.
// إذا تعذّر رفع نسخة اليوم (لا إنترنت/جلسة منتهية) يُعاد المحاولة لاكتمالها عند عودة الاتصال أو فتح التطبيق.
import * as db from './db.js';
import { auth, drive } from './drive.js';
import { sha256, ymd } from './util.js';
import { key, filePrefix } from './account.js';

const FP = filePrefix();
const LATEST = FP + 'ledger-latest.json';
const mine = (files) => files.filter((f) => f.name.startsWith(FP + 'ledger-'));
const ARCHIVE_LIMIT = 60;
const K = {
  pending: 'sync.pending', lastLocal: 'sync.lastLocal', lastCloud: 'sync.lastCloud',
  localHash: 'sync.localHash', uploadedHash: 'sync.uploadedHash', localEmpty: 'sync.localEmpty',
  pruneDay: 'sync.pruneDay', offered: 'sync.offeredRestore',
  dirty: 'sync.dirty', lastDay: 'sync.lastDay',
};
const get = (k) => localStorage.getItem(key(k));
const set = (k, v) => v == null ? localStorage.removeItem(key(k)) : localStorage.setItem(key(k), String(v));

let retryTimer = null, uploading = false, again = false, generation = 0, attempt = 0, restoring = false;
const subs = new Set();

export const state = {
  status: 'idle',        // idle | saving | uploading | synced | scheduled | offline | needsAuth | notLinked | failed
  message: '',
  /** نسخة اليوم جاهزة ولم تُرفع بعد إلى Drive. */
  get pending() { return get(K.pending) === '1'; },
  /** تعديلات بعد آخر نسخة احتياطية (تنتظر نسخة الغد أو «نسخ الآن»). */
  get dirty() { return get(K.dirty) === '1'; },
  get unsaved() { return this.pending || this.dirty; },
  get lastLocal() { return Number(get(K.lastLocal)) || 0; },
  get lastCloud() { return Number(get(K.lastCloud)) || 0; },
};

export const STATUS = {
  // [الوصف الكامل، الأيقونة، اللون، وصف قصير لشريط العنوان]
  idle: ['جاهز', 'circle-check', 'accent', ''],
  saving: ['جارٍ إنشاء النسخة الاحتياطية…', 'refresh', 'accent', 'نسخ…'],
  uploading: ['جارٍ الرفع إلى Google Drive…', 'cloud-upload', 'accent', 'رفع…'],
  synced: ['النسخة الاحتياطية محدّثة', 'cloud-check', 'success', ''],
  scheduled: ['محفوظ على الجهاز — تُنسخ التعديلات تلقائياً غداً', 'history', 'accent', ''],
  offline: ['نسخة اليوم بانتظار الاتصال', 'cloud-off', 'warning', 'دون اتصال'],
  needsAuth: ['نسخة اليوم بانتظار الرفع — اضغط للمزامنة', 'cloud-lock', 'warning', 'اضغط للمزامنة'],
  notLinked: ['محفوظ محلياً — لم تُمنح صلاحية Google Drive', 'user-exclamation', 'warning', 'Drive غير مفعّل'],
  failed: ['فشل الرفع — البيانات آمنة محلياً', 'cloud-x', 'danger', 'فشل الرفع'],
};

export const subscribe = (fn) => subs.add(fn);
function setStatus(s, message = '') { state.status = s; state.message = message; subs.forEach((f) => f()); }
const setPending = (v) => { set(K.pending, v ? '1' : null); subs.forEach((f) => f()); };
const restingStatus = () => (!auth.linked ? 'notLinked' : state.dirty ? 'scheduled' : 'synced');

/** يُستدعى بعد كل تعديل: لا نسخ فوري، فقط علامة أن هناك تعديلات تنتظر نسخة الغد. */
export function dataDidChange() {
  if (restoring) return;
  generation++;
  set(K.dirty, '1');
  if (!uploading && !['saving', 'uploading'].includes(state.status) && !state.pending) setStatus(restingStatus());
  else subs.forEach((f) => f());
}

/** نسخة احتياطية الآن (تلقائياً مرة يومياً، أو بطلب المستخدم): نسخة محلية ثم رفع إلى Drive. */
export async function backupNow() {
  setStatus('saving');
  try {
    const startGen = generation;
    const snap = await db.makeSnapshot();
    const hash = await sha256(db.contentOf(snap));
    if (hash !== get(K.localHash) || !state.lastLocal) await db.saveLocalBackup(JSON.stringify(snap));
    set(K.localHash, hash);
    set(K.localEmpty, snap.clients.length === 0 ? '1' : null);
    set(K.lastLocal, Date.now());
    set(K.lastDay, ymd(new Date()));
    if (generation === startGen) set(K.dirty, null);
    if (hash !== get(K.uploadedHash)) setPending(true);
  } catch (e) {
    setStatus('failed', 'تعذّر إنشاء النسخة المحلية: ' + e.message);
    return;
  }
  await flush();
}

/** نسخة اليوم: تُنشأ مرة واحدة في اليوم عند أول فتح (أو عند تغيّر اليوم والتطبيق مفتوح). */
export async function maybeDaily() {
  if (restoring || ['saving', 'uploading'].includes(state.status)) return;
  if (get(K.lastDay) === ymd(new Date())) return flush();
  return backupNow();
}

/** عند الفتح: تعديلات لم تُسجّل علامتها (أُغلق التطبيق فجأة)؟ ثم نسخة اليوم إن حان وقتها. */
export async function reconcile() {
  try {
    const hash = await sha256(db.contentOf(await db.makeSnapshot()));
    if (get(K.localHash) && hash !== get(K.localHash)) set(K.dirty, '1');
  } catch { /* نتابع */ }
  return maybeDaily();
}
export async function flush() {
  if (!state.pending) { setStatus(restingStatus()); return; }
  if (!auth.linked) return setStatus('notLinked');
  if (!navigator.onLine) return setStatus('offline');
  if (!auth.token) return setStatus('needsAuth');
  if (uploading) { again = true; return; }
  // حماية حرجة: قاعدة فارغة على جهاز/حساب جديد لا تكتب فوق نسخة سحابية موجودة.
  if (get(K.localEmpty) && !get(K.uploadedHash)) { setPending(false); return setStatus('synced'); }

  const latest = await db.latestLocalBackup();
  if (!latest) return backupNow();

  uploading = true;
  clearTimeout(retryTimer);
  setStatus('uploading');
  const startGen = generation;
  const hash = get(K.localHash);
  try {
    await drive.upload(LATEST, latest.data);
    await drive.upload(`${FP}ledger-${ymd(new Date())}.json`, latest.data);
    attempt = 0;
    set(K.lastCloud, Date.now());
    set(K.uploadedHash, hash);
    if (generation === startGen) setPending(false);
    setStatus(state.pending ? 'uploading' : restingStatus());
    pruneCloud();
  } catch (e) {
    if (e.status === 401) setStatus('needsAuth');
    else if (!navigator.onLine || e instanceof TypeError) setStatus('offline');
    else setStatus('failed', e.message);
    if (e.status !== 401 && e.status !== 403 && ++attempt <= 6) {
      retryTimer = setTimeout(flush, Math.min(2 ** attempt * 5, 600) * 1000);
    }
  } finally {
    uploading = false;
  }
  if (again) { again = false; await flush(); }
}

async function pruneCloud() {
  const day = ymd(new Date());
  if (get(K.pruneDay) === day) return;
  try {
    const archives = mine(await drive.list()).filter((f) => f.name !== LATEST).sort((a, b) => b.name.localeCompare(a.name));
    for (const f of archives.slice(ARCHIVE_LIMIT)) await drive.remove(f.id);
    set(K.pruneDay, day);
  } catch { /* غير حرج */ }
}

/** بعد ربط حساب (قد يكون مختلفاً): ننسى ما رُفع سابقاً. */
export function accountDidChange() {
  for (const k of [K.uploadedHash, K.offered, K.lastDay]) set(k, null);   // ← نسخة فورية لهذا الحساب
  localStorage.removeItem(key('drive.ids'));
  setPending(true);
}

// ---- الاستعادة ----
export const cloudBackups = async () => mine(await drive.list());

export async function initialRestoreCandidate() {
  if (!auth.token || get(K.offered)) return null;
  try {
    const files = mine(await drive.list());
    set(K.offered, '1');
    return files.find((f) => f.name === LATEST) || null;
  } catch { return null; }
}

export async function restoreFromCloud(file, mode = 'replace') {
  return restoreJson(await drive.download(file.id), mode);
}
export const cloudJson = (id) => drive.download(id);
/** لا يُقترح استعادة نسخة Drive (اختار المستخدم الاستعادة من السحابة أو البدء من جديد). */
export function skipRestoreOffer() { set(K.offered, '1'); }

/** mode: replace = استبدال كل البيانات · merge = دمج وإضافة الجديد فقط (يعيد الأعداد). */
export async function restoreJson(json, mode = 'replace') {
  let parsed;
  try { parsed = JSON.parse(json); } catch { throw new Error('ملف النسخة الاحتياطية تالف أو غير مقروء.'); }
  const snap = db.validateSnapshot(parsed);
  const current = await db.makeSnapshot();
  if (current.clients.length) await db.saveLocalBackup(JSON.stringify(current), 'pre-restore');  // شبكة أمان
  restoring = true;
  let result;
  try { result = mode === 'merge' ? await db.mergeSnapshot(snap) : await db.restoreSnapshot(snap); } finally { restoring = false; }
  await db.ensureNumbers();   // نسخ قديمة بلا ترقيم لكل عميل
  generation++;
  backupNow();   // في الخلفية
  return result;
}

// ---- المحفّزات ----
export function start() {
  db.onChange(dataDidChange);
  window.addEventListener('online', () => { attempt = 0; flush(); });
  window.addEventListener('offline', () => setStatus(state.pending ? 'offline' : state.status));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') maybeDaily(); });
  setInterval(maybeDaily, 10 * 60 * 1000);   // التطبيق مفتوح وقت تغيّر اليوم
}
