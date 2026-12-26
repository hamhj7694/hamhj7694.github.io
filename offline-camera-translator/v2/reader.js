// One photo per frame. All executable bytes and weights are checked again
// at point of use. The document and its blob worker can fetch blob URLs only.
import { files, writingModel, cacheName, verify } from './pack.js';

async function read(bitmap, korean, dense, writing) {
  const det = 'PP-OCRv6_tiny_det',
    rec = korean ? 'korean_PP-OCRv5_mobile_rec' : writing ? 'PP-OCRv6_small_rec' : 'PP-OCRv6_tiny_rec';
  const cache = await caches.open(cacheName),
    urls = [];
  let worker;
  async function local(name, mime = 'application/octet-stream') {
    const file = [...files, writingModel].find((f) => f.name === name);
    const hit = await cache.match(file.url);
    if (!hit) throw Error('정밀 인식을 다시 설치해 주세요');
    const bytes = await hit.arrayBuffer();
    await verify(file, bytes);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    urls.push(url);
    return url;
  }
  try {
    const wasmPaths = {
      mjs: await local('ort-wasm-simd-threaded.jsep.mjs', 'application/javascript'),
      wasm: await local('ort-wasm-simd-threaded.jsep.wasm', 'application/wasm')
    };
    const pipelineConfig = {
      modelSelection: { textDetectionModelName: det, textRecognitionModelName: rec },
      assets: { det: { url: await local(det + '.tar') }, rec: { url: await local(rec + '.tar') } },
      pipelineBatchSize: 1,
      textDetectionBatchSize: 1,
      textRecognitionBatchSize: 6,
      warnings: [],
      runtimeDefaults: {
        text_det_limit_side_len: 64,
        text_det_limit_type: 'min',
        text_det_max_side_limit: 4000,
        text_det_thresh: dense ? 0.14 : 0.3,
        text_det_box_thresh: dense ? 0.32 : 0.6,
        text_det_unclip_ratio: dense ? 1.6 : 1.5,
        text_rec_score_thresh: 0
      }
    };
    worker = new Worker(await local('worker-entry-C9UNuyOJ.js', 'application/javascript'), {
      type: 'module'
    });
    function request(type, payload, transfer = []) {
      return new Promise((resolve, reject) => {
        worker.onerror = (e) => reject(Error(e.message || '정밀 인식 시작 실패'));
        worker.onmessageerror = () => reject(Error('정밀 인식 응답 오류'));
        worker.onmessage = ({ data }) => {
          if (data?.kind !== 'worker-transport-response' || data.requestId !== type) return;
          if (data.status === 'success') resolve(data.payload);
          else reject(Error(data.error?.message || '정밀 인식 실패'));
        };
        worker.postMessage({ kind: 'worker-transport-request', requestId: type, type, payload }, transfer);
      });
    }
    await request('init', {
      options: { pipelineConfig, ortOptions: { backend: 'wasm', numThreads: 1, wasmPaths } }
    });
    const [result] = await request('predict', { sources: [{ kind: 'imageBitmap', imageBitmap: bitmap }] }, [
      bitmap
    ]);
    return result.items;
  } finally {
    worker?.terminate();
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}
window.onmessage = async ({ source, origin, data }) => {
  if (source !== parent || origin !== location.origin || !(data?.bitmap instanceof ImageBitmap)) return;
  try {
    parent.postMessage(
      { items: await read(data.bitmap, data.lang === 'kor', data.dense === true, data.writing === true) },
      origin
    );
  } catch (e) {
    parent.postMessage({ error: e.message }, origin);
  }
};
