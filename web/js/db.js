// التخزين المحلي الدائم: IndexedDB. كل عملية كتابة معاملة (transaction) ذرّية.
import { uuid, toMinor, fromMinor, parseYmd, ymd } from './util.js';
import { dbName } from './account.js';

const DB_VERSION = 2;   // 2: سجل القيود المحذوفة
let dbPromise;
const listeners = new Set();

/** يُستدعى بعد كل تعديل ناجح (يستخدمه منسّق النسخ الاحتياطي والواجهة). */
export const onChange = (fn) => listeners.add(fn);
const notify = () => listeners.forEach((fn) => fn());

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(), DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (ev.oldVersion < 1) {
        db.createObjectStore('clients', { keyPath: 'id' });
        const entries = db.createObjectStore('entries', { keyPath: 'id' });
        entries.createIndex('clientId', 'clientId');
        db.createObjectStore('backups', { keyPath: 'id' });
      }
      if (ev.oldVersion < 2) db.createObjectStore('deleted', { keyPath: 'id' });   // سجل دائم لا يُمسح
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('قاعدة البيانات مقفلة من نافذة أخرى'));
  });
  return dbPromise;
}

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('أُلغيت العملية'));
});
const result = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function write(stores, fn) {
  const db = await open();
  const tx = db.transaction(stores, 'readwrite');
  const out = fn(tx);
  await done(tx);
  notify();
  return out;
}

// ---- القراءة ----
export async function allClients() {
  const db = await open();
  return result(db.transaction('clients').objectStore('clients').getAll());
}
export async function allEntries() {
  const db = await open();
  return result(db.transaction('entries').objectStore('entries').getAll());
}
export async function getClient(id) {
  const db = await open();
  return result(db.transaction('clients').objectStore('clients').get(id));
}
export async function getEntry(id) {
  const db = await open();
  return result(db.transaction('entries').objectStore('entries').get(id));
}
export async function entriesFor(clientId) {
  const db = await open();
  return result(db.transaction('entries').objectStore('entries').index('clientId').getAll(clientId));
}

// ---- العملاء ----
// أرقام الجوال أُلغيت من التطبيق: لا تُحفظ، ويُمسح أي رقم قديم عند أي تعديل.
/**
 * مفتاح مقارنة الأسماء لمنع التكرار: يتجاهل المسافات الزائدة وحالة الأحرف والتشكيل والتطويل،
 * ويوحّد (أ إ آ ← ا) و(ى ← ي) و(ة ← ه). فـ«مؤسسة  النور» و«مؤسسه النور» اسم واحد.
 */
export const nameKey = (s) => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/[ً-ٰٟـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/\s+/g, ' ').trim();

export class DuplicateNameError extends Error {
  constructor(existing) { super(`يوجد عميل بنفس الاسم: «${existing}»`); this.existing = existing; }
}

/** الاسم مستخدم لعميل آخر؟ يرجع اسم العميل الموجود أو null. */
export async function duplicateName(name, exceptId) {
  const k = nameKey(name);
  return (await allClients()).find((c) => c.id !== exceptId && nameKey(c.name) === k)?.name ?? null;
}

// ---- حماية العميل: التعديل والحذف بطلب ينتظر 48 ساعة ----
export const CHANGE_WAIT = 48 * 3600 * 1000;
/** الوقت المتبقي (ms) حتى يصبح الطلب متاحاً، أو 0 إن كان جاهزاً. */
export const changeLeft = (c) => (c?.lockReq ? Math.max(0, c.lockReq.at + CHANGE_WAIT - Date.now()) : Infinity);
export const changeReady = (c, type) => c?.lockReq?.type === type && changeLeft(c) === 0;

