// Service worker: guarda la app para que abra sin conexión.
// Sube VERSION cada vez que publiques cambios para que el teléfono los descargue.
const VERSION = 'v14';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'vendor/supabase.js',
  'js/app.js', 'js/ui.js', 'js/store.js', 'js/util.js', 'js/cloud.js', 'js/config.js',
  'js/habits.js', 'js/workout.js', 'js/tasks.js', 'js/food.js', 'js/whoop.js', 'js/projects.js', 'js/schedule.js',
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
