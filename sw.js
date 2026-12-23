// Offline cache. The app and its packs are saved together under one version, so a page never runs
// old code on new packs. A new version waits until the learner accepts the update prompt.
// VERSION is a hash of this file, SHELL and the packs. After changing any of them, run
// `node tools/validate.mjs --stamp`; plain `node tools/validate.mjs` fails if it is out of date.

const VERSION = 'df556e1bdb';
const CACHE = `verbatim-${VERSION}`;

const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/main.js',
  'js/store.js',
  'js/game.js',
  'js/packs.js',
  'js/engine.js',
  'js/fx.js',
  'js/dash.js',
  'js/skill.js',
  'js/kb.js',
  'js/course.js',
  'js/agent.js',
  'js/laptop3d.js',
  'js/vendor/three.module.min.js',
  'fonts/atkinson-400.woff2',
  'fonts/atkinson-700.woff2',
  'fonts/jetbrains-400.woff2',
  'fonts/jetbrains-700.woff2',
  'fonts/anybody.woff2',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // All or nothing: if any file fails, this version isn't installed and the current one stays.
    const res = await fetch('packs/index.json', { cache: 'reload' });
    if (!res.ok) throw new Error(`Could not load the pack list (HTTP ${res.status}).`);
    const index = await res.json();
    const files = [...SHELL, 'packs/index.json', ...index.packs.map(p => `packs/${p.file}`)];
    const cache = await caches.open(CACHE);
    await cache.addAll(files.map(u => new Request(u, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('verbatim-') && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // The app shell answers navigations, except documents meant to be read as they are (agents.md).
  if (req.mode === 'navigate' && !/\.(md|txt|json)$/.test(url.pathname)) {
    event.respondWith(caches.match('index.html', { cacheName: CACHE }).then(r => r || fetch(req)));
    return;
  }
  event.respondWith(caches.match(req, { cacheName: CACHE, ignoreSearch: true }).then(r => r || fetch(req)));
});
