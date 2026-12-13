// Service worker: keeps a copy of the app and the card data so it opens
// without a connection, for example at a checkout with no signal.
//
// Requests go to the network first so a new version is picked up straight
// away, and fall back to the saved copy when offline or when the network
// takes longer than NETWORK_TIMEOUT_MS.

const CACHE = 'cards-v1';
const NETWORK_TIMEOUT_MS = 3000;

// Everything the app needs to start. tests/pwa.test.mjs checks this list
// against the files on disk, so a new script cannot be forgotten here.
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/credits.js',
  'js/engine.js',
  'js/explain.js',
  'js/store.js',
  'icons/icon-192.png',
  'data/index.json',
  'data/categories.json',
  'data/currencies.json',
];

async function precache() {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL);
  // The card files are listed in the index rather than here, so adding a card needs no change to this file.
  const index = await (await cache.match('data/index.json')).json();
  await cache.addAll(index.cards.map((id) => `data/cards/${id}.json`));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

async function fromNetwork(request) {
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function respond(request) {
  const network = fromNetwork(request);
  const cached = await caches.match(request, { ignoreSearch: true });
  if (!cached) return network;

  // A saved copy exists: use it if the network fails or is too slow.
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
  const fresh = await Promise.race([network.catch(() => null), timeout]);
  return fresh ?? cached;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const inScope = url.origin === self.location.origin && url.href.startsWith(self.registration.scope);
  if (request.method !== 'GET' || !inScope) return;
  event.respondWith(respond(request));
});
