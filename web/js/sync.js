// منسّق النسخ الاحتياطي — نفس منطق تطبيق iOS:
// حفظ فوري في IndexedDB ← لقطة محلية بعد 1.2ث ← علامة "بانتظار الرفع" ← رفع إلى Drive إن أمكن،
// وإلا الانتظار: عودة الشبكة، فتح التطبيق، إعادة محاولة بتأخير أُسّي.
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
};
const get = (k) => localStorage.getItem(key(k));
const set = (k, v) => v == null ? localStorage.removeItem(key(k)) : localStorage.setItem(key(k), String(v));

let debounce = null, retryTimer = null, uploading = false, again = false, generation = 0, attempt = 0, restoring = false;
const subs = new Set();

export const state = {
  status: 'idle',        // idle | saving | uploading | synced | offline | needsAuth | notLinked | failed
  message: '',
  get pending() { return get(K.pending) === '1'; },
  get lastLocal() { return Number(get(K.lastLocal)) || 0; },
  get lastCloud() { return Number(get(K.lastCloud)) || 0; },
};

export const STATUS = {
  // [الوصف الكامل، الأيقونة، اللون، وصف قصير لشريط العنوان]
  idle: ['جاهز', 'circle-check', 'accent', ''],
  saving: ['جارٍ الحفظ محلياً…', 'refresh', 'accent', 'حفظ…'],
  uploading: ['جارٍ الرفع إلى Google Drive…', 'cloud-upload', 'accent', 'رفع…'],
  synced: ['النسخة السحابية محدّثة', 'cloud-check', 'success', ''],
  offline: ['محفوظ محلياً — بانتظار الاتصال', 'cloud-off', 'warning', 'دون اتصال'],
  needsAuth: ['محفوظ محلياً — اضغط للمزامنة', 'cloud-lock', 'warning', 'اضغط للمزامنة'],
  notLinked: ['محفوظ محلياً — لم تُمنح صلاحية Google Drive', 'user-exclamation', 'warning', 'Drive غير مفعّل'],
  failed: ['فشل الرفع — البيانات آمنة محلياً', 'cloud-x', 'danger', 'فشل الرفع'],
};

export const subscribe = (fn) => subs.add(fn);
function setStatus(s, message = '') { state.status = s; state.message = message; subs.forEach((f) => f()); }
const setPending = (v) => { set(K.pending, v ? '1' : null); subs.forEach((f) => f()); };

/** يُستدعى بعد كل تعديل ناجح في قاعدة البيانات. */
export function dataDidChange() {
  if (restoring) return;
  generation++;
  setPending(true);
  clearTimeout(debounce);
  debounce = setTimeout(() => { debounce = null; backupNow(); }, 1200);
}

export async function backupNow() {
  clearTimeout(debounce); debounce = null;
  setStatus('saving');
  try {
    const snap = await db.makeSnapshot();
    const hash = await sha256(db.contentOf(snap));
    await db.saveLocalBackup(JSON.stringify(snap));
    set(K.localHash, hash);
    set(K.localEmpty, snap.clients.length === 0 ? '1' : null);
    set(K.lastLocal, Date.now());
    if (hash !== get(K.uploadedHash)) setPending(true);
  } catch (e) {
    setStatus('failed', 'تعذّر إنشاء النسخة المحلية: ' + e.message);
    return;
  }
  await flush();
}

/** عند الفتح: إكمال أي نسخ لم يكتمل (مثلاً أُغلق التطبيق قبل انتهائه). */
export async function reconcile() {
  try {
    const hash = await sha256(db.contentOf(await db.makeSnapshot()));
    if (hash !== get(K.localHash)) return backupNow();
    if (hash !== get(K.uploadedHash) && !(get(K.localEmpty) && !get(K.uploadedHash))) setPending(true);
  } catch { /* نتابع */ }
  return flush();
}

export async function flush() {
  if (!state.pending) { setStatus(auth.linked ? 'synced' : 'notLinked'); return; }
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
    setStatus(state.pending ? 'uploading' : 'synced');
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
  for (const k of [K.uploadedHash, K.offered]) set(k, null);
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

export async function restoreFromCloud(file) {
  return restoreJson(await drive.download(file.id));
}

export async function restoreJson(json) {
  const snap = db.validateSnapshot(JSON.parse(json));
  const current = await db.makeSnapshot();
  if (current.clients.length) await db.saveLocalBackup(JSON.stringify(current), 'pre-restore');  // شبكة أمان
  restoring = true;
  try { await db.restoreSnapshot(snap); } finally { restoring = false; }
  generation++;
  await backupNow();
}

// ---- المحفّزات ----
export function start() {
  db.onChange(dataDidChange);
  window.addEventListener('online', () => { attempt = 0; flush(); });
  window.addEventListener('offline', () => setStatus(state.pending ? 'offline' : state.status));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flush();
    else if (debounce) backupNow();   // الانتقال للخلفية: لا ننتظر المهلة
  });
}
