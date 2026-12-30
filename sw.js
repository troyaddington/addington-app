// Network first, so updates appear on their own; the cached copy is only a fallback.
// Family data is never cached here: only same-origin app files are stored.
const CACHE = 'addington-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

// A reminder arrived. iPhones require every one to be shown.
self.addEventListener('push', e => {
  let n = {};
  try { n = e.data.json(); } catch (err) {}
  e.waitUntil(self.registration.showNotification(n.title || 'Addington Hub', { body: n.body || '', tag: n.tag, icon: 'icon-192_1.png', data: { open: n.open } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const open = (e.notification.data || {}).open || '';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async list => {
    if (!list.length) return self.clients.openWindow('./' + (open ? '?open=' + open : ''));
    await list[0].focus();
    list[0].postMessage({ open });
  }));
});
