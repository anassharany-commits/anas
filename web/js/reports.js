// محرك التقارير الأسبوعية والشهرية (التواريخ نصوص YYYY-MM-DD تُقارن معجمياً).
import { ymd, startOfWeek, startOfMonth, addDays, addMonths, parseYmd, settings, fmtDate } from './util.js';

export function periodStart(period, date = new Date()) {
  return period === 'week' ? startOfWeek(date) : startOfMonth(date);
}
export function periodEnd(period, start) {
  return period === 'week' ? addDays(start, 7) : addMonths(start, 1);
}
export function currentRange(period) {
  const s = periodStart(period);
  return { from: ymd(s), to: ymd(periodEnd(period, s)) };
}

/** مبلغ قديم من نوع «له»: يُعرض ولا يدخل في أي مجموع. أي سند آخر مبلغ «مسلّم له» (سند صرف). */
export const isCredit = (e) => e.dir === 'credit';

/** amount = المسلّم له (سندات الصرف فقط). */
export function summarize(entries, from, to) {
  const s = { from, to, amount: 0, qty: 0, count: 0, days: 0 };
  const days = new Set();
  for (const e of entries) {
    if (e.date < from || (to && e.date >= to)) continue;
    if (!isCredit(e)) s.amount += e.amount;
    s.qty += e.qty; s.count++; days.add(e.date);
  }
  s.qty = Math.round(s.qty * 100) / 100;
  s.days = days.size;
  return s;
}

/** آخر count فترات (بما فيها الحالية) بترتيب زمني تصاعدي، تشمل الفارغة. */
export function series(entries, period, count = 12) {
  const out = [];
  let start = periodStart(period);
  for (let i = 0; i < count; i++) {
    out.unshift(summarize(entries, ymd(start), ymd(periodEnd(period, start))));
    start = period === 'week' ? addDays(start, -7) : addMonths(start, -1);
  }
  return out;
}

/**
 * فترة يحددها المستخدم من تاريخ إلى تاريخ (شاملة اليومين).
 * التقسيم يومي حتى 62 يوماً، وشهري لما هو أطول.
 * prev = فترة سابقة بنفس الطول للمقارنة.
 */
export function customSeries(entries, from, toInclusive) {
  const end = ymd(addDays(parseYmd(toInclusive), 1));
  const days = Math.max(1, Math.round((parseYmd(end) - parseYmd(from)) / 864e5));
  const unit = days <= 62 ? 'day' : 'month';
  const list = [];
  let s = unit === 'day' ? parseYmd(from) : startOfMonth(parseYmd(from));
  while (ymd(s) < end) {
    const next = unit === 'day' ? addDays(s, 1) : addMonths(s, 1);
    const a = ymd(s) < from ? from : ymd(s);
    const b = ymd(next) > end ? end : ymd(next);
    list.push(summarize(entries, a, b));
    s = next;
  }
  return {
    unit, days, list,
    total: summarize(entries, from, end),
    prev: summarize(entries, ymd(addDays(parseYmd(from), -days)), from),
  };
}

export function ranking(entries, clientsById, from, to) {
  const m = new Map();
  for (const e of entries) {
    if (e.date < from || e.date >= to) continue;
    const t = m.get(e.clientId) || { name: clientsById.get(e.clientId)?.name ?? '—', amount: 0, qty: 0, count: 0 };
    if (!isCredit(e)) t.amount += e.amount;
    t.qty += e.qty; t.count++;
    m.set(e.clientId, t);
  }
  return [...m.values()].sort((a, b) => b.amount - a.amount || b.qty - a.qty);
}

export const change = (cur, prev) => prev ? (cur - prev) / prev : null;

export function label(s, period, short = false) {
  const loc = `ar-u-ca-gregory-nu-${settings.digits}`;
  const start = parseYmd(s.from);
  if (period === 'day') return short ? start.toLocaleDateString(loc, { day: 'numeric', month: 'short' }) : fmtDate(s.from, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if (period === 'month') return start.toLocaleDateString(loc, short ? { month: 'short' } : { month: 'long', year: 'numeric' });
  const last = addDays(parseYmd(s.to), -1);
  const o = { day: 'numeric', month: 'short' };
  return short ? start.toLocaleDateString(loc, o) : `${start.toLocaleDateString(loc, o)} – ${last.toLocaleDateString(loc, o)}`;
}

/** ترتيب العملاء: name أبجدي · recent آخر حركة · count/qty/amount الأعلى أولاً · manual ترتيب المالك (والجديد في الآخر). */
export function sortClients(clients, entries, by) {
  const byName = (a, b) => a.name.localeCompare(b.name, 'ar');
  if (by === 'manual') return [...clients].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || byName(a, b));
  const val = { count: () => 1, qty: (e) => e.qty || 0, amount: (e) => (isCredit(e) ? 0 : e.amount || 0), recent: (e) => e.createdAt || 0 }[by];
  if (!val) return [...clients].sort(byName);
  const m = new Map();
  for (const e of entries) m.set(e.clientId, by === 'recent' ? Math.max(m.get(e.clientId) || 0, val(e)) : (m.get(e.clientId) || 0) + val(e));
  return [...clients].sort((a, b) => (m.get(b.id) || 0) - (m.get(a.id) || 0) || byName(a, b));
}
