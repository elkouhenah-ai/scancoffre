// Fonctionnement hors ligne : l'application et ses modules sont mis en cache.
const CACHE = 'feuillo-v11';
const SHELL = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'js/vault.js', 'js/platform.js', 'js/imaging.js', 'js/app.js',
  'vendor/jspdf.umd.min.js', 'vendor/tesseract.min.js', 'vendor/worker.min.js', 'icons/icon.svg', 'icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== 'feuillo-partage').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  // « Partager vers Feuillo » depuis une autre appli : les fichiers sont gardés le temps de déverrouiller le coffre.
  if (e.request.method === 'POST' && u.pathname.endsWith('/partage')) {
    e.respondWith((async () => {
      try {
        const fd = await e.request.formData(), c = await caches.open('feuillo-partage');
        let i = 0;
        for (const f of fd.getAll('files')) if (f && f.size) await c.put(`partage/${Date.now()}-${i++}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'fichier') } }));
      } catch (x) { /* rien reçu */ }
      return Response.redirect(new URL('./?partage=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const save = r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); } return r; };
  // Bibliothèques lourdes : cache d'abord. Code de l'app : réseau d'abord, pour recevoir les mises à jour.
  if (/\/(vendor|icons)\//.test(u.pathname)) e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(save)));
  // no-cache : le navigateur revérifie auprès du serveur au lieu de resservir une copie de moins de 10 minutes
  else e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(save).catch(() => caches.match(e.request).then(h => h || caches.match('index.html'))));
});
