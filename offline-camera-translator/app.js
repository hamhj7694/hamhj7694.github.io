import Tesseract from './vendor/tesseract/tesseract.esm.min.js';
import { BatchTranslator, TranslatorBacking } from './vendor/bergamot/translator.js';

const $ = (id) => document.getElementById(id);
const els = {
  directionButton: $('directionButton'), sourceLabel: $('sourceLabel'), targetLabel: $('targetLabel'),
  video: $('cameraVideo'), preview: $('previewImage'), placeholder: $('cameraPlaceholder'),
  cameraButton: $('cameraButton'), captureButton: $('captureButton'), photoInput: $('photoInput'), cameraInput: $('cameraInput'),
  textInput: $('textInput'), textTranslateButton: $('textTranslateButton'), prepareButton: $('prepareButton'),
  progressText: $('progressText'), progressBar: $('progressBar'), resultCard: $('resultCard'),
  fullResult: $('fullResult'), pairsResult: $('pairsResult'), originalResult: $('originalResult'),
  originalEditor: $('originalEditor'), engineLabel: $('engineLabel'), historyCard: $('historyCard'), historyList: $('historyList')
};

let direction = localStorage.getItem('direction') || 'en-ko';
let stream = null;
let currentOriginal = '';
let currentTranslation = '';
let currentPairs = [];
let currentImageBlob = null;
let currentEngine = '';
const ocrWorkers = new Map();
let bergamotTranslator = null;
let bergamotProgress = null;

const MODEL_PACKS = {
  'en-ko': {
    bases: ['./models/en-ko/', 'https://unpkg.com/@langle/mt-en-ko@2026.1125.0/', 'https://cdn.jsdelivr.net/npm/@langle/mt-en-ko@2026.1125.0/'],
    files: {
      model: ['model.enko.intgemm.alphas.bin.1','model.enko.intgemm.alphas.bin.2','model.enko.intgemm.alphas.bin.3','model.enko.intgemm.alphas.bin.4','model.enko.intgemm.alphas.bin.5','model.enko.intgemm.alphas.bin.6'],
      lex: ['lex.50.50.enko.s2t.bin'],
      srcvocab: ['srcvocab.enko.spm'],
      trgvocab: ['trgvocab.enko.spm']
    },
    total: 51905932
  },
  'ko-en': {
    bases: ['./models/ko-en/', 'https://unpkg.com/@langle/mt-ko-en@2026.1210.0/', 'https://cdn.jsdelivr.net/npm/@langle/mt-ko-en@2026.1210.0/'],
    files: {
      model: ['model.koen.intgemm.alphas.bin.1','model.koen.intgemm.alphas.bin.2','model.koen.intgemm.alphas.bin.3','model.koen.intgemm.alphas.bin.4','model.koen.intgemm.alphas.bin.5','model.koen.intgemm.alphas.bin.6'],
      lex: ['lex.50.50.koen.s2t.bin.1','lex.50.50.koen.s2t.bin.2'],
      vocab: ['vocab.koen.spm']
    },
    total: 54005366
  }
};

function langs() { return direction === 'en-ko' ? { from:'en', to:'ko', ocr:'eng' } : { from:'ko', to:'en', ocr:'kor' }; }
function setProgress(text, ratio = null) {
  els.progressText.textContent = text;
  els.progressBar.style.width = ratio == null ? '0%' : `${Math.max(0, Math.min(100, ratio * 100))}%`;
}
function updateDirection() {
  const enKo = direction === 'en-ko';
  els.sourceLabel.textContent = enKo ? '영어' : '한국어';
  els.targetLabel.textContent = enKo ? '한국어' : '영어';
  localStorage.setItem('direction', direction);
}
els.directionButton.addEventListener('click', () => {
  direction = direction === 'en-ko' ? 'ko-en' : 'en-ko';
  updateDirection();
  setProgress(`${els.sourceLabel.textContent} → ${els.targetLabel.textContent} 방향으로 바꿨어요.`);
});
updateDirection();

