// التخزين المحلي الدائم: IndexedDB. كل عملية كتابة معاملة (transaction) ذرّية.
import { uuid, toMinor, fromMinor, parseYmd, ymd } from './util.js';
import { dbName, can, perms, KINDS, current } from './account.js';

const NO_PERMISSION = 'ليست لديك صلاحية لهذه العملية في هذا الدفتر.';
const mustManage = () => { if (!can.manage) throw new Error(NO_PERMISSION); };

const DB_VERSION = 3;   // 2: سجل القيود المحذوفة · 3: صندوق الإرسال للمزامنة السحابية
let dbPromise;
const listeners = new Set();

/** يُستدعى بعد كل تعديل ناجح (يستخدمه منسّق النسخ الاحتياطي والمزامنة والواجهة). remote=true: تعديل وصل من السحابة. */
export const onChange = (fn) => listeners.add(fn);
/** يُستدعى بالقيود الجديدة التي أضافها مستخدم آخر ووصلت بالمزامنة. */
const incoming = new Set();
export const onIncoming = (fn) => incoming.add(fn);
const notify = (remote = false) => listeners.forEach((fn) => fn(remote));

/** يغلق قاعدة البيانات (قبل حذفها عند حذف الحساب). */
export async function close() {
  if (!dbPromise) return;
  try { (await dbPromise).close(); } catch { /* */ }
  dbPromise = null;
}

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
      if (ev.oldVersion < 3) db.createObjectStore('outbox', { keyPath: 'key' });    // ما ينتظر الرفع إلى السحابة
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

async function write(stores, fn, remote = false) {
  const db = await open();
  const tx = db.transaction(remote ? stores : [...new Set([...stores, 'outbox'])], 'readwrite');
  const out = fn(tx);
  await done(tx);
  notify(remote);
  return out;
}

// ---- صندوق الإرسال: مفاتيح السجلات التي تغيّرت وتنتظر الرفع (يُقرأ السجل نفسه وقت الرفع) ----
const queue = (tx, col, id) => tx.objectStore('outbox').put({ key: `${col}/${id}`, col, id, v: uuid() });

/** أول n عنصر في الصندوق مع السجل الحالي لكل منها (rec = null يعني أنه حُذف). */
export async function outboxTake(n) {
  const db = await open();
  const items = (await result(db.transaction('outbox').objectStore('outbox').getAll())).slice(0, n);
  const tx = db.transaction(['clients', 'entries', 'deleted']);
  const recs = await Promise.all(items.map((it) => result(tx.objectStore(it.col).get(it.id))));
  items.forEach((it, i) => { it.rec = recs[i] ?? null; });
  return items;
}
/** إزالة ما رُفع، إلا إن تغيّر السجل مرة أخرى أثناء الرفع. */
export async function outboxDone(items) {
  const db = await open();
  const tx = db.transaction('outbox', 'readwrite');
  const s = tx.objectStore('outbox');
  for (const it of items) s.get(it.key).onsuccess = (e) => { if (e.target.result?.v === it.v) s.delete(it.key); };
  await done(tx);
}
/** إعادة سجلات إلى صندوق الإرسال (ما رفضه الخادم سابقاً، بعد تغيّر الصلاحيات). */
export async function outboxRequeue(list) {
  if (!list.length) return;
  const db = await open();
  const tx = db.transaction('outbox', 'readwrite');
  for (const { col, id } of list) queue(tx, col, id);
  await done(tx);
}
export async function outboxCount() {
  const db = await open();
  return result(db.transaction('outbox').objectStore('outbox').count());
}

/**
 * دمج تعديلات وصلت من السحابة. السجل الذي له تعديل محلي لم يُرفع بعد يبقى كما هو.
 * removed = سجل حُذف في السحابة. لا تُرسل هذه الكتابة إلى السحابة مرة أخرى.
 */
