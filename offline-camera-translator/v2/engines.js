import { canvasToBlob } from './vision.js';
import { isValue } from '../correction.js';
import { assets, urlsFor, verified } from '../assets.js';
// Models are public, fixed assets. Only GETs for those assets leave the device.
const MODEL_CACHE = 'offline-camera-translator-models-v1';
const WASM = '@browsermt/bergamot-translator@0.4.9/worker/bergamot-translator-worker.wasm';
const CHUNK = 8388608;
const PACKS = {
  'en-ko': {
    version: '2026.1125.0',
    files: {
      'model.enko.intgemm.alphas.bin': [CHUNK, CHUNK, CHUNK, CHUNK, CHUNK, 1906747],
      'lex.50.50.enko.s2t.bin': [6449612],
      'srcvocab.enko.spm': [791280],
      'trgvocab.enko.spm': [815353]
    }
  },
  'ko-en': {
    version: '2026.1210.0',
    files: {
      'model.koen.intgemm.alphas.bin': [CHUNK, CHUNK, CHUNK, CHUNK, CHUNK, 2034747],
      'lex.50.50.koen.s2t.bin': [CHUNK, 228908],
      'vocab.koen.spm': [1410063]
    }
  }
};
export function bounded(promise, ms, stage, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, new Error(`${stage} 시간 초과 (${ms / 1000}초)`)), ms);
    function abort() {
      finish(reject, signal.reason);
    }
    function finish(done, value) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      done(value);
    }
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e)
    );
    if (signal?.aborted) abort();
  });
}

export function errorText(err) {
  return [err?.name !== 'Error' && err?.name, err?.message || String(err)].filter(Boolean).join(' · ');
}

// The page has connect-src 'self'. A short-lived installer gets integer IDs
// only, and is never passed a frame, sentence, translated text or filename.
function download(index, mirror, ctx, progress) {
  ctx.signal.throwIfAborted();
  if (!ctx.install) throw new Error('기기에 모델이 없어요. 오프라인 준비를 눌러 주세요.');
  const worker = new Worker(new URL('../asset-worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (fn, value) => {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', abort);
      worker.terminate();
      fn(value);
    };
    const abort = () => finish(reject, ctx.signal.reason);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(reject, new Error('40초간 다운로드 응답 없음')), 40000);
    };
    ctx.signal.addEventListener('abort', abort, { once: true });
    worker.onerror = (e) => finish(reject, new Error(e.message || '모델 다운로드 모듈 오류'));
    worker.onmessage = ({ data }) => {
      if (data.error) return finish(reject, new Error(data.error));
      if (data.bytes) return finish(resolve, data.bytes);
      reset();
      progress(data.progress);
    };
    reset();
    worker.postMessage([index, mirror]);
  });
}