async function startCamera() {
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
    els.video.srcObject = null;
    els.captureButton.disabled = true;
    els.cameraButton.textContent = '카메라 켜기';
    els.placeholder.hidden = false;
    return;
  }
  try {
    setProgress('카메라를 여는 중…');
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false
    });
    els.video.srcObject = stream;
    await els.video.play();
    els.preview.hidden = true;
    els.video.hidden = false;
    els.placeholder.hidden = true;
    els.captureButton.disabled = false;
    els.cameraButton.textContent = '카메라 끄기';
    setProgress('글자가 가이드 안에 들어오게 맞추고 촬영하세요.', 1);
  } catch (error) {
    setProgress('카메라를 열 수 없어요. 사진 선택이나 기본 카메라 앱으로 찍기를 사용하세요.');
  }
}
els.cameraButton.addEventListener('click', startCamera);

function canvasToBlob(canvas, type = 'image/jpeg', quality = .92) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function imageBlobToOcrBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.filter = 'grayscale(1) contrast(1.12)';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvasToBlob(canvas, 'image/png');
}

async function getOcrWorker(lang) {
  if (ocrWorkers.has(lang)) return ocrWorkers.get(lang);
  const base = new URL('./vendor/tesseract/', location.href).href;
  const promise = Tesseract.createWorker(lang, 1, {
    workerPath: `${base}worker.min.js`,
    corePath: `${base}core`,
    langPath: 'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int',
    workerBlobURL: false,
    logger: (message) => {
      if (message.status === 'recognizing text') setProgress(`글자를 읽는 중… ${Math.round(message.progress * 100)}%`, .15 + message.progress * .45);
      else if (message.progress != null) setProgress(`OCR 준비 중… ${Math.round(message.progress * 100)}%`, message.progress * .15);
    }
  });
  ocrWorkers.set(lang, promise);
  try { return await promise; } catch (error) { ocrWorkers.delete(lang); throw error; }
}

async function runOcr(blob) {
  const { ocr } = langs();
  setProgress('OCR 모델을 준비하는 중…', .05);
  const worker = await getOcrWorker(ocr);
  const ocrBlob = await imageBlobToOcrBlob(blob);
  const { data } = await worker.recognize(ocrBlob);
  const text = (data.text || '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('글자를 찾지 못했어요. 더 가까이, 밝게, 정면으로 다시 찍어보세요.');
  return text;
}

async function chromeTranslate(text, from, to, onChunk) {
  if (!('Translator' in window)) throw new Error('Chrome Translator unavailable');
  const availability = await Translator.availability({ sourceLanguage: from, targetLanguage: to });
  if (availability === 'unavailable') throw new Error('Chrome Translator unavailable');
  const translator = await Translator.create({
    sourceLanguage: from,
    targetLanguage: to,
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', (event) => {
        setProgress(`Chrome 번역 모델 다운로드 중… ${Math.round(event.loaded * 100)}%`, .6 + event.loaded * .25);
      });
    }
  });
  try {
    const chunks = splitChunks(text);
    const output = [];
    for (let i = 0; i < chunks.length; i++) {
      const translated = await translator.translate(chunks[i]);
      output.push(translated);
      onChunk?.(output.join('\n'), (i + 1) / chunks.length);
    }
    return output.join('\n');
  } finally {
    translator.destroy?.();
  }
}

