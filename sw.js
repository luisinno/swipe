/* ==========================================================================
   Swipe v4 — Service Worker
   - `swipe-shell-v4`: PWA shell, scripts, styles & flat coral-ring icons
   - `swipe-data-v4`: network-first for `/api/feed`, `/api/status`, `data/index.json`,
                      `data/blocks/*.json` & `data/status.json` (never caches errors)
   - `swipe-images-v4`: cache-first for `/api/image/*` (ONLY `200 OK` image/*, never `503`)
   ========================================================================== */

const SHELL_CACHE = 'swipe-shell-v7';
const DATA_CACHE = 'swipe-data-v7';
const AUDIO_CACHE = 'swipe-audio-v7';
const IMAGE_CACHE = 'swipe-images-v4';
const VALID_CACHES = new Set([SHELL_CACHE, DATA_CACHE, AUDIO_CACHE, IMAGE_CACHE]);

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/styles.css',
  './js/vendor/three.module.min.js',
  './js/utils.js',
  './js/algorithm.js',
  './js/voice.js',
  './js/story/storySchema.js',
  './js/story/audioEngine.js',
  './js/story/actors/characterRig.js',
  './js/story/scenes/scenarios.js',
  './js/story/scenes/props.js',
  './js/story/templates/globo.js',
  './js/story/templates/grafica.js',
  './js/story/templates/red.js',
  './js/story/storyEngine.js',
  './js/story/storyPlayer.js',
  './js/videoPlayer.js',
  './js/interactiveMedia.js',
  './js/services/plans.js',
  './js/services/authService.js',
  './js/services/storageAdapter.js',
  './js/app.js',
  './assets/icons/swipe-icon.svg',
  './assets/icons/favicon-32.png',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png'
];

const DATA_ASSETS = [
  './data/index.json',
  './data/blocks/block-0001.json',
  './data/status.json',
  './config/public-config.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        SHELL_ASSETS.map((asset) => shellCache.add(new Request(asset, { cache: 'reload' })))
      );

      const dataCache = await caches.open(DATA_CACHE);
      await Promise.allSettled(
        DATA_ASSETS.map((asset) => dataCache.add(new Request(asset, { cache: 'reload' })))
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => !VALID_CACHES.has(key))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

async function cacheFirstImage(request) {
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    const ct = response?.headers?.get('content-type') || '';
    if (response && response.status === 200 && ct.startsWith('image/')) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    return new Response(null, { status: 503, statusText: 'Image Unavailable Offline' });
  }
}

async function cacheFirstAudio(request) {
  const cache = await caches.open(AUDIO_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    const ct = response?.headers?.get('content-type') || '';
    if (response && response.status === 200 && ct.startsWith('audio/')) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    return new Response(null, { status: 503, statusText: 'Audio Unavailable Offline' });
  }
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const fallback = await caches.match('./index.html');
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then((response) => {
      if (response && response.status === 200) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  if (cached) return cached;
  const fresh = await networkPromise;
  if (fresh) return fresh;

  return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;

  if (pathname.startsWith('/api/image/')) {
    event.respondWith(cacheFirstImage(request));
    return;
  }

  if (pathname.startsWith('/api/audio/')) {
    event.respondWith(cacheFirstAudio(request));
    return;
  }

  if (
    pathname === '/api/feed' ||
    pathname === '/api/status' ||
    pathname.endsWith('/data/index.json') ||
    pathname.includes('/data/blocks/') ||
    pathname.endsWith('/data/feed.json') ||
    pathname.endsWith('/data/status.json') ||
    pathname.endsWith('/config/public-config.json')
  ) {
    event.respondWith(networkFirst(request, DATA_CACHE));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
});
