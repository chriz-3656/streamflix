self.options = {
  "domain": "3nbf4.com",
  "zoneId": 12537086
};
self.lary = "";
try {
  importScripts('https://3nbf4.com/act/files/service-worker.min.js?r=sw');
} catch (error) {
  console.warn('Ad service worker script failed to load:', error);
}

self.options = {
  "domain": "5gvci.com",
  "zoneId": 12537109
};
self.lary = "";
try {
  importScripts('https://5gvci.com/act/files/service-worker.min.js?r=sw');
} catch (error) {
  console.warn('Ad service worker script failed to load:', error);
}

const CACHE_NAME = 'streamflix-shell-v12';
const APP_SHELL = [
  './',
  './index.html',
  './player.html',
  './about.html',
  './download.html',
  './404.html',
  './css/netflix-style.css',
  './js/utils.js',
  './js/changelog-popup.js',
  './js/apk-promo.js',
  './js/download-stats.js',
  './js/homepage.js',
  './js/netflix-player.js',
  './js/pwa-register.js',
  './playlists/iptvitaly.m3u',
  './assets/favicon.ico',
  './assets/favicon-16x16.png',
  './assets/favicon-32x32.png',
  './assets/apple-touch-icon.png',
  './assets/android-chrome-192x192.png',
  './assets/android-chrome-512x512.png',
  './manifest.webmanifest'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        APP_SHELL.map(async (asset) => {
          const response = await fetch(asset, { cache: 'no-cache' });
          if (response.ok && !response.redirected && response.type === 'basic') {
            await cache.put(asset, response.clone());
          }
        })
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (isStaticAsset(url.pathname)) {
    event.respondWith(staleWhileRevalidateAsset(request));
    return;
  }

  event.respondWith(networkFirstAsset(request));
});

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    await maybeCacheResponse(request, response);
    return response;
  } catch {
    const cachedPage = await caches.match(request);
    if (cachedPage) return cachedPage;
    const fallback = await caches.match('./index.html');
    return fallback || Response.error();
  }
}

async function maybeCacheResponse(request, response) {
  if (!response || !response.ok) return;
  if (response.redirected || response.type !== 'basic') return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response.clone());
}

function isStaticAsset(pathname) {
  return /\.(css|js|png|ico|svg|webmanifest|json|m3u)$/i.test(pathname);
}

async function staleWhileRevalidateAsset(request) {
  const cached = await caches.match(request);
  const networkFetch = fetch(request)
    .then(async (response) => {
      await maybeCacheResponse(request, response);
      return response;
    })
    .catch(() => null);

  if (cached) return cached;
  const networkResponse = await networkFetch;
  return networkResponse || Response.error();
}

async function networkFirstAsset(request) {
  try {
    const response = await fetch(request);
    await maybeCacheResponse(request, response);
    return response;
  } catch {
    const cached = await caches.match(request);
    return cached || Response.error();
  }
}