async function oldOcr(lang) {
  // Read the Tesseract cache used by existing installations without creating
  // new cross-app databases or retaining any recognized text.
  if (
    !globalThis.indexedDB ||
    !indexedDB.databases ||
    !(await indexedDB.databases()).some((db) => db.name === 'keyval-store')
  )
    return;
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('keyval-store');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => request.transaction.abort();
  });
  try {
    if (!db.objectStoreNames.contains('keyval')) return;
    return await new Promise((resolve, reject) => {
      const get = db
        .transaction('keyval')
        .objectStore('keyval')
        .get('./' + lang + '.traineddata');
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
  } finally {
    db.close();
  }
}

async function asset(path, size, ctx, progress) {
  const { cache, signal, log } = ctx;
  const index = assets.findIndex((item) => item.path === path);
  if (index < 0 || assets[index].size !== size) throw new Error('알 수 없는 모델 파일');
  const urls = urlsFor(index),
    key = urls[0];
  if (cache) {
    try {
      const stored = await bounded(
        cache.match(key).then((r) => r?.arrayBuffer()),
        8000,
        '모델 읽기',
        signal
      );
      if (stored && (await verified(index, stored))) {
        progress(size);
        return new Uint8Array(stored);
      }
    } catch (e) {
      signal.throwIfAborted();
      log('모델 읽기 실패 · ' + errorText(e));
    }
  }
  let bytes;
  if (path.startsWith('./')) {
    const legacy = await bounded(oldOcr(path.slice(2, 5)), 3000, '기존 언어팩', signal).catch(() => null);
    if (legacy && (await verified(index, legacy))) bytes = new Uint8Array(legacy);
  }
  const errors = [];
  if (!bytes && navigator.onLine === false)
    throw new Error('저장되지 않은 모델이에요. 인터넷 연결 후 오프라인 준비를 눌러 주세요.');
  if (!bytes && !ctx.install) throw new Error('저장한 모델이 없어요. 해당 언어의 오프라인 준비가 필요해요.');
  // A verified cached part is never downloaded again. Retry a transient
  // failure across both mirrors once, without repeating the entire pack.
  const order = [...ctx.mirrors, ...ctx.mirrors];
  for (const [attempt, mirror] of order.entries()) {
    if (bytes) break;
    signal.throwIfAborted();
    if (attempt === 2) {
      if (navigator.onLine === false) break;
      ctx.report('파일을 받지 못해 다시 연결 중…');
      await bounded(new Promise((resolve) => setTimeout(resolve, 1200)), 3000, '재연결', signal);
    }
    try {
      bytes = await download(index, mirror, ctx, progress);
      ctx.mirrors = [mirror, 1 - mirror];
    } catch (e) {
      signal.throwIfAborted();
      const msg = new URL(urls[mirror]).host + ' ' + errorText(e);
      log(path.split('/').pop() + ' · ' + msg);
      errors.push(msg);
    }
  }
  if (!bytes) throw new Error(path.split('/').pop() + ' 다운로드 실패 · ' + errors.join(' / '));
  signal.throwIfAborted();
  if (cache) {
    try {
      await bounded(cache.put(key, new Response(bytes)), 15000, '모델 저장', signal);
    } catch (e) {
      signal.throwIfAborted();
      ctx.persisted = false;
      log('모델 저장 실패 · ' + errorText(e));
    }
  }
  return bytes;
}

async function modelBuffers(dir, ctx) {
  const pack = PACKS[dir];
  const total = Object.values(pack.files)
    .flat()
    .reduce((a, b) => a + b);
  let last = -1;
  const buffers = [];
  // At most two verified parts at a time. Write each to its own offset.
  for (const [name, sizes] of Object.entries(pack.files)) {
    const output = new Uint8Array(sizes.reduce((a, b) => a + b));
    const done = sizes.map(() => 0);
    const loaded = buffers.reduce((n, b) => n + b.byteLength, 0);
    let cursor = 0;
    const fill = async () => {
      while (cursor < sizes.length) {
        const i = cursor++;
        ctx.signal.throwIfAborted();
        const part = name + (sizes.length > 1 ? '.' + (i + 1) : '');
        const bytes = await asset(`@langle/mt-${dir}@${pack.version}/${part}`, sizes[i], ctx, (n) => {
          done[i] = Math.min(n, sizes[i]);
          const ratio = (loaded + done.reduce((sum, v) => sum + v, 0)) / total;
          const pct = Math.floor(ratio * 100);
          if (pct === last) return;
          last = pct;
          ctx.report(`번역 모델 준비 중 · ${pct}% (${Math.round(total / 1e6)} MB)`, 0.25 + 0.65 * ratio);
        });
        output.set(bytes, i * CHUNK);
      }
    };
    await Promise.all([fill(), fill()]);
    buffers.push(output.buffer);
  }
  return buffers;
}

// Talk to the bundled Bergamot worker directly. Await initialization before
// sending any translations. A failed worker must reject every outstanding call.
function connectWorker() {
  const worker = new Worker(new URL('./translation-worker.js', import.meta.url));
  const pending = new Map();
  let serial = 0,
    failure;
  function close(error = new Error('번역 엔진 종료')) {
    failure = error;
    worker.terminate();
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }
  worker.onerror = (e) => close(new Error(e.message || '번역 워커 실행 실패'));
  worker.onmessageerror = () => close(new Error('번역 워커 응답 오류'));
  worker.onmessage = ({ data: { id, result, error } }) => {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    if (error) job.reject(new Error(error.message || error.name || '번역 워커 오류'));
    else job.resolve(result);
  };
  function call(name, args, signal, transfer = []) {
    signal.throwIfAborted();
    if (failure) throw failure;
    const id = ++serial;
    const answer = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, name, args }, transfer);
    });
    return bounded(answer, 30000, '번역 엔진 ' + name, signal).finally(() => pending.delete(id));
  }
  return { call, close };
}

