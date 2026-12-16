// أدوات عامة: تنسيق، أرقام عربية، تواريخ، تهريب HTML.

export const settings = {
  get currency() { return localStorage.getItem('set.currency') || 'SAR'; },
  set currency(v) { localStorage.setItem('set.currency', v); },
  get digits() { return localStorage.getItem('set.digits') || 'latn'; }, // latn | arab
  set digits(v) { localStorage.setItem('set.digits', v); },
  get weekStart() { return Number(localStorage.getItem('set.weekStart') ?? 6); }, // 6 = السبت
  set weekStart(v) { localStorage.setItem('set.weekStart', String(v)); },
};

export const CURRENCIES = ['SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'EGP', 'JOD', 'IQD',
  'MAD', 'DZD', 'TND', 'LYD', 'SDG', 'YER', 'SYP', 'LBP', 'USD', 'EUR'];

const locale = () => `ar-u-nu-${settings.digits}`;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// المبالغ تُخزَّن أعداداً صحيحة بالوحدة الصغرى (هللة/سنت) لتفادي أخطاء الكسور العشرية.
export const toMinor = (n) => Math.round(n * 100);
export const fromMinor = (m) => m / 100;

export function money(minor) {
  try {
    return new Intl.NumberFormat(locale(), {
      style: 'currency', currency: settings.currency,
      minimumFractionDigits: 0, maximumFractionDigits: 2,
    }).format(fromMinor(minor));
  } catch { return `${fromMinor(minor).toFixed(2)} ${settings.currency}`; }
}

export const num = (n, max = 2) =>
  new Intl.NumberFormat(locale(), { maximumFractionDigits: max }).format(n);

export const pct = (v) => v == null ? '—'
  : `${v >= 0 ? '▲' : '▼'} ${new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1 }).format(Math.abs(v))}`;

/** يحوّل ما يكتبه المستخدم إلى رقم؛ يدعم ٠-٩ و ۰-۹ والفاصلة العربية ٫. يعيد null إن كان غير صالح. */
export function parseNumber(input) {
  let s = '';
  for (const ch of String(input ?? '')) {
    const c = ch.codePointAt(0);
    if (c >= 0x0660 && c <= 0x0669) s += String(c - 0x0660);
    else if (c >= 0x06F0 && c <= 0x06F9) s += String(c - 0x06F0);
    else if (ch === '٫' || ch === ',') s += '.';
    else if (ch === '٬' || /\s/.test(ch)) continue;
    else s += ch;
  }
  if (s === '') return 0;
  if (!/^\d*\.?\d*$/.test(s) || s === '.') return null;
  return Number(s);
}

// ---- التواريخ (بالتوقيت المحلي، بصيغة YYYY-MM-DD) ----
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const today = () => ymd(new Date());

export function startOfWeek(date, weekStart = settings.weekStart) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() - weekStart + 7) % 7));
  return d;
}
export const startOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);

export const fmtDate = (s, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  parseYmd(s).toLocaleDateString(`ar-u-ca-gregory-nu-${settings.digits}`, opts);

export const fmtDateTime = (ms) => ms
  ? new Date(ms).toLocaleString(`ar-u-ca-gregory-nu-${settings.digits}`, { dateStyle: 'medium', timeStyle: 'short' })
  : '—';

export function relTime(ms) {
  if (!ms) return '—';
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const s = Math.round((ms - Date.now()) / 1000);
  const a = Math.abs(s);
  if (a < 60) return rtf.format(s, 'second');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

export const uuid = () => crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15);
    return (c === 'x' ? r : (r & 3) | 8).toString(16);
  });

export async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
