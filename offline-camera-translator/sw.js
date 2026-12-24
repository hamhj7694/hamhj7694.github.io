const CACHE = 'offline-camera-translator-v13-camera-switch';
const MODELS = 'offline-camera-translator-models-v1';
const APP_SHELL = [
  './', './index.html', './styles.css', './startup.js', './app.js', './engines.js', './asset-worker.js', './ocr-worker.js', './assets.js', './camera.js', './page.js', './vision.js', './document.js', './correction.js', './exports.js',
  './ai/assistant.js', './ai/context.js', './ai/runtime.js', './ai/install.js',
  './vlm.html', './vlm.js', './ai/vision-manifest.js', './ai/vision-response.js',
  './ai/storage.js', './ai/manifest.js', './ai/runner.html', './ai/runner.js',
  './vendor/wllama/wllama.js',
  './manifest.webmanifest', './icons/icon.svg',
  './vendor/tesseract/tesseract.esm.min.js', './vendor/tesseract/worker.min.js',
  './vendor/tesseract/core/tesseract-core-lstm.wasm.js',
  './vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js',
  './vendor/tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js',
  './vendor/bergamot/worker/translator-worker.js',
  './vendor/bergamot/worker/bergamot-translator-worker.js'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Limit competition with a first model download. Retry just the
    // interrupted asset and never activate a partially populated shell.
    const queue = APP_SHELL.slice();
    async function fill() {
      while (queue.length) {
        const path = queue.shift();
        try {
          await cache.add(new Request(path, { cache: 'no-cache' }));
        } catch {
          await new Promise(resolve => setTimeout(resolve, 800));
          await cache.add(new Request(path, { cache: 'reload' }));
        }
      }
    }
    await Promise.all([fill(), fill(), fill()]);
    await self.skipWaiting();
  })());
});

async function retire(name) {
  // CacheStorage is shared by all Pages apps at this origin. Preserve
  // downloaded models across app releases and leave unrelated caches alone.
  if (name === CACHE || !/^offline-camera-translator-v\d+(-|$)/.test(name)) return;
  const old = await caches.open(name);
  const models = await caches.open(MODELS);
  for (const request of await old.keys()) {
    const url = new URL(request.url);
    const key = url.href.replace('https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/');
    if (!key.startsWith('https://unpkg.com/@langle/mt-') &&
        !key.startsWith('https://unpkg.com/@browsermt/bergamot-translator@')) continue;
    if (!await models.match(key)) {
      const response = await old.match(request);
      if (response?.ok) await models.put(key, response);
    }
  }
  await caches.delete(name);
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      try { await retire(name); }
      catch (e) { console.warn('Old camera cache retained', e); }
    }
    await self.clients.claim();
  })());
});

// The verified OCR packs and model assets are cached
// in engines.js even before a service worker takes control on the first load.
const paths = new Set(APP_SHELL.map(path => new URL(path, self.location.href).pathname));
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || !paths.has(url.pathname)) return;
  event.respondWith((async () => {
    const app = await caches.open(CACHE);
    const stored = await app.match(req, { ignoreSearch: true });
    if (stored) return stored;
    const response = await fetch(req);
    if (response.ok) await app.put(req, response.clone()).catch(() => {});
    return response;
  })());
});
