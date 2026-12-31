/* ==========================================================================
   Swipe v8.4 — Service Worker (sw-v32)
   - `swipe-shell-v4`: PWA shell, scripts, styles & flat coral-ring icons
   - `swipe-data-v44`: network-first for `/api/feed`, `data/index.json`,
                      `data/blocks/*.json` (never caches errors)
   - `swipe-images-v4`: cache-first for `/api/image/*` (ONLY `200 OK` image/*, never `503`)
   ========================================================================== */

const SHELL_CACHE = 'swipe-shell-v68';
const DATA_CACHE = 'swipe-data-v68';
const AUDIO_CACHE = 'swipe-audio-v68';
const IMAGE_CACHE = 'swipe-images-v4';
const VALID_CACHES = new Set([SHELL_CACHE, DATA_CACHE, AUDIO_CACHE, IMAGE_CACHE]);

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css?v=14.0',
  './css/styles.css?v=14.5',
  './js/utils.js?v=14.5',
  './js/algorithm.js?v=14.3',
  './js/voice.js?v=11.0',
  './js/diagrams/diagramSchema.js?v=11.0',
  './js/diagrams/diagramEngine.js?v=13.3',
  './js/diagrams/diagramPlayer.js?v=14.3',
  './js/study/flashcardStore.js?v=11.0',
  './js/study/studyView.js?v=14.5',
  './js/chat/chatService.js?v=13.5',
  './js/chat/chatView.js?v=13.8',
  './js/media/mediaCatalog.js?v=13.8',
  './js/media/imageCropper.js?v=13.8',
  './js/comments/commentsSheet.js?v=13.8',
  './js/community/communityView.js?v=13.8',
  './js/social/profileView.js?v=13.8',
  './js/story/audioEngine.js?v=14.3',
  './js/videoPlayer.js?v=14.3',
  './js/interactiveMedia.js?v=11.0',
  './js/services/plans.js?v=13.9',
  './js/services/authService.js?v=11.0',
  './js/services/storageAdapter.js?v=14.5',
  './js/services/userAiKey.js?v=13.8',
  './js/services/liquidPill.js?v=13.2',
  './js/ui/tabSwipeNav.js',
  './js/ui/tabSwipeNav.js?v=14.5',
  './js/app.js?v=14.5',
  './assets/icons/swipe-icon.svg',
  './assets/icons/swipe-icon-claro.svg',
  './assets/icons/swipe-icon-cristal.svg',
  './assets/icons/swipe-icon-oscuro.svg',
  './assets/icons/swipe-icon-tintado.svg',
  './assets/icons/favicon-32.png',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/logos/google.svg?v=8.0',
  './assets/logos/gemini.svg?v=8.0',
  './assets/logos/antigravity.png?v=8.0',
  './assets/logos/nasa.svg?v=8.0',
  './assets/logos/arxiv.svg?v=8.0',
  './assets/logos/marvel.png?v=8.0',
  './assets/logos/warnerbros.png?v=8.0',
  './assets/logos/imax.png?v=8.0',
  './assets/logos/amc.png?v=8.0'
];

const DATA_ASSETS = [
  './data/index.json',
  './data/blocks/block-0001.json',
  './config/public-config.json'
];

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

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
  const reqUrl = new URL(request.url);
  const bypass = reqUrl.searchParams.has('r');
  const reqVoice = reqUrl.searchParams.get('voice') || '';
  const reqLang = reqUrl.searchParams.get('lang') || '';
  const rawReqLevel = (reqUrl.searchParams.get('level') || 'normal').trim().toLowerCase();
  const reqLevel = rawReqLevel === 'simple' ? 'superficial' : rawReqLevel;
  const cache = await caches.open(AUDIO_CACHE);
  if (!bypass) {
    const cached = await cache.match(request);
    if (cached) {
      const cachedVoice = cached.headers.get('X-Swipe-Audio-Voice') || '';
      const cachedLang = cached.headers.get('X-Swipe-Audio-Lang') || '';
      const cachedLevel = (cached.headers.get('X-Swipe-Audio-Level') || '').trim().toLowerCase();
      const voiceOk = !reqVoice || !cachedVoice || cachedVoice === reqVoice;
      const langOk = !reqLang || cachedLang === reqLang;
      const levelOk = cachedLevel ? cachedLevel === reqLevel : reqLevel === 'normal';
      if (voiceOk && langOk && levelOk) return cached;
    }
  }

  try {
    const response = await fetch(request);
    const ct = response?.headers?.get('content-type') || '';
    const respVoice = response?.headers?.get('X-Swipe-Audio-Voice') || '';
    const respLevel = (response?.headers?.get('X-Swipe-Audio-Level') || '').trim().toLowerCase();
    const voiceMatches = !reqVoice || !respVoice || respVoice === reqVoice;
    const levelMatches = respLevel ? respLevel === reqLevel : reqLevel === 'normal';
    if (response && response.status === 200 && ct.startsWith('audio/') && voiceMatches && levelMatches) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    return new Response(null, { status: 503, statusText: 'Audio Unavailable Offline' });
  }
}

async function networkFirst(request, cacheName, { bypassHttpCache = false } = {}) {
  const cache = await caches.open(cacheName);
  try {
    const response = await (bypassHttpCache ? fetch(request, { cache: 'no-store' }) : fetch(request));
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

  if (pathname.startsWith('/api/audio/') && !pathname.endsWith('/sync')) {
    event.respondWith(cacheFirstAudio(request));
    return;
  }

  if (pathname === '/api/feed') {
    event.respondWith(networkFirst(request, DATA_CACHE, { bypassHttpCache: true }));
    return;
  }

  // Never serve stale cached responses for any other /api/* endpoint (sync, chat, social, analytics, auth, media)
  if (pathname.startsWith('/api/')) {
    return;
  }

  if (
    pathname.endsWith('/data/index.json') ||
    pathname.includes('/data/blocks/') ||
    pathname.endsWith('/data/feed.json') ||
    pathname.endsWith('/config/public-config.json')
  ) {
    event.respondWith(networkFirst(request, DATA_CACHE));
    return;
  }

  if (
    request.mode === 'navigate' ||
    pathname.endsWith('.html') ||
    pathname.endsWith('.js') ||
    pathname.endsWith('.css')
  ) {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
});
