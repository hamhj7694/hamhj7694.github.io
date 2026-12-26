// This worker receives a constant command, never image or text data.
import { cacheName, files, writingFiles, verify } from './pack.js';

self.onmessage = async ({ data }) => {
  if (data !== 'install' && data !== 'writing') return;
  const selected = data === 'writing' ? writingFiles : files;
  const total = selected.reduce((n, f) => n + f.size, 0);
  let done = 0,
    file;
  const progress = (n) => postMessage({ percent: Math.floor((100 * (done + n)) / total) });
  try {
    const cache = await caches.open(cacheName);
    for (file of selected) {
      const hit = await cache.match(file.url);
      if (hit) {
        try {
          await verify(file, await hit.arrayBuffer());
          done += file.size;
          progress(0);
          continue;
        } catch {
          await cache.delete(file.url);
        }
      }
      const response = await fetch(file.url, {
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(150000)
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const reader = response.body.getReader(),
        bytes = new Uint8Array(file.size);
      let offset = 0;
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        bytes.set(value, offset);
        offset += value.length;
        progress(offset);
      }
      await verify(file, bytes.subarray(0, offset));
      await cache.put(file.url, new Response(bytes));
      done += file.size;
    }
    postMessage({ ready: true });
  } catch (e) {
    postMessage({ error: (file?.name || '저장소') + ' · ' + e.message });
  }
};
