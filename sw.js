// Guarda os arquivos do app para abrir rápido e funcionar com internet ruim.
// Os dados (Supabase) sempre vêm da rede.
const CACHE = 'painel-v5';
const ARQUIVOS = ['./', './index.html', './app.css', './app.js', './config.js', './manifest.webmanifest', './icones/icone.svg', './icones/icone-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const proprio = url.origin === location.origin;
  const biblioteca = url.hostname === 'esm.sh';
  if (!proprio && !biblioteca) return;
  // Rede primeiro (para pegar versões novas); se estiver sem internet, usa a cópia guardada.
  // "no-cache" faz o navegador conferir com o servidor se há versão nova, em vez de usar a cópia guardada por até 10 min.
  e.respondWith(
    fetch(req, proprio ? { cache: 'no-cache' } : {})
      .then((res) => {
        if (res.ok) { const copia = res.clone(); caches.open(CACHE).then((c) => c.put(req, copia)); }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./index.html'))),
  );
});