async function startBergamot(dir, ctx) {
  const { report, signal, log } = ctx;
  ctx.mirrors = [0, 1];
  try {
    ctx.cache = await bounded(caches.open(MODEL_CACHE), 6000, '저장 공간 열기', signal);
  } catch (e) {
    signal.throwIfAborted();
    log('모델 캐시 사용 불가 · ' + errorText(e));
  }
  ctx.persisted = Boolean(ctx.cache);
  report('번역 엔진 준비 중…', 0.18);
  const wasm = await asset(WASM, 5174294, ctx, (n) =>
    report('번역 엔진 준비 중…', 0.18 + (0.07 * n) / 5174294)
  );
  signal.throwIfAborted();
  const { call, close } = connectWorker();
  try {
    await call('initialize', [{ wasmBinary: wasm.buffer }], signal, [wasm.buffer]);
    report('번역 모델 준비 중…', 0.25);
    const buffers = await modelBuffers(dir, ctx);
    const [model, shortlist, ...vocabs] = buffers;
    const [from, to] = dir.split('-');
    const pair = { from, to };
    report('번역 모델 여는 중…', 0.91);
    await call('loadTranslationModel', [pair, { model, shortlist, vocabs }], signal, buffers);
    return {
      name: 'Bergamot 오프라인 번역',
      close,
      persisted: ctx.persisted,
      async run(lines, signal) {
        const texts = lines.map((text) => ({ text, html: false, qualityScores: false }));
        const answers = await call('translate', [{ models: [pair], texts }], signal);
        return answers.map((answer) => answer.target.text.trim());
      }
    };
  } catch (e) {
    close();
    throw e;
  }
}

async function startChrome(dir, { report, signal, log }) {
  if (!globalThis.Translator) return null;
  const [sourceLanguage, targetLanguage] = dir.split('-');
  const pair = { sourceLanguage, targetLanguage };
  const state = await bounded(Translator.availability(pair), 650, 'Chrome 번역 확인', signal);
  log('Chrome Translator · ' + state);
  if (state !== 'available') return null;
  const controller = new AbortController();
  try {
    const api = await bounded(
      Translator.create({
        ...pair,
        signal: controller.signal,
        monitor(m) {
          m.addEventListener('downloadprogress', ({ loaded }) => {
            if (!controller.signal.aborted)
              report(`Chrome 번역 모델 준비 중 · ${Math.round(loaded * 100)}%`, 0.2 + loaded * 0.7);
          });
        }
      }),
      60000,
      'Chrome 번역 준비',
      signal
    );
    return {
      name: 'Chrome 온디바이스 번역',
      persisted: true,
      close() {
        controller.abort();
        api.destroy();
      },
      async run(lines, signal) {
        const out = [];
        for (const line of lines) {
          const text = await bounded(api.translate(line, { signal }), 20000, 'Chrome 번역', signal);
          out.push(text.trim());
        }
        return out;
      }
    };
  } catch (e) {
    controller.abort();
    throw e;
  }
}

// A translation model may interpret an isolated sign as a proper name.
// Restrict fixed translations to exact, standalone signs.
const signs = [
  ['EXIT', '출구'],
  ['ENTRANCE', '입구'],
  ['EMERGENCY EXIT', '비상구'],
  ['NO ENTRY', '출입 금지'],
  ['NO SMOKING', '금연'],
  ['RESTROOM', '화장실'],
  ['NO PARKING', '주차 금지'],
  ['NO STOPPING', '정차 금지'],
  ['TOW-AWAY ZONE', '견인 구역'],
  ['DURING SNOW REMOVAL', '제설 작업 중'],
  ['DURING STREET CLEANING', '도로 청소 중'],
  ['WHEN FLASHING', '점멸 시'],
  ['NO WAITING', '대기 금지'],
  ['NO PARKING OR WAITING', '주차 및 대기 금지'],
  ['BETWEEN SIGNS', '표지판 사이'],
  ['EITHER SIDE', '양쪽 모두'],
  ['NO LEFT TURN', '좌회전 금지'],
  ['NO RIGHT TURN', '우회전 금지'],
  ['DO NOT ENTER', '진입 금지'],
  ['INFORMATION DESK', '안내 데스크']
];
const signTable = {
  'en-ko': new Map(signs),
  'ko-en': new Map(signs.map(([en, ko]) => [ko, en]))
};