/** تقديم طلب تعديل أو حذف (طلب واحد فقط في كل مرة). */
export function requestChange(id, type) {
  return write(['clients'], (tx) => {
    const s = tx.objectStore('clients');
    s.get(id).onsuccess = (e) => { const c = e.target.result; if (c && !c.lockReq) s.put({ ...c, lockReq: { type, at: Date.now() } }); };
  });
}
export function cancelChange(id) {
  return write(['clients'], (tx) => {
    const s = tx.objectStore('clients');
    s.get(id).onsuccess = (e) => { const c = e.target.result; if (c) { const { lockReq, ...rest } = c; s.put(rest); } };
  });
}

/** إنشاء عميل جديد، أو تعديله إذا كان طلب التعديل جاهزاً (بعد 48 ساعة). */
export async function saveClient({ id, name, notes = '' }) {
  const phone = '';
  name = name.replace(/\s+/g, ' ').trim();
  if (id && !changeReady(await getClient(id), 'edit')) throw new Error('تعديل بيانات العميل يحتاج طلباً ينتظر 48 ساعة.');
  const dup = await duplicateName(name, id);
  if (dup) throw new DuplicateNameError(dup);
  return write(['clients'], (tx) => {
    const store = tx.objectStore('clients');
    const now = Date.now();
    const cid = id || uuid();
    if (id) {
      store.get(id).onsuccess = (e) => {
        const c = e.target.result;
        if (!c) return;
        const { lockReq, ...rest } = c;   // الطلب يُستهلك بعد التعديل
        store.put({ ...rest, name, phone, notes: notes.trim(), updatedAt: now });
      };
    } else {
      store.add({ id: cid, name, phone, notes: notes.trim(), createdAt: now, updatedAt: now });
    }
    return cid;
  });
}
/** سجل الحذف: نسخة من القيد كما كان، مع اسم العميل ووقت الحذف. لا يُمسح أبداً. */
const logDeleted = (tx, entry, clientName, now, reason) =>
  tx.objectStore('deleted').put({ ...entry, clientName: clientName || '', deletedAt: now, reason });

/** حذف العميل وكل قيوده (يتطلب طلب حذف جاهزاً)، مع تسجيل كل قيد محذوف. */
export async function deleteClient(id) {
  if (!changeReady(await getClient(id), 'delete')) throw new Error('حذف العميل يحتاج طلباً ينتظر 48 ساعة.');
  return write(['clients', 'entries', 'deleted'], (tx) => {
    const now = Date.now();
    tx.objectStore('clients').get(id).onsuccess = (ev) => {
      const name = ev.target.result?.name;
      tx.objectStore('clients').delete(id);
      tx.objectStore('entries').index('clientId').openCursor(IDBKeyRange.only(id)).onsuccess = (e) => {
        const cur = e.target.result;
        if (!cur) return;
        logDeleted(tx, cur.value, name, now, 'client');
        cur.delete();
        cur.continue();
      };
    };
  });
}
// ---- القيود ----
/** الحد الأقصى لقيود العميل الواحد في اليوم الواحد. */
export const DAILY_LIMIT = 5;

/** القيد بعد إنشائه لا يُعدَّل: هذه الدالة تضيف فقط (وترفض تجاوز الحد اليومي). */
export async function addEntry({ clientId, date, qty, amount, note = '' }) {
  const sameDay = (await entriesFor(clientId)).filter((e) => e.date === date).length;
  if (sameDay >= DAILY_LIMIT) throw new Error(`لا يمكن إضافة أكثر من ${DAILY_LIMIT} قيود للعميل في اليوم.`);
  return write(['entries', 'clients'], (tx) => {
    const now = Date.now();
    tx.objectStore('entries').add({ id: uuid(), clientId, date, qty: Math.round(qty * 100) / 100,
      amount: toMinor(amount), note: note.trim(), createdAt: now, updatedAt: now });
    touchClient(tx, clientId, now);
  });
}

