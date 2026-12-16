// تسجيل دخول Google (OAuth بإعادة التوجيه، يعمل داخل تطبيق الشاشة الرئيسية على iOS)
// + عميل REST لـ Google Drive داخل appDataFolder (مجلد مخفي خاص بالتطبيق).
import { CONFIG } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FIELDS = 'id,name,modifiedTime,size';

export class DriveError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const auth = {
  get configured() { return !!CONFIG.googleClientId && !CONFIG.googleClientId.startsWith('YOUR_'); },
  get linked() { return localStorage.getItem('auth.linked') === '1'; },
  get email() { return localStorage.getItem('auth.email') || ''; },
  get token() {
    const t = localStorage.getItem('auth.token');
    const exp = Number(localStorage.getItem('auth.exp') || 0);
    return t && Date.now() < exp - 60_000 ? t : null;
  },

  /** ينتقل إلى صفحة Google. silent=true: دون أي واجهة إن سبقت الموافقة. */
  signIn({ silent = false } = {}) {
    if (!this.configured) throw new Error('لم يُضبط Google Client ID في config.js');
    const state = crypto.randomUUID();
    sessionStorage.setItem('auth.state', state);
    sessionStorage.setItem('auth.returnTo', location.hash || '#/');
    const p = new URLSearchParams({
      client_id: CONFIG.googleClientId,
      redirect_uri: location.origin + location.pathname.replace(/index\.html$/, ''),
      response_type: 'token',
      scope: SCOPE + ' email',
      include_granted_scopes: 'true',
      state,
    });
    if (silent) p.set('prompt', 'none');
    if (this.email) p.set('login_hint', this.email);
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
  },

  /** يلتقط الرمز عند العودة من Google. يعيد {ok, error, wasSilent}. */
  async handleRedirect() {
    if (!location.hash.includes('access_token=') && !location.hash.includes('error=')) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    const expected = sessionStorage.getItem('auth.state');
    const returnTo = sessionStorage.getItem('auth.returnTo') || '#/';
    sessionStorage.removeItem('auth.state');
    history.replaceState(null, '', location.pathname + returnTo);   // إزالة الرمز من الرابط فوراً
    if (!expected || p.get('state') !== expected) return { ok: false, error: 'طلب تسجيل دخول غير صالح.' };
    if (p.get('error')) return { ok: false, error: p.get('error') };
    if (!(p.get('scope') || '').includes(SCOPE)) return { ok: false, error: 'لم تُمنح صلاحية Google Drive.' };

    localStorage.setItem('auth.token', p.get('access_token'));
    localStorage.setItem('auth.exp', String(Date.now() + Number(p.get('expires_in') || 3600) * 1000));
    const wasLinked = this.linked;
    localStorage.setItem('auth.linked', '1');
    try {
      const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo',
        { headers: { Authorization: 'Bearer ' + p.get('access_token') } });
      if (r.ok) {
        const info = await r.json();
        if (info.email && info.email !== this.email) localStorage.setItem('auth.accountChanged', '1');
        localStorage.setItem('auth.email', info.email || '');
      }
    } catch { /* غير حرج */ }
    return { ok: true, firstLink: !wasLinked };
  },

  clearToken() { localStorage.removeItem('auth.token'); localStorage.removeItem('auth.exp'); },

  signOut() {
    const t = localStorage.getItem('auth.token');
    if (t) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST' }).catch(() => {});
    for (const k of ['auth.token', 'auth.exp', 'auth.linked', 'auth.email', 'drive.ids']) localStorage.removeItem(k);
  },
};

async function send(url, init = {}) {
  const token = auth.token;
  if (!token) throw new DriveError(401, 'انتهت جلسة Google');
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + token } });
  if (r.status === 401) auth.clearToken();
  if (!r.ok) throw new DriveError(r.status, `Google Drive: ${r.status}`);
  return r;
}

const ids = () => JSON.parse(localStorage.getItem('drive.ids') || '{}');
const setId = (name, id) => {
  const m = ids(); if (id) m[name] = id; else delete m[name];
  localStorage.setItem('drive.ids', JSON.stringify(m));
};

export const drive = {
  async list() {
    const q = new URLSearchParams({ spaces: 'appDataFolder', fields: `files(${FIELDS})`, orderBy: 'modifiedTime desc', pageSize: '200' });
    return (await (await send(`${API}/files?${q}`)).json()).files || [];
  },

  async find(name) {
    const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${name}' and trashed = false`, fields: `files(${FIELDS})`, pageSize: '1' });
    return ((await (await send(`${API}/files?${q}`)).json()).files || [])[0] || null;
  },

  /** إنشاء الملف أو استبدال محتواه. */
  async upload(name, json) {
    let id = ids()[name];
    if (!id) { id = (await this.find(name))?.id; if (id) setId(name, id); }
    if (id) {
      try {
        return await (await send(`${UPLOAD}/files/${id}?uploadType=media&fields=${FIELDS}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json,
        })).json();
      } catch (e) {
        if (e.status !== 404) throw e;
        setId(name, null);
      }
    }
    const boundary = 'ledger-' + crypto.randomUUID();
    const meta = JSON.stringify({ name, parents: ['appDataFolder'], mimeType: 'application/json' });
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`
      + `--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}--`;
    const f = await (await send(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
    })).json();
    setId(name, f.id);
    return f;
  },

  async download(id) { return (await send(`${API}/files/${id}?alt=media`)).text(); },
  async remove(id) { await send(`${API}/files/${id}`, { method: 'DELETE' }); },
};
