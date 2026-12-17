// التخزين المحلي الدائم: IndexedDB. كل عملية كتابة معاملة (transaction) ذرّية.
import { uuid, toMinor, fromMinor, parseYmd, ymd } from './util.js';
import { dbName } from './account.js';

const DB_VERSION = 1;
let dbPromise;
const listeners = new Set();

/** يُستدعى بعد كل تعديل ناجح (يستخدمه منسّق النسخ الاحتياطي والواجهة). */
export const onChange = (fn) => listeners.add(fn);
const notify = () => listeners.forEach((fn) => fn());

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(), DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('clients', { keyPath: 'id' });
      const entries = db.createObjectStore('entries', { keyPath: 'id' });
      entries.createIndex('clientId', 'clientId');
      db.createObjectStore('backups', { keyPath: 'id' });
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
export function saveClient({ id, name, notes = '' }) {
  const phone = '';
  return write(['clients'], (tx) => {
    const store = tx.objectStore('clients');
    const now = Date.now();
    const cid = id || uuid();
    if (id) {
      store.get(id).onsuccess = (e) => {
        const c = e.target.result;
        if (c) store.put({ ...c, name: name.trim(), phone: phone.trim(), notes: notes.trim(), updatedAt: now });
      };
    } else {
      store.add({ id: cid, name: name.trim(), phone: phone.trim(), notes: notes.trim(), createdAt: now, updatedAt: now });
    }
    return cid;
  });
}

/** حذف العميل وكل قيوده في معاملة واحدة. */
export function deleteClient(id) {
  return write(['clients', 'entries'], (tx) => {
    tx.objectStore('clients').delete(id);
    const idx = tx.objectStore('entries').index('clientId');
    idx.openKeyCursor(IDBKeyRange.only(id)).onsuccess = (e) => {
      const cur = e.target.result;
      if (cur) { tx.objectStore('entries').delete(cur.primaryKey); cur.continue(); }
    };
  });
}

// ---- القيود ----
export function saveEntry({ id, clientId, date, qty, amount, note = '' }) {
  return write(['entries', 'clients'], (tx) => {
    const store = tx.objectStore('entries');
    const now = Date.now();
    const data = { clientId, date, qty: Math.round(qty * 100) / 100, amount: toMinor(amount), note: note.trim() };
    if (id) {
      store.get(id).onsuccess = (e) => { if (e.target.result) store.put({ ...e.target.result, ...data, updatedAt: now }); };
    } else {
      store.add({ id: uuid(), ...data, createdAt: now, updatedAt: now });
    }
    touchClient(tx, clientId, now);
  });
}

export function deleteEntry(entry) {
  return write(['entries', 'clients'], (tx) => {
    tx.objectStore('entries').delete(entry.id);
    touchClient(tx, entry.clientId, Date.now());
  });
}

function touchClient(tx, clientId, now) {
  const store = tx.objectStore('clients');
  store.get(clientId).onsuccess = (e) => { const c = e.target.result; if (c) store.put({ ...c, updatedAt: now }); };
}

// ---- اللقطة (متوافقة مع صيغة تطبيق iOS: BackupSnapshot) ----
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function makeSnapshot() {
  const [clients, entries] = await Promise.all([allClients(), allEntries()]);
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
  };
}

/** بصمة المحتوى فقط (بلا وقت الإنشاء) لاكتشاف التغيّر الحقيقي. */
export function contentOf(snapshot) {
  const clients = [...snapshot.clients].sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => ({ ...c, entries: [...c.entries].sort((a, b) => a.id.localeCompare(b.id)) }));
  return JSON.stringify(clients);
}

export function validateSnapshot(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.clients)) throw new Error('ملف النسخة الاحتياطية تالف أو غير مقروء.');
  if (s.schemaVersion > 1) throw new Error('هذه النسخة أُنشئت بإصدار أحدث من التطبيق.');
  return s;
}

/** استبدال كل البيانات بمحتوى النسخة في معاملة واحدة: إما أن تنجح كلها أو لا يتغير شيء. */
export function restoreSnapshot(snapshot) {
  validateSnapshot(snapshot);
  return write(['clients', 'entries'], (tx) => {
    const cs = tx.objectStore('clients'), es = tx.objectStore('entries');
    cs.clear(); es.clear();
    for (const c of snapshot.clients) {
      const cid = String(c.id).toLowerCase();
      cs.put({ id: cid, name: c.name ?? '', phone: '', notes: c.notes ?? '',
        createdAt: Date.parse(c.createdAt) || Date.now(), updatedAt: Date.parse(c.updatedAt) || Date.now() });
      for (const e of c.entries ?? []) {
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
