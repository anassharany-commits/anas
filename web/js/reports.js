// محرك التقارير الأسبوعية والشهرية (التواريخ نصوص YYYY-MM-DD تُقارن معجمياً).
import { ymd, startOfWeek, startOfMonth, addDays, addMonths, parseYmd, settings } from './util.js';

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

export function summarize(entries, from, to) {
  const s = { from, to, amount: 0, qty: 0, count: 0, days: 0 };
  const days = new Set();
  for (const e of entries) {
    if (e.date < from || (to && e.date >= to)) continue;
    s.amount += e.amount; s.qty += e.qty; s.count++; days.add(e.date);
  }
  s.qty = Math.round(s.qty * 100) / 100;
  s.days = days.size;
  s.avgPerDay = s.days ? Math.round(s.amount / s.days) : 0;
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

export function ranking(entries, clientsById, from, to) {
  const m = new Map();
  for (const e of entries) {
    if (e.date < from || e.date >= to) continue;
    const t = m.get(e.clientId) || { name: clientsById.get(e.clientId)?.name ?? '—', amount: 0, qty: 0, count: 0 };
    t.amount += e.amount; t.qty += e.qty; t.count++;
    m.set(e.clientId, t);
  }
  return [...m.values()].sort((a, b) => b.amount - a.amount);
}

export const change = (cur, prev) => prev ? (cur - prev) / prev : null;

export function label(s, period, short = false) {
  const loc = `ar-u-ca-gregory-nu-${settings.digits}`;
  const start = parseYmd(s.from);
  if (period === 'month') return start.toLocaleDateString(loc, short ? { month: 'short' } : { month: 'long', year: 'numeric' });
  const last = addDays(parseYmd(s.to), -1);
  const o = { day: 'numeric', month: 'short' };
  return short ? start.toLocaleDateString(loc, o) : `${start.toLocaleDateString(loc, o)} – ${last.toLocaleDateString(loc, o)}`;
}

/** CSV مع BOM ليفتحه Excel بالعربية بشكل صحيح. */
export function csv(list, period, title) {
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [[title], ['الفترة', 'من', 'إلى', 'عدد القيود', 'أيام النشاط', 'إجمالي الكمية', 'إجمالي المبلغ', 'متوسط يوم النشاط']];
  for (const s of [...list].reverse()) {
    rows.push([label(s, period), s.from, ymd(addDays(parseYmd(s.to), -1)), s.count, s.days, s.qty,
      (s.amount / 100).toFixed(2), (s.avgPerDay / 100).toFixed(2)]);
  }
  return '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n');
}