export async function applyRemote(col, docs) {
  const db = await open();
  const pend = new Set(await result(db.transaction('outbox').objectStore('outbox').getAllKeys()));
  const before = new Map((await result(db.transaction(col).objectStore(col).getAll())).map((r) => [r.id, r]));
  const stable = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v));
  const same = (a, b) => stable(a) === stable(b);
  const changes = [];
  for (const d of docs) {
    if (pend.has(`${col}/${d.id}`)) continue;
    const { syncAt, removed, ...rec } = d;
    const had = before.get(d.id);
    if (removed) { if (had || col === 'clients') changes.push({ id: d.id, del: true }); }
    else if (!had || !same(had, rec)) changes.push({ id: d.id, rec });
  }
  if (!changes.length) return false;
  const stores = col === 'clients' ? ['clients', 'entries'] : [col];
  await write(stores, (tx) => {
    const s = tx.objectStore(col);
    for (const c of changes) {
      if (!c.del) { s.put(c.rec); continue; }
      s.delete(c.id);
      if (col === 'clients') {
        tx.objectStore('entries').index('clientId').openCursor(IDBKeyRange.only(c.id)).onsuccess = (e) => {
          const cur = e.target.result; if (cur) { cur.delete(); cur.continue(); }
        };
      }
    }
  }, true);
  if (col === 'entries') {   // ما أضافه غيري خلال آخر يوم (لا المزامنة الأولى لجهاز جديد)
    const me = current()?.email, recent = Date.now() - 864e5;
    const fresh = changes.filter((c) => !c.del && !before.has(c.id) && c.rec.by && c.rec.by !== me && c.rec.createdAt > recent).map((c) => c.rec);
    if (fresh.length) incoming.forEach((fn) => fn(fresh));
  }
  return true;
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
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/\s+/g, ' ').trim();

/** مفتاح البحث: مثل nameKey، ويتجاهل الهمزة أينما كانت (ؤ ئ ء) ويوحّد الأرقام ٠-٩ مع 0-9. */
export const searchKey = (s) => nameKey(String(s ?? '').replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660))
  .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '');

export class DuplicateNameError extends Error {
  constructor(existing) { super(`يوجد عميل بنفس الاسم: «${existing}»`); this.existing = existing; }
}

/** الاسم مستخدم لعميل آخر؟ يرجع اسم العميل الموجود أو null. */
export async function duplicateName(name, exceptId) {
  const k = nameKey(name);
  return (await allClients()).find((c) => c.id !== exceptId && nameKey(c.name) === k)?.name ?? null;
}

// ---- حماية العميل: الحذف بطلب ينتظر 48 ساعة (التعديل فوري) ----
export const CHANGE_WAIT = 48 * 3600 * 1000;
/** طلب الحذف القائم. طلبات التعديل القديمة أُلغيت، فتُهمل حيث وُجدت. */
export const deleteReq = (c) => (c?.lockReq?.type === 'delete' ? c.lockReq : null);
/** الوقت المتبقي (ms) حتى يصبح الحذف متاحاً، أو 0 إن كان جاهزاً. */
export const changeLeft = (c) => (deleteReq(c) ? Math.max(0, c.lockReq.at + CHANGE_WAIT - Date.now()) : Infinity);

/** تقديم طلب حذف العميل. */
export function requestDelete(id) {
  mustManage();
  return write(['clients'], (tx) => {
    const s = tx.objectStore('clients');
    s.get(id).onsuccess = (e) => { const c = e.target.result; if (c && !deleteReq(c)) { s.put({ ...c, lockReq: { type: 'delete', at: Date.now() } }); queue(tx, 'clients', id); } };
  });
}
export function cancelChange(id) {
  mustManage();
  return write(['clients'], (tx) => {
    const s = tx.objectStore('clients');
    s.get(id).onsuccess = (e) => { const c = e.target.result; if (c) { const { lockReq, ...rest } = c; s.put(rest); queue(tx, 'clients', id); } };
  });
}