export function signTranslation(direction, text) {
  if (direction !== 'en-ko') return signTable[direction]?.get(text);
  // Preserve an explicit uppercase vehicle-class abbreviation verbatim.
  // Never infer an omitted class, exception, time window, or direction.
  const restricted = /^No (TNC|BUS|TAXI|TRUCK|RV|EV) (Parking|Stopping)( or Waiting)?$/i.exec(text);
  if (restricted && /^[A-Z]+$/.test(restricted[1])) {
    const action = restricted[2].toUpperCase() === 'PARKING' ? '주차' : '정차';
    return restricted[1] + ' ' + action + (restricted[3] ? ' 및 대기' : '') + ' 금지';
  }
  const key = text === 'TOW AWAY ZONE' ? 'TOW-AWAY ZONE' : text;
  return signTable[direction].get(key);
}

export class LocalEngine {
  constructor(direction, log) {
    this.direction = direction;
    this.lang = direction === 'en-ko' ? 'eng' : 'kor';
    this.log = log;
    this.cache = new Map();
  }

  dispose() {
    this.ocr?.terminate();
    this.translator?.close();
    this.ocr = this.translator = null;
    this.cache.clear();
  }

  async prepareOcr({ signal, report, install = false }, retry = true) {
    if (this.ocr) return;
    const lang = this.lang;
    const base = new URL('../vendor/tesseract/', import.meta.url).href;
    const options = { signal, report, log: this.log, mirrors: [0, 1], install };
    try {
      options.cache = await bounded(caches.open(MODEL_CACHE), 5000, 'OCR 저장 공간', signal);
    } catch (e) {
      signal.throwIfAborted();
    }
    options.persisted = !!options.cache;
    const path = './' + lang + '.traineddata';
    const size = assets.find((a) => a.path === path).size;
    report('글자 인식 준비 중…', 0.04);
    const [bytes, { default: Tesseract }] = await Promise.all([
      asset(path, size, options, (n) => report('글자 인식 준비 중 · 언어팩', 0.05 + (0.08 * n) / size)),
      bounded(
        import('../vendor/tesseract/tesseract.esm.min.js').catch(
          () => import('../vendor/tesseract/tesseract.esm.min.js?retry=1')
        ),
        45000,
        'OCR 모듈',
        signal
      )
    ]);
    signal.throwIfAborted();
    this.ocrPersisted = options.persisted;
    report('글자 인식 엔진 여는 중…', 0.14);
    let rejectWorker;
    const failed = new Promise((_, reject) => {
      rejectWorker = reject;
    });
    const starting = Tesseract.createWorker([{ code: lang, data: bytes }], 1, {
      workerPath: new URL('./ocr-worker.js', import.meta.url).href,
      corePath: base + 'core',
      langPath: base,
      cacheMethod: 'none',
      workerBlobURL: false,
      errorHandler: (err) =>
        rejectWorker(
          new Error(
            err && String(err) !== 'undefined'
              ? errorText(err)
              : 'OCR 워커를 열 수 없어요. 오프라인 설치와 저장 공간을 확인해 주세요.'
          )
        )
    });
    try {
      this.ocr = await bounded(Promise.race([starting, failed]), 30000, 'OCR 초기화', signal);
      this.log('OCR 준비 완료 · ' + lang);
    } catch (e) {
      starting.then(
        (w) => w.terminate(),
        () => {}
      );
      signal.throwIfAborted();
      if (!retry) throw e;
      this.log('OCR 초기화 재시도 · ' + errorText(e));
      report('글자 인식 엔진 다시 여는 중…', 0.14);
      return this.prepareOcr({ signal, report, install }, false);
    }
  }