class LangleBacking extends TranslatorBacking {
  constructor() {
    super({ downloadTimeout: 0, pivotLanguage: null, registry: [{ from:'en', to:'ko' }, { from:'ko', to:'en' }] });
  }
  async loadTranslationModel({ from, to }) {
    const pack = MODEL_PACKS[`${from}-${to}`];
    if (!pack) throw new Error(`No model for ${from}-${to}`);
    let downloaded = 0;
    const buffers = {};
    for (const [name, parts] of Object.entries(pack.files)) {
      const chunks = [];
      for (const part of parts) {
        let buffer = null;
        let lastError = null;
        for (const base of pack.bases) {
          try {
            const response = await fetch(base + part, { credentials: 'omit' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            buffer = await response.arrayBuffer();
            break;
          } catch (error) { lastError = error; }
        }
        if (!buffer) throw new Error(`번역 모델 다운로드 실패: ${part} (${lastError?.message || 'network'})`);
        chunks.push(new Uint8Array(buffer));
        downloaded += buffer.byteLength;
        bergamotProgress?.(downloaded / pack.total);
      }
      const joined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
      buffers[name] = joined.buffer;
    }
    const vocabs = buffers.vocab ? [buffers.vocab] : [buffers.srcvocab, buffers.trgvocab];
    return { model: buffers.model, shortlist: buffers.lex, vocabs, config: { 'gemm-precision': 'int8shiftAlphaAll' } };
  }
}

function getBergamot() {
  if (!bergamotTranslator) {
    bergamotTranslator = new BatchTranslator(
      { pivotLanguage: null, downloadTimeout: 0, workers: 1, batchSize: 4 },
      new LangleBacking()
    );
  }
  return bergamotTranslator;
}

async function bergamotTranslate(text, from, to, onChunk) {
  bergamotProgress = (ratio) => setProgress(`번역 모델 준비 중… ${Math.round(ratio * 100)}%`, .55 + ratio * .3);
  const translator = getBergamot();
  const chunks = splitChunks(text, 900);
  const output = [];
  for (let i = 0; i < chunks.length; i++) {
    const response = await translator.translate({ from, to, text: chunks[i], html: false });
    output.push(response.target.text.trim());
    onChunk?.(output.join('\n'), (i + 1) / chunks.length);
  }
  bergamotProgress = null;
  return output.join('\n');
}

function splitChunks(text, maxLength = 1400) {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  for (const line of lines.length ? lines : [text]) {
    if (line.length > maxLength) {
      if (current) chunks.push(current);
      for (let i = 0; i < line.length; i += maxLength) chunks.push(line.slice(i, i + maxLength));
      current = '';
    } else if ((current + '\n' + line).length > maxLength) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function translateText(text) {
  const { from, to } = langs();
  setProgress('번역하는 중…', .62);
  const onChunk = (partial, ratio) => {
    currentTranslation = partial;
    renderResult();
    setProgress(`번역하는 중… ${Math.round(ratio * 100)}%`, .62 + ratio * .35);
  };
  try {
    const translated = await chromeTranslate(text, from, to, onChunk);
    currentEngine = 'Chrome 온디바이스 번역';
    return translated;
  } catch (chromeError) {
    setProgress('Bergamot 오프라인 번역 모델로 전환하는 중…', .58);
    const translated = await bergamotTranslate(text, from, to, onChunk);
    currentEngine = 'Bergamot 오프라인 번역';
    return translated;
  }
}

function makePairs(original, translated) {
  const sourceLines = original.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const targetLines = translated.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (sourceLines.length === targetLines.length) return sourceLines.map((source, i) => ({ source, target: targetLines[i] }));
  return [{ source: original, target: translated }];
}

function renderResult() {
  els.resultCard.hidden = false;
  els.fullResult.textContent = currentTranslation;
  els.originalEditor.value = currentOriginal;
  els.engineLabel.textContent = currentEngine;
  currentPairs = makePairs(currentOriginal, currentTranslation);
  els.pairsResult.replaceChildren(...currentPairs.map((pair) => {
    const div = document.createElement('div');
    div.className = 'pair';
    const small = document.createElement('small');
    small.textContent = pair.source;
    const strong = document.createElement('strong');
    strong.textContent = pair.target;
    div.append(small, strong);
    return div;
  }));
}

async function completeTranslation(original, imageBlob = undefined) {
  currentOriginal = original.trim();
  currentTranslation = '';
  if (imageBlob !== undefined) currentImageBlob = imageBlob;
  renderResult();
  const translated = await translateText(currentOriginal);
  currentTranslation = translated.trim();
  renderResult();
  await saveHistory();
  setProgress('번역 완료. 전체 번역문을 복사하거나 파일로 저장할 수 있어요.', 1);
  els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function processImage(blob) {
  if (!blob) return;
  currentImageBlob = blob;
  els.preview.src = URL.createObjectURL(blob);
  els.preview.hidden = false;
  els.video.hidden = true;
  els.placeholder.hidden = true;
  try {
    const original = await runOcr(blob);
    await completeTranslation(original, blob);
  } catch (error) {
    console.error(error);
    setProgress(error.message || '처리 중 문제가 생겼어요. 다시 시도해주세요.');
  }
}

els.captureButton.addEventListener('click', async () => {
  if (!stream || !els.video.videoWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = els.video.videoWidth;
  canvas.height = els.video.videoHeight;
  canvas.getContext('2d').drawImage(els.video, 0, 0);
  const blob = await canvasToBlob(canvas);
  await processImage(blob);
});
for (const input of [els.photoInput, els.cameraInput]) {
  input.addEventListener('change', () => processImage(input.files?.[0]));
}
els.textTranslateButton.addEventListener('click', async () => {
  const text = els.textInput.value.trim();
  if (!text) { setProgress('번역할 텍스트를 입력해주세요.'); return; }
  const hangul = (text.match(/[가-힣]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (hangul > latin && direction !== 'ko-en') { direction = 'ko-en'; updateDirection(); }
  if (latin > hangul && direction !== 'en-ko') { direction = 'en-ko'; updateDirection(); }
  try { await completeTranslation(text, null); }
  catch (error) { console.error(error); setProgress(error.message || '번역 중 문제가 생겼어요.'); }
});
$('retranslateButton').addEventListener('click', async () => {
  try { await completeTranslation(els.originalEditor.value, currentImageBlob); }
  catch (error) { setProgress(error.message || '다시 번역하지 못했어요.'); }
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((item) => item.classList.toggle('active', item === tab));
    els.fullResult.hidden = tab.dataset.tab !== 'full';
    els.pairsResult.hidden = tab.dataset.tab !== 'pairs';
    els.originalResult.hidden = tab.dataset.tab !== 'original';
  });
});

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    setProgress(`${label} 복사 완료.`, 1);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    setProgress(`${label} 복사 완료.`, 1);
  }
}
$('copyTranslationButton').addEventListener('click', () => copyText(currentTranslation, '번역문 전체'));
$('copyOriginalButton').addEventListener('click', () => copyText(currentOriginal, '원문 전체'));

function fileStamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('downloadTxtButton').addEventListener('click', () => {
  const content = `[번역문]\n${currentTranslation}\n\n[원문]\n${currentOriginal}\n`;
  downloadBlob(new Blob([content], { type: 'text/plain;charset=utf-8' }), `translation-${direction}-${fileStamp()}.txt`);
  setProgress('TXT 파일을 저장했어요.', 1);
});

function wrapText(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue; }
    let line = '';
    for (const char of paragraph) {
      if (ctx.measureText(line + char).width > maxWidth && line) { lines.push(line); line = char; }
      else line += char;
    }
    lines.push(line);
  }
  return lines;
}

async function makePngBlob(includeOriginal) {
  const width = 1080;
  const padding = 64;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = '42px system-ui, sans-serif';
  const translatedLines = wrapText(measure, currentTranslation, width - padding * 2);
  measure.font = '30px system-ui, sans-serif';
  const originalLines = wrapText(measure, currentOriginal, width - padding * 2);
  let imageHeight = 0;
  let bitmap = null;
  if (includeOriginal && currentImageBlob) {
    bitmap = await createImageBitmap(currentImageBlob);
    imageHeight = Math.round((width - padding * 2) * bitmap.height / bitmap.width);
  }
  const height = padding * 2 + 90 + imageHeight + (imageHeight ? 36 : 0) + translatedLines.length * 62 + 54 + originalLines.length * 44;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.min(height, 12000);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, canvas.height);
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 44px system-ui, sans-serif';
  ctx.fillText(direction === 'en-ko' ? '영어 → 한국어 번역' : '한국어 → 영어 번역', padding, padding + 44);
  let y = padding + 110;
  if (bitmap) {
    ctx.drawImage(bitmap, padding, y, width - padding * 2, imageHeight);
    y += imageHeight + 36;
    bitmap.close?.();
  }
  ctx.font = '42px system-ui, sans-serif';
  for (const line of translatedLines) { ctx.fillText(line, padding, y); y += 62; }
  y += 28;
  ctx.fillStyle = '#64748b';
  ctx.font = '30px system-ui, sans-serif';
  for (const line of originalLines) { ctx.fillText(line, padding, y); y += 44; }
  return canvasToBlob(canvas, 'image/png');
}
$('downloadPngButton').addEventListener('click', async () => {
  downloadBlob(await makePngBlob(false), `translation-${direction}-${fileStamp()}.png`);
  setProgress('번역 PNG 이미지를 저장했어요.', 1);
});
$('downloadOriginalPngButton').addEventListener('click', async () => {
  downloadBlob(await makePngBlob(true), `translation-${direction}-${fileStamp()}-original.png`);
  setProgress('원본+번역 PNG 이미지를 저장했어요.', 1);
});
$('shareButton').addEventListener('click', async () => {
  const png = await makePngBlob(false);
  const file = new File([png], `translation-${direction}-${fileStamp()}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) await navigator.share({ title: '번역 결과', text: currentTranslation, files: [file] });
  else if (navigator.share) await navigator.share({ title: '번역 결과', text: currentTranslation });
  else await copyText(currentTranslation, '번역문 전체');
});

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('offline-camera-translator', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('history', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function dbAction(mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('history', mode);
    const request = action(tx.objectStore('history'));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}
async function saveHistory() {
  const item = { id: crypto.randomUUID(), createdAt: Date.now(), direction, original: currentOriginal, translation: currentTranslation, engine: currentEngine };
  await dbAction('readwrite', (store) => store.put(item));
}
async function renderHistory() {
  const items = (await dbAction('readonly', (store) => store.getAll())).sort((a, b) => b.createdAt - a.createdAt);
  els.historyList.replaceChildren(...(items.length ? items.map((item) => {
    const button = document.createElement('button');
    button.className = 'history-item';
    button.type = 'button';
    const strong = document.createElement('strong');
    strong.textContent = item.translation;
    const span = document.createElement('span');
    span.textContent = `${new Date(item.createdAt).toLocaleString('ko-KR')} · ${item.direction === 'en-ko' ? '영어→한국어' : '한국어→영어'} · ${item.original}`;
    button.append(strong, span);
    button.addEventListener('click', () => {
      direction = item.direction;
      updateDirection();
      currentOriginal = item.original;
      currentTranslation = item.translation;
      currentEngine = item.engine || '';
      renderResult();
      els.historyCard.hidden = true;
    });
    return button;
  }) : [Object.assign(document.createElement('p'), { textContent: '아직 기록이 없어요.' })]));
}
$('historyButton').addEventListener('click', async () => { els.historyCard.hidden = false; await renderHistory(); });
$('closeHistoryButton').addEventListener('click', () => { els.historyCard.hidden = true; });
$('exportHistoryButton').addEventListener('click', async () => {
  const items = await dbAction('readonly', (store) => store.getAll());
  downloadBlob(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }), `translation-history-${fileStamp()}.json`);
});

els.prepareButton.addEventListener('click', async () => {
  try {
    setProgress('오프라인 모델을 준비하는 중…', .05);
    await getOcrWorker(langs().ocr);
    let chromeReady = false;
    if ('Translator' in window) {
      const { from, to } = langs();
      const availability = await Translator.availability({ sourceLanguage: from, targetLanguage: to });
      if (availability !== 'unavailable') {
        const translator = await Translator.create({ sourceLanguage: from, targetLanguage: to });
        translator.destroy?.();
        chromeReady = true;
      }
    }
    if (!chromeReady) {
      bergamotProgress = (ratio) => setProgress(`번역 모델 다운로드 중… ${Math.round(ratio * 100)}%`, .15 + ratio * .8);
      await bergamotTranslate('Hello', langs().from, langs().to);
      bergamotProgress = null;
    }
    await navigator.storage?.persist?.();
    setProgress('오프라인 준비 완료. 이제 비행기 모드에서도 사용할 수 있어요.', 1);
  } catch (error) {
    console.error(error);
    setProgress(`오프라인 준비 실패: ${error.message}`);
  }
});

window.addEventListener('paste', (event) => {
  const image = [...event.clipboardData.files].find((file) => file.type.startsWith('image/'));
  if (image) processImage(image);
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Service worker failed', error));
}
