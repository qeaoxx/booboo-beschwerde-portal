// Absichtlich kein Fetch-Cache: private Seiten, Beschwerden und Fotos bleiben immer network-only.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))),
  ]));
});

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data.json(); } catch { /* Ohne lesbaren Inhalt bleibt der allgemeine Hinweis. */ }
  event.waitUntil(Promise.all([
    self.registration.showNotification(message.title || 'Neues am Beschwerde-Schalter', {
      body: message.body || 'Schau kurz vorbei.',
      tag: message.tag || 'booboo',
      renotify: true,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge.png',
      lang: 'de',
      data: { url: message.url || '/' },
    }),
    message.badge ? self.navigator.setAppBadge?.(message.badge)?.catch(() => undefined) : undefined,
    windows().then((clients) => clients.forEach((client) => client.postMessage({ type: 'refresh' }))),
  ]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  event.waitUntil(windows().then(async (clients) => {
    // Nur die geöffnete Portalseite versteht Nachrichten; die Anmeldeseite braucht einen echten Aufruf.
    const open = clients.find((client) => new URL(client.url).pathname === '/');
    if (!open) return self.clients.openWindow(target.href);
    open.postMessage({ type: 'open', hash: target.hash });
    return open.focus();
  }));
});
