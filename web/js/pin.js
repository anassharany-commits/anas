// قفل التطبيق برمز PIN (4 أرقام) لكل حساب على هذا الجهاز.
// يُطلب الرمز عند كل فتح للتطبيق، وبعد ساعة من عدم الاستخدام.
// الرمز لا يُحفظ نصاً: تُحفظ بصمته (PBKDF2-SHA256 مع ملح عشوائي).
import { key, current } from './account.js';

export const LENGTH = 4;
const IDLE_MS = 60 * 60 * 1000;          // ساعة
const ITER = 150000;
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pin, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, k, 256));
}

export const enabled = () => !!localStorage.getItem(key('pin'));

export async function setPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  localStorage.setItem(key('pin'), JSON.stringify({ v: 1, salt: b64(salt), hash: await derive(pin, salt) }));
  resetFails();
  markActive();
}
export function clearPin() { localStorage.removeItem(key('pin')); resetFails(); }

// ---- المحاولات الخاطئة: بعد 5 محاولات انتظار متزايد ----
const FAILS = () => key('pin.fails'), UNTIL = () => key('pin.until');
export const waitMs = () => Math.max(0, Number(localStorage.getItem(UNTIL()) || 0) - Date.now());
function resetFails() { localStorage.removeItem(FAILS()); localStorage.removeItem(UNTIL()); }
function registerFail() {
  const n = Number(localStorage.getItem(FAILS()) || 0) + 1;
  localStorage.setItem(FAILS(), String(n));
  if (n >= 5) localStorage.setItem(UNTIL(), String(Date.now() + [30, 60, 300, 900][Math.min(n - 5, 3)] * 1000));
  return n;
}

/** التحقق من الرمز مع احتساب المحاولات الخاطئة. يرجع '' عند النجاح أو نص الخطأ. */
export async function verify(pin) {
  if (waitMs()) return lockoutText();
  const s = JSON.parse(localStorage.getItem(key('pin')) || 'null');
  if (!s) return '';
  if ((await derive(pin, unb64(s.salt))) === s.hash) { resetFails(); return ''; }
  const n = registerFail();
  return waitMs() ? lockoutText() : `رمز غير صحيح${n >= 3 ? ` — بقي ${5 - n} ${5 - n === 1 ? 'محاولة' : 'محاولات'} قبل الانتظار` : ''}`;
}
function lockoutText() {
  const s = Math.ceil(waitMs() / 1000);
  return `محاولات كثيرة خاطئة. حاول بعد ${s >= 60 ? `${Math.ceil(s / 60)} دقيقة` : `${s} ثانية`}.`;
}

// ---- لوحة الأرقام (تُستخدم في شاشة القفل وفي الإعدادات) ----
/**
 * pad(host, { title, sub, foot, onSubmit(pin) → Promise<string|void> })
 * onSubmit يرجع نص خطأ لإعادة المحاولة، أو لا شيء عند النجاح.
 * يرجع { set(title, sub, err) } لتغيير العنوان بين الخطوات.
 */
export function pad(host, opts) {
  let digits = '', busy = false;
  host.innerHTML = `<div class="pin">
    <img class="pin-logo" src="icons/icon-192.png" alt="" width="64" height="64">
    <h2 class="pin-title"></h2><p class="muted sm pin-sub"></p>
    <div class="pin-dots" aria-hidden="true">${'<span></span>'.repeat(LENGTH)}</div>
    <p class="pin-err" role="alert"></p>
    <div class="pin-keys" dir="ltr">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-k="${n}">${n}</button>`).join('')}
      <span></span><button type="button" data-k="0">0</button><button type="button" data-k="del" aria-label="مسح">⌫</button></div>
    <div class="pin-foot">${opts.foot || ''}</div></div>`;
  const $ = (s) => host.querySelector(s);
  const dots = [...host.querySelectorAll('.pin-dots span')];
  const show = () => dots.forEach((d, i) => d.classList.toggle('on', i < digits.length));
  const set = (title, sub = '', err = '') => { $('.pin-title').textContent = title; $('.pin-sub').textContent = sub; $('.pin-err').textContent = err; digits = ''; show(); };
  set(opts.title, opts.sub);

  // عدّاد الانتظار بعد المحاولات الكثيرة
  const tick = setInterval(() => {
    if (!host.isConnected) { clearInterval(tick); return; }
    const w = waitMs();
    host.querySelector('.pin-keys').classList.toggle('off', !!w && !!opts.lockout);
    if (opts.lockout && w) $('.pin-err').textContent = lockoutText();
  }, 1000);

  const press = async (k) => {
    if (busy) return;
    if (opts.lockout && waitMs()) { $('.pin-err').textContent = lockoutText(); return; }
    if (k === 'del') { digits = digits.slice(0, -1); show(); return; }
    if (digits.length >= LENGTH) return;
    digits += k; show(); $('.pin-err').textContent = '';
    if (digits.length < LENGTH) return;
    busy = true;
    const entered = digits;
    const err = await opts.onSubmit(entered);
    busy = false;
    if (err) {
      host.querySelector('.pin').classList.remove('shake'); void host.offsetWidth;
      host.querySelector('.pin').classList.add('shake');
      digits = ''; show(); $('.pin-err').textContent = err;
    }
  };
  host.querySelector('.pin-keys').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) press(b.dataset.k); });
  const onKey = (e) => {
    if (!host.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del');
  };
  document.addEventListener('keydown', onKey);
  return { set };
}

// ---- القفل التلقائي ----
let lockEl = null, onForgot = null;
const ACTIVE = 'pin.active';                 // sessionStorage: آخر نشاط في هذه الجلسة
function markActive() { if (!lockEl) sessionStorage.setItem(ACTIVE, String(Date.now())); }
const idleTooLong = () => Date.now() - Number(sessionStorage.getItem(ACTIVE) || 0) >= IDLE_MS;

export const isLocked = () => !!lockEl;

export function lock() {
  if (lockEl || !enabled()) return;
  lockEl = document.createElement('div');
  lockEl.className = 'pin-lock';
  document.body.appendChild(lockEl);
  document.body.classList.add('pin-locked');
  document.activeElement?.blur?.();
  const s = current();
  pad(lockEl, {
    title: 'أدخل رمز PIN', sub: s?.email || '', lockout: true,
    foot: '<button type="button" class="btn-link" data-forgot>نسيت الرمز؟</button>',
    onSubmit: async (p) => {
      const err = await verify(p);
      if (err) return err;
      lockEl.remove(); lockEl = null;
      document.body.classList.remove('pin-locked');
      markActive();
    },
  });
  lockEl.querySelector('[data-forgot]').onclick = () => onForgot?.();
}

/**
 * يُستدعى عند الإقلاع بعد التأكد من الحساب وقبل عرض البيانات.
 * يقفل فوراً عند كل فتح جديد للتطبيق (جلسة جديدة) أو إذا مرت ساعة بلا استخدام.
 */
export function init(forgot, { fresh = true } = {}) {
  onForgot = forgot;
  // fresh = فتح عادي للتطبيق (ليس عودة من صفحة Google) ← يُطلب الرمز دائماً.
  if (enabled() && (fresh || idleTooLong())) lock(); else markActive();
  let last = 0;
  const activity = () => { const n = Date.now(); if (n - last > 15000) { last = n; markActive(); } };
  ['pointerdown', 'keydown', 'touchstart'].forEach((t) => document.addEventListener(t, activity, { passive: true, capture: true }));
  const check = () => { if (enabled() && !lockEl && idleTooLong()) lock(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('pageshow', check);
  setInterval(check, 30000);
}
