// Service worker: guarda la app para que abra sin conexión.
// Sube VERSION cada vez que publiques cambios para que el teléfono los descargue.
const VERSION = 'v15';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'vendor/supabase.js',
  'js/app.js', 'js/ui.js', 'js/store.js', 'js/util.js', 'js/cloud.js', 'js/config.js',
  'js/habits.js', 'js/workout.js', 'js/tasks.js', 'js/food.js', 'js/whoop.js', 'js/projects.js', 'js/schedule.js', 'js/body.js', 'js/reminders.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Archivos de la app: primero la red (para recibir cambios), si no hay red, la copia guardada.
// Llamadas a Supabase: siempre red, nunca caché.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});

// Avisos (recordatorios): mostrar la notificación y abrir la app al tocarla.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Hábitos', {
    body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: d.tag || 'habitos', data: { url: d.url || './' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