/** حذف نهائي: لا يمكن استعادة القيد، ويبقى أثره في سجل الحذف. */
export function deleteEntry(entry) {
  return write(['entries', 'clients', 'deleted'], (tx) => {
    const now = Date.now();
    tx.objectStore('clients').get(entry.clientId).onsuccess = (ev) => {
      logDeleted(tx, entry, ev.target.result?.name, now, 'entry');
      tx.objectStore('entries').delete(entry.id);
      touchClient(tx, entry.clientId, now);
    };
  });
}

export async function allDeleted() {
  const db = await open();
  return result(db.transaction('deleted').objectStore('deleted').getAll());
}

function touchClient(tx, clientId, now) {
  const store = tx.objectStore('clients');
  store.get(clientId).onsuccess = (e) => { const c = e.target.result; if (c) store.put({ ...c, updatedAt: now }); };
}

// ---- اللقطة (متوافقة مع صيغة تطبيق iOS: BackupSnapshot) ----
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

const isoDate = (d) => iso(new Date(parseYmd(d).getTime() + 12 * 3600e3).getTime());   // منتصف النهار لتفادي انزياح المنطقة الزمنية
const money2 = (minor) => (minor / 100).toFixed(2).replace(/\.?0+$/, '') || '0';

export async function makeSnapshot() {
  const [clients, entries, deleted] = await Promise.all([allClients(), allEntries(), allDeleted()]);
  const byClient = new Map(clients.map((c) => [c.id, []]));
  for (const e of entries) byClient.get(e.clientId)?.push(e);
  return {
    schemaVersion: 1,
    createdAt: iso(Date.now()),
    deviceID: deviceId(),
    appVersion: 'web-1.0',
    clients: clients
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'))
      .map((c) => ({
        id: c.id.toUpperCase(), name: c.name, phone: '', notes: c.notes,   // الحقل باقٍ فارغاً للتوافق مع صيغة النسخة
        ...(c.lockReq ? { changeRequest: { type: c.lockReq.type, requestedAt: iso(c.lockReq.at) } } : {}),
        createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
        entries: byClient.get(c.id)
          .sort((a, b) => (a.date + a.createdAt).localeCompare(b.date + b.createdAt))
          .map((e) => ({
            id: e.id.toUpperCase(),
            date: iso(new Date(parseYmd(e.date).getTime() + 12 * 3600e3).getTime()), // منتصف النهار لتفادي انزياح المنطقة الزمنية
            quantity: e.qty,
            amountReceived: (e.amount / 100).toFixed(2).replace(/\.?0+$/, '') || '0',
            note: e.note,
            createdAt: iso(e.createdAt), updatedAt: iso(e.updatedAt),
          })),
      })),
    // سجل القيود المحذوفة (حقل إضافي؛ تتجاهله النسخ الأقدم من التطبيق).
    deletedEntries: deleted.sort((a, b) => a.deletedAt - b.deletedAt).map((d) => ({
      id: d.id.toUpperCase(), clientID: d.clientId.toUpperCase(), clientName: d.clientName,
      date: isoDate(d.date), quantity: d.qty, amountReceived: money2(d.amount), note: d.note,
      createdAt: iso(d.createdAt), deletedAt: iso(d.deletedAt), reason: d.reason || 'entry',
    })),
  };
}

/** بصمة المحتوى فقط (بلا وقت الإنشاء) لاكتشاف التغيّر الحقيقي. */
export function contentOf(snapshot) {
  const clients = [...snapshot.clients].sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => ({ ...c, entries: [...c.entries].sort((a, b) => a.id.localeCompare(b.id)) }));
  const deleted = [...(snapshot.deletedEntries || [])].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify({ clients, deleted });
}

export function validateSnapshot(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.clients)) throw new Error('ملف النسخة الاحتياطية تالف أو غير مقروء.');
  if (s.schemaVersion > 1) throw new Error('هذه النسخة أُنشئت بإصدار أحدث من التطبيق.');
  return s;
}

/**
 * استبدال كل البيانات بمحتوى النسخة في معاملة واحدة: إما أن تنجح كلها أو لا يتغير شيء.
 * سجل الحذف يُدمج ولا يُستبدل، والقيد المحذوف لا يعود حتى لو كان في نسخة أقدم.
 */
