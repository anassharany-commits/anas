// Service Worker: يخزّن واجهة التطبيق ليعمل دون إنترنت.
// عند أي تعديل على الملفات ارفع رقم الإصدار حتى يُحدَّث التطبيق عند المستخدمين.
const VERSION = 'anas-v7';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/sync.js', 'js/drive.js', 'js/reports.js', 'js/util.js', 'js/icons.js', 'js/config.js', 'js/account.js', 'js/report-image.js', 'js/pin.js', 'js/cloud.js', 'js/export.js', 'js/demo.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    // لا نمس ذاكرة تطبيق صندوق أبو سعد (abusaad-…) على نفس النطاق.
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('anas-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// ملفات التطبيق: الشبكة أولاً (لتصل التحديثات)، ثم النسخة المخزّنة عند انقطاع الاتصال.
// طلبات Google لا تُعترض إطلاقاً.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true }))
        || (e.request.mode === 'navigate' ? cache.match('index.html') : Response.error());
    }
  })());
});

// الضغط على إشعار «قيود جديدة» يفتح التطبيق.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((l) => (l[0] ? l[0].focus() : self.clients.openWindow('./'))));
});
