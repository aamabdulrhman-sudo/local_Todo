/* مكتب — Service Worker (PWA + Web Push) */
const CACHE_NAME = 'office-pwa-v5';

const CORE_ASSETS = [
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  // طلبات الـ API وتحميل الـ APK وملفات الكود تمر عبر الشبكة مباشرة لتجنب تعارض النسخ
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/download') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  // دائماً الشبكة أولاً مع تجاوز الكاش للـ HTML/JS/CSS لضمان التزامن التام
  const isAppShell =
    url.pathname === '/' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css');

  event.respondWith(
    fetch(event.request, isAppShell ? { cache: 'no-store' } : undefined)
      .then((response) => {
        if (response.ok && !isAppShell) {
          const copy = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(event.request, copy))
            .catch(() => {});
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => {
          if (cached) return cached;
          return Response.error();
        })
      )
  );
});

/* ============ استقبال إشعارات Web Push ============ */
self.addEventListener('push', (event) => {
  let data = { title: 'مكتب — تذكير', body: 'لديك إشعار جديد', url: '/' };
  if (event.data) {
    try {
      data = Object.assign(data, event.data.json());
    } catch {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/favicon-32.png',
    dir: 'rtl',
    lang: 'ar',
    tag: data.tag || 'office-notif',
    renotify: true,
    vibrate: [200, 100, 200],
    data: { url: data.url || '/', taskId: data.taskId || null },
  };

  event.waitUntil(self.registration.showNotification(data.title || 'مكتب', options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