/** إنشاء عميل جديد، أو تعديل اسمه وملاحظاته فوراً. */
export async function saveClient({ id, name, notes = '', by = '' }) {
  if (id ? !can.editClient : !can.addClient) throw new Error(NO_PERMISSION);
  const phone = '';
  name = name.replace(/\s+/g, ' ').trim();
  const dup = await duplicateName(name, id);
  if (dup) throw new DuplicateNameError(dup);
  return write(['clients'], (tx) => {
    const store = tx.objectStore('clients');
    const now = Date.now();
    const cid = id || uuid();
    if (id) {
      store.get(id).onsuccess = (e) => {
        const c = e.target.result;
        if (!c || (c.name === name && (c.notes || '') === notes.trim())) return;
        const { lockReq, ...rest } = c;
        store.put({ ...rest, ...(deleteReq(c) ? { lockReq } : {}), name, phone, notes: notes.trim(), updatedAt: now });
        queue(tx, 'clients', id);
      };
    } else {
      store.add({ id: cid, name, phone, notes: notes.trim(), createdAt: now, updatedAt: now, ...(by && !can.manage ? { by } : {}) });
      queue(tx, 'clients', cid);
    }
    return cid;
  });
}
/** بريد العميل ليرى كشف حسابه (email فارغ = إيقاف). showNotes: إظهار ملاحظات القيود له. */
export function setClientEmail(id, email, showNotes = false) {
  mustManage();
  return write(['clients'], (tx) => {
    const s = tx.objectStore('clients');
    s.get(id).onsuccess = (ev) => {
      const c = ev.target.result;
      if (!c) return;
      const { email: _e, showNotes: _n, ...rest } = c;
      s.put({ ...rest, ...(email ? { email, showNotes: !!showNotes } : {}) });
      queue(tx, 'clients', id);
    };
  });
}
/** ترتيب المالك اليدوي للعملاء: ids بالترتيب الجديد. يُكتب ما تغيّر موضعه فقط، ولا يُعد تعديلاً لبيانات العميل. */
export function setClientOrder(ids) {
  mustManage();
  return write(['clients'], (tx) => {
    const s = tx.objectStore('clients');
    ids.forEach((id, order) => {
      s.get(id).onsuccess = (ev) => {
        const c = ev.target.result;
        if (!c || c.order === order) return;
        s.put({ ...c, order });
        queue(tx, 'clients', id);
      };
    });
  });
}
/** سجل الحذف: نسخة من القيد كما كان، مع اسم العميل ووقت الحذف. لا يُمسح أبداً. */
const logDeleted = (tx, entry, clientName, now, reason) => {
  tx.objectStore('deleted').put({ ...entry, clientName: clientName || '', deletedAt: now, reason });
  queue(tx, 'deleted', entry.id);
  queue(tx, 'entries', entry.id);   // يُرفع كقيد محذوف
};

