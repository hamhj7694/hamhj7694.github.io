// Model installation only. Do not accept arbitrary URLs, headers or bodies.
import { assets, urlsFor, verified } from './assets.js';

self.onmessage = async ({ data }) => {
  try {
    if (!Array.isArray(data) || data.length !== 2) throw new Error('잘못된 모델 요청');
    const [index, mirror] = data;
    if (mirror !== 0 && mirror !== 1) throw new Error('잘못된 다운로드 경로');
    const url = urlsFor(index)[mirror];
    const { size, path } = assets[index];
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const reader = response.body.getReader();
    let offset = 0,
      bytes = new Uint8Array(size + 65536);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) throw new Error('모델 크기 오류');
      bytes.set(value, offset);
      offset += value.length;
      self.postMessage({ progress: Math.min(size, offset) });
    }
    bytes = bytes.slice(0, offset);
    if (path.startsWith('./') && bytes[0] === 31 && bytes[1] === 139) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (!(await verified(index, bytes))) throw new Error('모델 무결성 확인 실패');
    self.postMessage({ bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