  async recognize(canvas, psm, signal, retry = true, limit = 25000) {
    // Tesseract encodes a canvas asynchronously, then posts to its worker.
    // A mode change halfway through used to terminate that worker before
    // toBlob completed. Keep encoding on our side of the cancellation check.
    signal.throwIfAborted();
    const input =
      typeof canvas?.toBlob === 'function'
        ? await bounded(
            canvasToBlob(canvas).then((blob) => blob.arrayBuffer()),
            10000,
            '인식 이미지 준비',
            signal
          )
        : canvas;
    signal.throwIfAborted();
    const worker = this.ocr;
    try {
      const result = await bounded(
        worker.recognize(
          input,
          {
            tessedit_pageseg_mode: String(psm),
            user_defined_dpi: '300'
          },
          { text: true, blocks: true }
        ),
        limit,
        '글자 인식',
        signal
      );
      return result.data;
    } catch (e) {
      if (this.ocr === worker) {
        this.ocr = null;
        worker?.terminate();
      }
      signal.throwIfAborted();
      if (!retry || !this.ocrPersisted || this.ocr) throw e;
      // One local restart per failed frame, with no new downloads. A
      // timeout, OOM or dead worker must not leave the camera loop stuck.
      this.log('글자 인식 다시 시작 · ' + errorText(e));
      await this.prepareOcr({ signal, report() {}, install: false }, false);
      return this.recognize(input, psm, signal, false);
    }
  }

  async prepareTranslation(ctx, fallback = false) {
    if (this.translator) return;
    const { signal, report } = ctx;
    const options = { signal, report, log: this.log, install: !fallback && ctx.install === true };
    const probe = this.lang === 'eng' ? 'Hello' : '안녕하세요';
    report('번역 엔진 확인 중…', 0.16);
    let cachedLocal = false;
    try {
      cachedLocal = localStorage.getItem('camera-ready-' + this.direction) === PACKS[this.direction].version;
    } catch {}
    if (!fallback && !cachedLocal) {
      let native;
      try {
        native = await startChrome(this.direction, options);
        if (native) {
          if (!(await native.run([probe], signal))[0]) throw new Error('빈 번역 결과');
          this.translator = native;
          this.log(native.name + ' 준비 완료');
          return;
        }
      } catch (e) {
        native?.close();
        signal.throwIfAborted();
        this.log('Chrome 번역 전환 · ' + errorText(e));
      }
    }
    const local = await startBergamot(this.direction, options);
    try {
      report('번역 동작 확인 중…', 0.95);
      if (!(await local.run([probe], signal))[0]) throw new Error('번역 모델이 빈 결과를 반환했어요.');
      this.translator = local;
      if (local.persisted) {
        try {
          localStorage.setItem('camera-ready-' + this.direction, PACKS[this.direction].version);
        } catch {}
      }
      this.log(local.name + ' 준비 완료');
    } catch (e) {
      local.close();
      throw e;
    }
  }

  async translate(lines, ctx) {
    const { signal } = ctx;
    const answers = new Map(
      lines.map((text) => [
        text,
        isValue(text) ? text : (signTranslation(this.direction, text) ?? this.cache.get(text))
      ])
    );
    const missing = [...answers.keys()].filter((text) => !answers.get(text));
    const jobs = missing.flatMap((line) =>
      (line.match(/[\s\S]{1,800}/gu) || []).map((text) => ({ line, text }))
    );
    for (let i = 0; i < jobs.length; i += 4) {
      const batch = jobs.slice(i, i + 4);
      const inputs = batch.map((job) => job.text);
      let result;
      for (;;) {
        signal.throwIfAborted();
        const translator = this.translator;
        try {
          result = await translator.run(inputs, signal);
          if (result.length !== inputs.length || result.some((t) => !t)) throw new Error('빈 번역 결과');
          break;
        } catch (e) {
          signal.throwIfAborted();
          translator.close();
          this.translator = null;
          if (!translator.name.startsWith('Chrome')) throw e;
          this.log('Chrome 번역 실패 · ' + errorText(e));
          await this.prepareTranslation(ctx, true);
        }
      }
      batch.forEach(({ line }, j) =>
        answers.set(line, [answers.get(line), result[j]].filter(Boolean).join(' '))
      );
    }
    signal.throwIfAborted();
    for (const line of missing) {
      this.cache.set(line, answers.get(line));
      if (this.cache.size > 250) this.cache.delete(this.cache.keys().next().value);
    }
    return lines.map((line) => answers.get(line));
  }
}