/** حذف العميل وكل قيوده (يتطلب طلب حذف جاهزاً)، مع تسجيل كل قيد محذوف. */
export async function deleteClient(id) {
  mustManage();
  if (changeLeft(await getClient(id)) > 0) throw new Error('حذف العميل يحتاج طلباً ينتظر 48 ساعة.');
  return write(['clients', 'entries', 'deleted'], (tx) => {
    const now = Date.now();
    tx.objectStore('clients').get(id).onsuccess = (ev) => {
      const name = ev.target.result?.name;
      tx.objectStore('clients').delete(id);
      queue(tx, 'clients', id);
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

/** التواريخ المسموحة للقيد الجديد: أمس، اليوم، غداً. */
/** التواريخ المسموحة حسب صلاحية المستخدم: المالك أي تاريخ، والمستخدم المضاف ما حدده له المالك. */
export function entryDateRange(base = new Date()) {
  const d = (n) => ymd(new Date(base.getFullYear(), base.getMonth(), base.getDate() + n));
  const p = perms();
  return { min: p.back < 0 ? '2000-01-01' : d(-p.back), now: d(0), max: p.fwd < 0 ? '2099-12-31' : d(p.fwd), back: p.back, fwd: p.fwd };
}
/** وصف التواريخ المسموحة للمستخدم. */
export function dateRuleText() {
  const { back, fwd } = perms();
  if (back < 0 && fwd < 0) return 'أي تاريخ';
  const part = (n, one, many) => (n < 0 ? `أي يوم ${many}` : n === 0 ? '' : n === 1 ? one : `حتى ${n} أيام ${many}`);
  return ['اليوم', part(back, 'أمس', 'قبله'), part(fwd, 'غداً', 'بعده')].filter(Boolean).join('، ');
}
/** الحد اليومي لكل نوع للعميل الواحد (Infinity = مفتوح للمدير أو حسب صلاحية المستخدم). */
export const dailyLimit = () => (perms().limit < 0 ? Infinity : perms().limit);

/** نوع القيد: qty (قيد كمية بلا مبلغ) أو receipt (سند صرف بمبلغ بلا كمية). القيود القديمة بلا نوع تُعامل حسب محتواها. */
const baseKind = (e) => (e.kind || (e.qty > 0 ? 'qty' : 'receipt'));
/**
 * النوع كما يظهر في التطبيق. «له» (credit، مبالغ قديمة) يُخزَّن سنداً (kind = receipt) مع dir = 'credit'، فتقبله قواعد الخادم كما هي.
 * والسند بلا dir هو سند صرف (مبلغ مسلّم للعميل).
 */
export const kindOf = (e) => (e.dir === 'credit' ? 'credit' : baseKind(e));
const dirOf = (e) => (e.dir === 'credit' ? { dir: 'credit' } : {});
/** سجل التعديلات في النسخة الاحتياطية (بلا بريد من عدّل، فقد تُرسل النسخة إلى غيره). */
const editsOf = (e) => (Array.isArray(e.edits) && e.edits.length ? { edits: e.edits.map(({ by, ...r }) => r) } : {});

// ---- الرقم التسلسلي (sn): لكل عميل تسلسل خاص، وقيود الكمية منفصلة عن سندات الصرف (والمحذوف يحتفظ برقمه) ----
// الحقل القديم no (تسلسل واحد للكل) لم يعد يُستخدم، ويُزال عند إعادة الترقيم.
const snGroup = (r) => `${r.clientId}|${kindOf(r)}`;
async function nextSn(clientId, kind) {
  const [entries, deleted] = await Promise.all([entriesFor(clientId), allDeleted()]);
  return [...entries, ...deleted].filter((e) => e.clientId === clientId && kindOf(e) === kind)
    .reduce((m, e) => Math.max(m, Number(e.sn) || 0), 0) + 1;
}
/**
 * للمالك: يرقّم القيود بلا رقم حسب وقت تسجيلها (داخل تسلسل العميل ونوعه)، ويصلح الرقم المكرر
 * (قيدان سُجّلا على جهازين في نفس الوقت): يبقى الأقدم، ويأخذ الآخر رقماً جديداً.
 */
export async function ensureNumbers() {
  if (!can.manage) return false;
  const [entries, deleted] = await Promise.all([allEntries(), allDeleted()]);
  const all = [...entries.map((r) => ['entries', r]), ...deleted.map((r) => ['deleted', r])]
    .sort(([, a], [, b]) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  const groups = new Map();
  const g = (r) => { const k = snGroup(r); if (!groups.has(k)) groups.set(k, { max: 0, seen: new Set() }); return groups.get(k); };
  for (const [, r] of all) g(r).max = Math.max(g(r).max, Number(r.sn) || 0);
  const fix = [];
  for (const [col, r] of all) {
    const n = Number(r.sn) || 0, x = g(r);
    if (n > 0 && !x.seen.has(n)) { x.seen.add(n); continue; }
    fix.push([col, r]);
  }
  if (!fix.length) return false;
  await write(['entries', 'deleted'], (tx) => {
    for (const [col, r] of fix) { const { no, ...rest } = r; tx.objectStore(col).put({ ...rest, sn: ++g(r).max }); queue(tx, col, r.id); }
  });
  return true;
}

export async function addEntry({ clientId, kind, date, qty = 0, amount = 0, note = '', by = '' }) {
  if (!(kind in KINDS) && kind !== 'credit') throw new Error('نوع الإدخال غير معروف.');
  if (!can.addKind(kind)) throw new Error(NO_PERMISSION);
  const { min, max } = entryDateRange();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < min || date > max) throw new Error(`التاريخ المسموح لك: ${dateRuleText()}.`);
  if (kind === 'qty') { if (!(Number(qty) > 0)) throw new Error('الكمية يجب أن تكون أكبر من صفر.'); amount = 0; }
  else { if (!(Number(amount) > 0)) throw new Error('المبلغ يجب أن يكون أكبر من صفر.'); qty = 0; }
  const limit = dailyLimit();
  const sameDay = (await entriesFor(clientId)).filter((e) => e.date === date && kindOf(e) === kind).length;
  if (sameDay >= limit) throw new Error(`لا يمكن إضافة أكثر من ${limit} ${kind === 'qty' ? 'قيود' : 'سندات'} للعميل في اليوم.`);
  const sn = await nextSn(clientId, kind);
  await write(['entries', 'clients'], (tx) => {
    const now = Date.now();
    const id = uuid();
    tx.objectStore('entries').add({ id, sn, clientId, ...(kind === 'credit' ? { kind: 'receipt', dir: 'credit' } : { kind }), date, qty: Math.round(qty * 100) / 100,
      amount: toMinor(amount), note: note.trim(), createdAt: now, updatedAt: now, ...(by ? { by } : {}) });
    queue(tx, 'entries', id);
    touchClient(tx, clientId, now);
  });
  return sn;
}

/**
 * تعديل التاريخ والقيمة والملاحظة (النوع والعميل والرقم التسلسلي ثابتة).
 * القيم السابقة تُحفظ في edits: [{at, by, date, qty, amount, note}] فيبقى أثر كل تعديل. يرجع false إن لم يتغير شيء.
 */
export async function updateEntry(id, { date, qty = 0, amount = 0, note = '' }) {
  const cur = await getEntry(id);
  if (!cur) throw new Error('هذا القيد لم يعد موجوداً.');
  const kind = kindOf(cur);
  if (!can.editEntry(cur, kind)) throw new Error(NO_PERMISSION);
  const next = { date, qty: kind === 'qty' ? Math.round(Number(qty) * 100) / 100 : 0, amount: kind === 'qty' ? 0 : toMinor(amount), note: note.trim() };
  if (kind === 'qty' ? !(next.qty > 0) : !(next.amount > 0)) throw new Error(`${kind === 'qty' ? 'الكمية يجب أن تكون' : 'المبلغ يجب أن يكون'} أكبر من صفر.`);
  if (date !== cur.date) {   // التاريخ القديم يبقى مقبولاً، والجديد ضمن المسموح للمستخدم وحده اليومي
    const { min, max } = entryDateRange();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || date < min || date > max) throw new Error(`التاريخ المسموح لك: ${dateRuleText()}.`);
    const sameDay = (await entriesFor(cur.clientId)).filter((e) => e.id !== id && e.date === date && kindOf(e) === kind).length;
    if (sameDay >= dailyLimit()) throw new Error(`وصل العميل للحد اليومي (${dailyLimit()}) في هذا التاريخ.`);
  }
  if (Object.keys(next).every((k) => next[k] === (cur[k] ?? ''))) return false;
  await write(['entries', 'clients'], (tx) => {
    const now = Date.now(), s = tx.objectStore('entries');
    s.get(id).onsuccess = (ev) => {
      const e = ev.target.result;
      if (!e) return;   // حُذف في هذه اللحظة
      const old = { at: now, by: current()?.email || '', date: e.date, qty: e.qty, amount: e.amount, note: e.note || '' };
      s.put({ ...e, ...next, updatedAt: now, edits: [...(e.edits || []), old] });
      queue(tx, 'entries', id);
      touchClient(tx, e.clientId, now);
    };
  });
  return true;
}

/** حذف نهائي لقيد أو أكثر دفعة واحدة (كلها أو لا شيء): لا يمكن الاستعادة، ويبقى أثرها في سجل الحذف. */
export function deleteEntries(entries) {
  mustManage();
  return write(['entries', 'clients', 'deleted'], (tx) => {
    const now = Date.now();
    for (const entry of entries) {
      tx.objectStore('clients').get(entry.clientId).onsuccess = (ev) => {
        logDeleted(tx, entry, ev.target.result?.name, now, 'entry');
        tx.objectStore('entries').delete(entry.id);
        touchClient(tx, entry.clientId, now);
      };
    }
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

/** only: مجموعة معرّفات عملاء لنسخة جزئية (العملاء وقيودهم فقط، بلا سجل المحذوفات). */
export async function makeSnapshot(only = null) {
  let [clients, entries, deleted] = await Promise.all([allClients(), allEntries(), allDeleted()]);
  if (only) {
    clients = clients.filter((c) => only.has(c.id));
    entries = entries.filter((e) => only.has(e.clientId));
    deleted = [];
  }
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
        ...(c.order != null ? { order: c.order } : {}),
        ...(deleteReq(c) ? { changeRequest: { type: 'delete', requestedAt: iso(c.lockReq.at) } } : {}),
        createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
        entries: byClient.get(c.id)
          .sort((a, b) => (a.date + a.createdAt).localeCompare(b.date + b.createdAt))
          .map((e) => ({
            id: e.id.toUpperCase(), ...(e.sn ? { sn: e.sn } : {}), kind: baseKind(e), ...dirOf(e),
            date: iso(new Date(parseYmd(e.date).getTime() + 12 * 3600e3).getTime()), // منتصف النهار لتفادي انزياح المنطقة الزمنية
            quantity: e.qty,
            amountReceived: (e.amount / 100).toFixed(2).replace(/\.?0+$/, '') || '0',
            note: e.note, ...editsOf(e),
            createdAt: iso(e.createdAt), updatedAt: iso(e.updatedAt),
          })),
      })),
    // سجل القيود المحذوفة (حقل إضافي؛ تتجاهله النسخ الأقدم من التطبيق).
    deletedEntries: deleted.sort((a, b) => a.deletedAt - b.deletedAt).map((d) => ({
      id: d.id.toUpperCase(), ...(d.sn ? { sn: d.sn } : {}), kind: baseKind(d), ...dirOf(d), clientID: d.clientId.toUpperCase(), clientName: d.clientName,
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
  mustManage();
  validateSnapshot(snapshot);
  const deletedIds = new Set((await allDeleted()).map((d) => d.id));
  const [oldClients, oldEntries] = await Promise.all([allClients(), allEntries()]);
  // بريد العميل ليس في النسخ (قد تُرسل لغيرك): يبقى لمن له بريد الآن.
  const mails = new Map(oldClients.filter((c) => c.email).map((c) => [c.id, { email: c.email, showNotes: !!c.showNotes }]));
  // نسخة أقدم بلا أي ترتيب: يبقى الترتيب الحالي
  const orders = new Map(snapshot.clients.some((c) => c.order != null) ? [] : oldClients.map((c) => [c.id, c.order]));
  return write(['clients', 'entries', 'deleted'], (tx) => {
    const cs = tx.objectStore('clients'), es = tx.objectStore('entries'), ds = tx.objectStore('deleted');
    // المزامنة: كل ما كان قبل الاستعادة وكل ما بعدها يُرفع (الغائب يُرفع كمحذوف).
    for (const c of oldClients) queue(tx, 'clients', c.id);
    for (const e of oldEntries) queue(tx, 'entries', e.id);
    for (const d of snapshot.deletedEntries ?? []) {
      const id = String(d.id).toLowerCase();
      deletedIds.add(id);
      queue(tx, 'deleted', id);
      ds.put({ id, ...(d.sn ? { sn: Number(d.sn) } : {}), ...(d.kind ? { kind: d.kind } : {}), ...dirOf(d), clientId: String(d.clientID).toLowerCase(), clientName: d.clientName ?? '', date: ymd(new Date(Date.parse(d.date))),
        qty: Number(d.quantity) || 0, amount: toMinor(Number(d.amountReceived) || 0), note: d.note ?? '',
        createdAt: Date.parse(d.createdAt) || 0, updatedAt: Date.parse(d.createdAt) || 0,
        deletedAt: Date.parse(d.deletedAt) || Date.now(), reason: d.reason || 'entry' });
    }
    cs.clear(); es.clear();
    for (const c of snapshot.clients) {
      const cid = String(c.id).toLowerCase();
      const req = c.changeRequest?.type === 'delete' && Date.parse(c.changeRequest.requestedAt) ? { lockReq: { type: 'delete', at: Date.parse(c.changeRequest.requestedAt) } } : {};
      const order = c.order ?? orders.get(cid);
      queue(tx, 'clients', cid);
      cs.put({ id: cid, name: c.name ?? '', phone: '', notes: c.notes ?? '', ...(order != null ? { order: Number(order) || 0 } : {}), ...req, ...(mails.get(cid) || {}),
        createdAt: Date.parse(c.createdAt) || Date.now(), updatedAt: Date.parse(c.updatedAt) || Date.now() });
      for (const e of c.entries ?? []) {
        if (deletedIds.has(String(e.id).toLowerCase())) continue;
        queue(tx, 'entries', String(e.id).toLowerCase());
        es.put({ id: String(e.id).toLowerCase(), ...(e.sn ? { sn: Number(e.sn) } : {}), ...(e.kind ? { kind: e.kind } : {}), ...dirOf(e), ...editsOf(e), clientId: cid, date: ymd(new Date(Date.parse(e.date))),
          qty: Number(e.quantity) || 0, amount: toMinor(Number(e.amountReceived) || 0), note: e.note ?? '',
          createdAt: Date.parse(e.createdAt) || Date.now(), updatedAt: Date.parse(e.updatedAt) || Date.now() });
      }
    }
  });
}

/**
 * دمج نسخة مع البيانات الحالية دون حذف أي شيء: يُضاف الجديد فقط.
 * العميل نفسه (بنفس المعرّف أو نفس الاسم) لا يتكرر، وتُضاف إليه قيوده الجديدة.
 * القيد المكرر (نفس المعرّف، أو نفس المحتوى ووقت التسجيل) يُتجاوز، والقيد المحذوف سابقاً لا يعود.
 */
export async function mergeSnapshot(snapshot) {
  mustManage();
  validateSnapshot(snapshot);
  const [clients, entries, deleted] = await Promise.all([allClients(), allEntries(), allDeleted()]);
  const byId = new Map(clients.map((c) => [c.id, c]));
  const byName = new Map(clients.map((c) => [nameKey(c.name), c]));
  const entryIds = new Set(entries.map((e) => e.id)), deletedIds = new Set(deleted.map((d) => d.id));
  const sig = (e) => [e.clientId, e.date, kindOf(e), e.qty, e.amount, e.note || '', e.createdAt].join('|');
  const sigs = new Set(entries.map(sig));
  const newClients = [], newEntries = [];
  let skipped = 0, sameClients = 0;
  for (const c of snapshot.clients) {
    const id = String(c.id).toLowerCase(), name = String(c.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    let target = byId.get(id) || byName.get(nameKey(name));
    if (target) sameClients++;
    else {
      target = { id, name, phone: '', notes: c.notes ?? '', createdAt: Date.parse(c.createdAt) || Date.now(), updatedAt: Date.parse(c.updatedAt) || Date.now() };
      newClients.push(target); byId.set(id, target); byName.set(nameKey(name), target);
    }
    for (const e of c.entries ?? []) {
      const eid = String(e.id).toLowerCase();
      const rec = { id: eid, ...(e.kind ? { kind: e.kind } : {}), ...dirOf(e), ...editsOf(e), clientId: target.id, date: ymd(new Date(Date.parse(e.date))),
        qty: Number(e.quantity) || 0, amount: toMinor(Number(e.amountReceived) || 0), note: e.note ?? '',
        createdAt: Date.parse(e.createdAt) || Date.now(), updatedAt: Date.parse(e.updatedAt) || Date.now() };
      if (entryIds.has(eid) || deletedIds.has(eid) || sigs.has(sig(rec))) { skipped++; continue; }
      entryIds.add(eid); sigs.add(sig(rec)); newEntries.push(rec);
    }
  }
  // ترقيم الجديد: يكمل تسلسل كل عميل ونوع
  const max = new Map();
  for (const e of [...entries, ...deleted]) max.set(snGroup(e), Math.max(max.get(snGroup(e)) || 0, Number(e.sn) || 0));
  newEntries.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  for (const e of newEntries) { const k = snGroup(e); max.set(k, (max.get(k) || 0) + 1); e.sn = max.get(k); }
  if (newClients.length || newEntries.length) {
    await write(['clients', 'entries'], (tx) => {
      for (const c of newClients) { tx.objectStore('clients').put(c); queue(tx, 'clients', c.id); }
      for (const e of newEntries) { tx.objectStore('entries').put(e); queue(tx, 'entries', e.id); }
    });
  }
  const names = new Map([...byId.values()].map((c) => [c.id, c.name]));
  const isNew = new Set(newClients.map((c) => c.id));
  const per = new Map();
  for (const e of newEntries) {
    const r = per.get(e.clientId) || { name: names.get(e.clientId) || '—', isNew: isNew.has(e.clientId), qty: 0, amount: 0, credit: 0, n: 0 };
    r.n++; r.qty += e.qty; if (e.dir === 'credit') r.credit += e.amount; else r.amount += e.amount; per.set(e.clientId, r);
  }
  for (const c of newClients) if (!per.has(c.id)) per.set(c.id, { name: c.name, isNew: true, qty: 0, amount: 0, credit: 0, n: 0 });
  const rows = [...per.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return { clients: newClients.length, sameClients, entries: newEntries.length, skipped, rows };
}

/** ملخص نسخة (لتقرير الاستبدال): لكل عميل عدد قيوده ومجموع الكمية والمبلغ. */
export function snapshotSummary(snapshot) {
  const rows = (snapshot.clients || []).map((c) => {
    const es = c.entries || [];
    return { name: String(c.name ?? ''), isNew: true, n: es.length,
      qty: es.reduce((s, e) => s + (Number(e.quantity) || 0), 0),
      amount: es.reduce((s, e) => s + (e.dir === 'credit' ? 0 : toMinor(Number(e.amountReceived) || 0)), 0),
      credit: es.reduce((s, e) => s + (e.dir === 'credit' ? toMinor(Number(e.amountReceived) || 0) : 0), 0) };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return { clients: rows.length, entries: rows.reduce((s, r) => s + r.n, 0), skipped: 0, rows };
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
