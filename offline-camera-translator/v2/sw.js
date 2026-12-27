const CACHE = 'oct-camera-v2-r7.1';
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "../styles.css",
  "./startup.js",
  "./app.js",
  "./camera.js",
  "./vision.js",
  "./paper.js",
  "./print.js",
  "./manifest.webmanifest",
  "./lighting.js",
  "./flow.js",
  "./live.js",
  "./precision.js",
  "./pack.js",
  "./install.js",
  "./reader.html",
  "./reader.js",
  "./addon.js",
  "./engines.js",
  "./ocr-worker.js",
  "./translation-worker.js",
  "./bergamot-translator-worker.js",
  "../asset-worker.js",
  "../assets.js",
  "../page.js",
  "../vision.js",
  "../document.js",
  "../correction.js",
  "../exports.js",
  "./ai/assistant.js",
  "../ai/context.js",
  "./ai/runtime.js",
  "../ai/install.js",
  "../vlm.html",
  "../vlm.js",
  "../ai/vision-manifest.js",
  "../ai/vision-response.js",
  "../ai/storage.js",
  "../ai/manifest.js",
  "./ai/runner.html",
  "../ai/runner.js",
  "../vendor/wllama/wllama.js",
  "../icons/icon.svg",
  "../vendor/tesseract/tesseract.esm.min.js",
  "../vendor/tesseract/worker.min.js",
  "../vendor/tesseract/core/tesseract-core-lstm.wasm.js",
  "../vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js",
  "../vendor/tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js",
  "../vendor/bergamot/worker/translator-worker.js",
  "../vendor/bergamot/worker/bergamot-translator-worker.js"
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
  if (name !== CACHE && /^oct-camera-v2-r\d+(?:\.\d+)*$/.test(name)) await caches.delete(name);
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
