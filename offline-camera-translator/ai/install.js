// Dedicated installer. Only a constant start command is accepted; retries
// can request a byte range determined exclusively by verified model blocks.
import { CHUNK, FILES } from './manifest.js';
import { directory, valid } from './storage.js';
let completed = 0;
const progress = (n) => self.postMessage({ bytes: completed + n });
async function fill(writer, asset, url) {
  let offset = 0;
  const block = new Uint8Array(CHUNK);
  const size = writer.getSize();
  while (offset < size && offset < asset.size) {
    const n = Math.min(CHUNK, asset.size - offset);
    if (offset + n > size) break;
    const view = block.subarray(0, n);
    if (writer.read(view, { at: offset }) !== n || !(await valid(view, asset.blocks[offset / CHUNK]))) break;
    offset += n;
    progress(offset);
  }
  writer.truncate(offset);
  if (offset === asset.size) return;
  const response = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: offset ? { Range: 'bytes=' + offset + '-' } : {}
  });
  if (!response.ok || !response.body) throw new Error('HTTP ' + response.status);
  // Some CDNs omit Content-Range from CORS-exposed headers. Block hashes
  // and the exact final byte count are mandatory in both cases.
  const range = response.headers.get('Content-Range');
  if (response.status === 200) offset = 0;
  else if (response.status !== 206 || (range && !range.startsWith('bytes ' + offset + '-')))
    throw new Error('범위 요청 오류');
  const reader = response.body.getReader();
  let used = 0,
    last = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + used + value.length > asset.size) throw new Error('모델 크기 오류');
      let index = 0;
      while (index < value.length) {
        const chunkLength = Math.min(CHUNK, asset.size - offset);
        const n = Math.min(value.length - index, chunkLength - used);
        block.set(value.subarray(index, index + n), used);
        index += n;
        used += n;
        if (used === chunkLength) {
          const view = block.subarray(0, used);
          if (!(await valid(view, asset.blocks[offset / CHUNK]))) throw new Error('모델 무결성 확인 실패');
          if (writer.write(view, { at: offset }) !== used) throw new Error('저장 공간이 부족해요.');
          writer.flush();
          offset += used;
          used = 0;
        }
      }
      if (Date.now() - last > 180) {
        progress(offset + used);
        last = Date.now();
      }
    }
    if (offset !== asset.size || used) throw new Error('파일이 덜 받아졌어요.');
    writer.truncate(asset.size);
    writer.flush();
    progress(offset);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

self.onmessage = async ({ data }) => {
  if (data !== 'install' && data !== 'install-vision') return;
  self.onmessage = null;
  try {
    const pack = data === 'install-vision' ? (await import('./vision-manifest.js')).visionPack : null;
    const dir = await directory(true, pack?.scope);
    for (const asset of pack?.files ?? FILES) {
      const handle = await dir.getFileHandle(asset.name, { create: true });
      const writer = await handle.createSyncAccessHandle();
      try {
        for (const [i, url] of asset.urls.entries()) {
          try {
            await fill(writer, asset, url);
            break;
          } catch (e) {
            if (i === asset.urls.length - 1 || e.name === 'QuotaExceededError') throw e;
          }
        }
      } finally {
        writer.close();
      }
      completed += asset.size;
    }
    self.postMessage({ done: true });
  } catch (e) {
    const message =
      e.name === 'QuotaExceededError'
        ? '저장 공간이 부족해요.'
        : e.name === 'NoModificationAllowedError'
          ? '다른 탭에서 설치하고 있어요.'
          : e.name === 'TypeError'
            ? '인터넷 연결과 브라우저 저장 권한을 확인해 주세요.'
            : e.message;
    self.postMessage({ error: message });
  }
};
