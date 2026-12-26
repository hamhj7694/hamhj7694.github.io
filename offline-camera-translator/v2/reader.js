// One isolated worker per photo or live camera job. Bytes are checked again
// at point of use. The document and its blob worker can fetch blob URLs only.
import { files, writingModel, cacheName, verify } from './pack.js';

async function open(korean, dense, writing) {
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
    return {
      async recognize(bitmap) {
        const [result] = await request(
          'predict',
          { sources: [{ kind: 'imageBitmap', imageBitmap: bitmap }] },
          [bitmap]
        );
        return result.items;
      },
      close
    };
  } catch (e) {
    close();
    throw e;
  }
  function close() {
    worker?.terminate();
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}
let session,
  opening,
  busy = false;
function warm() {
  return (opening ??= open(false, false, false).then((reader) => (session = reader)));
}
window.addEventListener('pagehide', () => session?.close());
window.onmessage = async ({ source, origin, data }) => {
  if (source !== parent || origin !== location.origin) return;
  if (data?.warm === true) {
    // Propagate any initialization failure to the next real request.
    warm().catch(() => {});
    return;
  }
  if (!(data?.bitmap instanceof ImageBitmap)) return;
  const { bitmap, id } = data;
  if (busy) {
    bitmap.close();
    return parent.postMessage({ id, error: '이전 인식이 진행 중이에요' }, origin);
  }
  busy = true;
  const live = data.live === true;
  try {
    // A live frame always uses the small English detector/recognizer pair.
    session = live
      ? await warm()
      : await open(data.lang === 'kor', data.dense === true, data.writing === true);
    const items = await session.recognize(bitmap);
    parent.postMessage({ id, items }, origin);
  } catch (e) {
    parent.postMessage({ id, error: e.message }, origin);
  } finally {
    bitmap.close();
    busy = false;
    if (!live) {
      session?.close();
      session = null;
    }
  }
};
