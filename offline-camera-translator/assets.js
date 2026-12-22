// Only immutable model assets may be requested. The code that downloads
// them receives two numeric indexes and never sees OCR, images or URLs.
// SHA-256 values pin the model versions used by the verified v8 build.
export const assets = [
  {
    path: './eng.traineddata',
    size: 5199098,
    digest: '5dc5d8d640a212c9d6184921ba103b186f50e0fed9ee716c53e6b312b400d747'
  },
  {
    path: './kor.traineddata',
    size: 2208378,
    digest: 'ec1749377d49ac38fb3d3cd05dd5e2a53359d329f359762bc638a81132109992'
  },
  {
    path: '@browsermt/bergamot-translator@0.4.9/worker/bergamot-translator-worker.wasm',
    size: 5174294,
    digest: '95a2b58dd6773bf1b3f345d71f9149928b9f75f4ec9c9064c0b3e42c298671b2'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/model.enko.intgemm.alphas.bin.1',
    size: 8388608,
    digest: 'fa9e8ffda98df36e7cc9d38c6d798862185b7f2d192eba3e1287b24648f35868'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/model.enko.intgemm.alphas.bin.2',
    size: 8388608,
    digest: 'a65ce798eaa16347131cf7572fe45dd457aa74228644e679a43ef5a2c95c3630'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/model.enko.intgemm.alphas.bin.3',
    size: 8388608,
    digest: '792e6b9526e7b4a24322fed958bea2d105a9fb492dda818a16a0440b38e81572'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/model.enko.intgemm.alphas.bin.4',
    size: 8388608,
    digest: '093a100648b31c9c77a156e8c2a3e6f40c8f17d063b823e478bad1dff3fe3e79'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/model.enko.intgemm.alphas.bin.5',
    size: 8388608,
    digest: '7a7f242ec1eb8258bc3d0a728fe5c3bc6da91db6507a7f822fb0698ba3eae518'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/model.enko.intgemm.alphas.bin.6',
    size: 1906747,
    digest: '7c07db55bd81a2a6ea5d19a9c119a3792d2c1f758758b8dbc7a816d1a252052e'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/lex.50.50.enko.s2t.bin',
    size: 6449612,
    digest: '96efba97d4bb93ab362e5569bea0f115184d2f68d63b67305ee663c18e32fbeb'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/srcvocab.enko.spm',
    size: 791280,
    digest: '8d4e3141868efd410eb86c2b60d41aa6bc6b46e4c4b2c0b85e3792493c69d802'
  },
  {
    path: '@langle/mt-en-ko@2026.1125.0/trgvocab.enko.spm',
    size: 815353,
    digest: '2ece21b28dd7022d36127d17423a74dabf544787dfc1cf614f7b565f93a4a1d3'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/model.koen.intgemm.alphas.bin.1',
    size: 8388608,
    digest: '416cfff5790545e41728f62fb027d39a4beda49d374eaa18d648956644130c43'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/model.koen.intgemm.alphas.bin.2',
    size: 8388608,
    digest: '2ab4a4767d4cee094255e6903692d8b7485a7adb6adcb02e4c31c0e9749299b5'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/model.koen.intgemm.alphas.bin.3',
    size: 8388608,
    digest: '09519950a54e0ee27d633bf051e15714fb370d65fe4fe1438f2eb668fce726de'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/model.koen.intgemm.alphas.bin.4',
    size: 8388608,
    digest: '0a6992a7e2175754c2db1b48eb488551558c9a39068cd46bd025ef3112fac0d1'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/model.koen.intgemm.alphas.bin.5',
    size: 8388608,
    digest: '7a7132cdce9566af50cc9ec2621bd24ad5162f4cb1341838de60d722e8bf8c60'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/model.koen.intgemm.alphas.bin.6',
    size: 2034747,
    digest: '5f5e4d06248cd28e71ac71ca278ef483d9cd043f4cb93c7f055768c655819d2c'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/lex.50.50.koen.s2t.bin.1',
    size: 8388608,
    digest: '5f1f94d23106d0bbdec72f2a3598c7e1def1ece7efd5f2ce95a3e02af4f68a19'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/lex.50.50.koen.s2t.bin.2',
    size: 228908,
    digest: 'bf8e13ee9c49e366cb8d943bfd52263582e8c63374206ba3599a8c55ab9d1023'
  },
  {
    path: '@langle/mt-ko-en@2026.1210.0/vocab.koen.spm',
    size: 1410063,
    digest: '1c72b740ab793cdc3a8f16913dd6b4e806c77421077dd2d85edeb7be38418598'
  }
];
export function urlsFor(index) {
  const item = Number.isInteger(index) && assets[index];
  if (!item) throw new Error('등록되지 않은 모델 파일');
  const { path } = item;
  if (path.startsWith('./')) {
    const lang = path.slice(2, 5);
    return [
      'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int/' + lang + '.traineddata.gz',
      'https://unpkg.com/@tesseract.js-data/' + lang + '@1.0.0/4.0.0_best_int/' + lang + '.traineddata.gz'
    ];
  }
  return ['https://unpkg.com/' + path, 'https://cdn.jsdelivr.net/npm/' + path];
}

export async function verified(index, bytes) {
  const file = assets[index];
  if (!file || bytes?.byteLength !== file.size) return false;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('') === file.digest;
}