export async function restoreSnapshot(snapshot) {
  validateSnapshot(snapshot);
  const deletedIds = new Set((await allDeleted()).map((d) => d.id));
  return write(['clients', 'entries', 'deleted'], (tx) => {
    const cs = tx.objectStore('clients'), es = tx.objectStore('entries'), ds = tx.objectStore('deleted');
    for (const d of snapshot.deletedEntries ?? []) {
      const id = String(d.id).toLowerCase();
      deletedIds.add(id);
      ds.put({ id, clientId: String(d.clientID).toLowerCase(), clientName: d.clientName ?? '', date: ymd(new Date(Date.parse(d.date))),
        qty: Number(d.quantity) || 0, amount: toMinor(Number(d.amountReceived) || 0), note: d.note ?? '',
        createdAt: Date.parse(d.createdAt) || 0, updatedAt: Date.parse(d.createdAt) || 0,
        deletedAt: Date.parse(d.deletedAt) || Date.now(), reason: d.reason || 'entry' });
    }
    cs.clear(); es.clear();
    for (const c of snapshot.clients) {
      const cid = String(c.id).toLowerCase();
      const req = c.changeRequest && Date.parse(c.changeRequest.requestedAt) ? { lockReq: { type: c.changeRequest.type === 'delete' ? 'delete' : 'edit', at: Date.parse(c.changeRequest.requestedAt) } } : {};
      cs.put({ id: cid, name: c.name ?? '', phone: '', notes: c.notes ?? '', ...req,
        createdAt: Date.parse(c.createdAt) || Date.now(), updatedAt: Date.parse(c.updatedAt) || Date.now() });
      for (const e of c.entries ?? []) {
        if (deletedIds.has(String(e.id).toLowerCase())) continue;
        es.put({ id: String(e.id).toLowerCase(), clientId: cid, date: ymd(new Date(Date.parse(e.date))),
          qty: Number(e.quantity) || 0, amount: toMinor(Number(e.amountReceived) || 0), note: e.note ?? '',
          createdAt: Date.parse(e.createdAt) || Date.now(), updatedAt: Date.parse(e.updatedAt) || Date.now() });
      }
    }
  });
}

// ---- النسخ المحلية (داخل IndexedDB): نسخة لكل ساعة، آخر 72 ----
export async function saveLocalBackup(json, tag = '') {
  const d = new Date();
  const id = tag
    ? `${ymd(d)}_${String(d.getHours()).padStart(2, '0')}-${String(d.getMinutes()).padStart(2, '0')}-${tag}`
    : `${ymd(d)}_${String(d.getHours()).padStart(2, '0')}`;
  const db = await open();
  const tx = db.transaction('backups', 'readwrite');
  const store = tx.objectStore('backups');
  store.put({ id, createdAt: Date.now(), size: json.length, data: json, tag });
  store.put({ id: 'latest', createdAt: Date.now(), size: json.length, data: json, tag: 'latest' });
  await done(tx);
  await pruneLocal(72);
}

export async function latestLocalBackup() {
  const db = await open();
  return result(db.transaction('backups').objectStore('backups').get('latest'));
}

export async function listLocalBackups() {
  const db = await open();
  const all = await result(db.transaction('backups').objectStore('backups').getAll());
  return all.filter((b) => b.id !== 'latest').sort((a, b) => b.createdAt - a.createdAt);
}

async function pruneLocal(limit) {
  const list = await listLocalBackups();
  if (list.length <= limit) return;
  const db = await open();
  const tx = db.transaction('backups', 'readwrite');
  for (const b of list.slice(limit)) tx.objectStore('backups').delete(b.id);
  await done(tx);
}

function deviceId() {
  let id = localStorage.getItem('deviceId');
  if (!id) { id = uuid(); localStorage.setItem('deviceId', id); }
  return id;
}

export { fromMinor };
