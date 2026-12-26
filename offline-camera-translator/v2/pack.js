// Pinned PaddleOCR.js 0.4.2 worker, official ONNX models and matching ORT 1.24.3.
export const files = [
  {
    name: 'PP-OCRv6_tiny_det.tar',
    url: 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_tiny_det_onnx_infer.tar',
    size: 1792000,
    sha: 'ff6ab415b0a6e0c488550f2fb5d5046f1719848df220b2dc21b56402a65bc05d'
  },
  {
    name: 'PP-OCRv6_tiny_rec.tar',
    url: 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_tiny_rec_onnx_infer.tar',
    size: 4526080,
    sha: '1e13b22717b1edd89d4cde4fda272b6c17d5b505c97c2baea99da1a3a2d54b29'
  },
  {
    name: 'korean_PP-OCRv5_mobile_rec.tar',
    url: 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/korean_PP-OCRv5_mobile_rec_onnx_infer.tar',
    size: 13537280,
    sha: '568ed8b43a260adc9f484d92105e425ea8cddf8ce16940c177bc12864cfb0eb0'
  },
  {
    name: 'ort-wasm-simd-threaded.jsep.mjs',
    url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.3/dist/ort-wasm-simd-threaded.jsep.mjs',
    size: 46595,
    sha: '9a99acd12acc495184c9ea4d458ac9424f8180aacfbc7b8371ed64f9351e4a81'
  },
  {
    name: 'ort-wasm-simd-threaded.jsep.wasm',
    url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.3/dist/ort-wasm-simd-threaded.jsep.wasm',
    size: 25014754,
    sha: '2e0a3d0e3f6b7c13ecfaba38c13691fd19c9ed470e72f9d7d8416ca59ab6dbcd'
  },
  {
    name: 'worker-entry-C9UNuyOJ.js',
    url: 'https://cdn.jsdelivr.net/npm/@paddleocr/paddleocr-js@0.4.2/dist/assets/worker-entry-C9UNuyOJ.js',
    size: 11341486,
    sha: '477db3f009c118823a5f9ebe15f1e96c1c464165715ba28a9884290f61addf52'
  }
];
export const cacheName = 'oct-photo-paddle-042-r1';
export const total = files.reduce((sum, file) => sum + file.size, 0);
export async function verify(file, bytes) {
  if (bytes.byteLength !== file.size) throw Error(file.name + ' 크기 오류');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('') !== file.sha)
    throw Error(file.name + ' 무결성 확인 실패');
}
export const writingModel = {
  name: 'PP-OCRv6_small_rec.tar',
  url: 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_small_rec_onnx_infer.tar',
  size: 21319680,
  sha: 'd267ab077a44a0eedb1ea8f8c542d263f211de8e9d7a029bf9fcfff7e5a88fb1'
};
export const writingFiles = [...files.filter((f) => !f.name.endsWith('_rec.tar')), writingModel];
export async function installed(writing = false) {
  if (!globalThis.caches || !(await caches.has(cacheName))) return false;
  const cache = await caches.open(cacheName);
  const urls = new Set((await cache.keys()).map((x) => x.url));
  return (writing ? writingFiles : files).every((file) => urls.has(file.url));
}
