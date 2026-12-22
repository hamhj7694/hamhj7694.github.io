import Tesseract from './vendor/tesseract/tesseract.esm.min.js';
import { BatchTranslator, TranslatorBacking } from './vendor/bergamot/translator.js';

const $ = (id) => document.getElementById(id);
const els = {
  directionButton: $('directionButton'), sourceLabel: $('sourceLabel'), targetLabel: $('targetLabel'),
  frame: $('cameraFrame'), video: $('cameraVideo'), preview: $('previewImage'), placeholder: $('cameraPlaceholder'),
  overlayLayer: $('overlayLayer'), liveStatus: $('liveStatus'),
  cameraButton: $('cameraButton'), placeholderCameraButton: $('placeholderCameraButton'),
  captureButton: $('captureButton'), textButton: $('textButton'), photoInput: $('photoInput'), cameraInput: $('cameraInput'),
  toolsButton: $('toolsButton'), toolsCard: $('toolsCard'), textInput: $('textInput'),
  textTranslateButton: $('textTranslateButton'), prepareButton: $('prepareButton'),
  progressText: $('progressText'), progressBar: $('progressBar'), resultCard: $('resultCard'),
  pairsResult: $('pairsResult'), originalEditor: $('originalEditor'), engineLabel: $('engineLabel'),
  historyCard: $('historyCard'), historyList: $('historyList')
};

let direction = localStorage.getItem('direction') || 'en-ko';
let stream = null;
let currentOriginal = '';
let currentTranslation = '';
let currentPairs = [];
let currentImageBlob = null;
let currentEngine = '';
let liveItems = [];
let selectedIndex = -1;
let liveBusy = false;
let liveTimer = null;
let previewMode = false;
let ocrQuiet = false;
let lastLiveSignature = '';
let scanGeneration = 0;
const translationCache = new Map();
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
  if (text) els.liveStatus.textContent = text;
}
function setLiveStatus(text) { els.liveStatus.textContent = text; }
function updateDirection() {
  const enKo = direction === 'en-ko';
  els.sourceLabel.textContent = enKo ? '영어' : '한국어';
  els.targetLabel.textContent = enKo ? '한국어' : '영어';
  localStorage.setItem('direction', direction);
}
els.directionButton.addEventListener('click', () => {
  direction = direction === 'en-ko' ? 'ko-en' : 'en-ko';
  updateDirection();
  translationCache.clear();
  lastLiveSignature = '';
  scanGeneration++;
  clearOverlay();
  setProgress(`${els.sourceLabel.textContent} → ${els.targetLabel.textContent} 방향으로 바꿨어요.`);
  scheduleLiveScan(100);
});
updateDirection();

async function startCamera() {
  if (stream) {
    stopCamera();
    return;
  }
  try {
    setProgress('카메라를 여는 중…');
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
      audio: false
    });
    els.video.srcObject = stream;
    await els.video.play();
    if (previewMode) {
      els.captureButton.disabled = false;
      els.cameraButton.textContent = '카메라 끄기';
      return;
    }
    previewMode = false;
    els.preview.hidden = true;
    els.video.hidden = false;
    els.placeholder.hidden = true;
    els.captureButton.disabled = false;
    els.cameraButton.textContent = '카메라 끄기';
    setLiveStatus('글자를 비추면 자동으로 번역돼요');
    scheduleLiveScan(150);
  } catch (error) {
    els.placeholder.hidden = false;
    setProgress('카메라를 열 수 없어요. 사진 선택이나 기본 카메라 앱으로 찍기를 사용하세요.');
  }
}
function stopCamera() {
  scanGeneration++;
  clearTimeout(liveTimer);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  els.video.srcObject = null;
  els.captureButton.disabled = true;
  els.cameraButton.textContent = '카메라 켜기';
  els.placeholder.hidden = false;
  clearOverlay();
  setLiveStatus('카메라가 꺼져 있어요');
}
els.cameraButton.addEventListener('click', startCamera);
els.placeholderCameraButton.addEventListener('click', startCamera);

function canvasToBlob(canvas, type = 'image/jpeg', quality = .92) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function imageToCanvas(blob, maxSide = 1800, preprocess = true) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (preprocess) ctx.filter = 'grayscale(1) contrast(1.12)';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas;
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
      if (ocrQuiet) return;
      if (message.status === 'recognizing text') setProgress(`글자를 읽는 중… ${Math.round(message.progress * 100)}%`, .15 + message.progress * .45);
      else if (message.progress != null) setProgress(`OCR 준비 중… ${Math.round(message.progress * 100)}%`, message.progress * .15);
    }
  });
  ocrWorkers.set(lang, promise);
  try { return await promise; } catch (error) { ocrWorkers.delete(lang); throw error; }
}

function normalizeOcrLines(data, width, height) {
  const blockLines = (data.blocks || []).flatMap((block) =>
    (block.paragraphs || []).flatMap((paragraph) => paragraph.lines || []));
  const rawLines = blockLines.length
    ? blockLines
    : (data.text || '').split(/\n+/).map((text) => ({ text, confidence: 100, bbox: null }));
  return rawLines
    .map((line) => ({
      source: (line.text || '').replace(/\s+/g, ' ').trim(),
      confidence: Number(line.confidence ?? 100),
      bbox: line.bbox ? {
        x0: line.bbox.x0 / width, y0: line.bbox.y0 / height,
        x1: line.bbox.x1 / width, y1: line.bbox.y1 / height
      } : null
    }))
    .filter((line) => (line.source.length >= 2 || line.confidence >= 65) && line.confidence >= 25)
    .slice(0, 40);
}

async function runOcrDetailed(input, { quiet = false, ocrLang = null } = {}) {
  const ocr = ocrLang || langs().ocr;
  if (!quiet) setProgress('OCR 모델을 준비하는 중…', .05);
  const worker = await getOcrWorker(ocr);
  const canvas = input instanceof HTMLCanvasElement ? input : await imageToCanvas(input);
  ocrQuiet = quiet;
  try {
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    const lines = normalizeOcrLines(data, canvas.width, canvas.height);
    return { text: lines.map((line) => line.source).join('\n'), lines, width: canvas.width, height: canvas.height };
  } finally {
    ocrQuiet = false;
  }
}

async function runOcr(blob) {
  const result = await runOcrDetailed(blob);
  if (!result.text) throw new Error('글자를 찾지 못했어요. 더 가까이, 밝게, 정면으로 다시 찍어보세요.');
  return result.text;
}

async function chromeTranslate(text, from, to, onChunk, quiet = false) {
  if (!('Translator' in window)) throw new Error('Chrome Translator unavailable');
  const availability = await Translator.availability({ sourceLanguage: from, targetLanguage: to });
  if (availability === 'unavailable') throw new Error('Chrome Translator unavailable');
  const translator = await Translator.create({
    sourceLanguage: from,
    targetLanguage: to,
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', (event) => {
        if (quiet) setLiveStatus(`번역 모델 다운로드 중… ${Math.round(event.loaded * 100)}% (처음 한 번만)`); else setProgress(`Chrome 번역 모델 다운로드 중… ${Math.round(event.loaded * 100)}%`, .6 + event.loaded * .25);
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

async function bergamotTranslate(text, from, to, onChunk, quiet = false) {
  bergamotProgress = quiet ? (ratio) => setLiveStatus(`번역 모델 다운로드 중… ${Math.round(ratio * 100)}% (처음 한 번만)`) : (ratio) => setProgress(`번역 모델 준비 중… ${Math.round(ratio * 100)}%`, .55 + ratio * .3);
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

async function translateText(text, { quiet = false, onPartial = null } = {}) {
  const { from, to } = langs();
  if (!quiet) setProgress('번역하는 중…', .62);
  const onChunk = (partial, ratio) => {
    onPartial?.(partial, ratio);
    if (!quiet) setProgress(`번역하는 중… ${Math.round(ratio * 100)}%`, .62 + ratio * .35);
  };
  try {
    const translated = await chromeTranslate(text, from, to, onChunk, quiet);
    currentEngine = 'Chrome 온디바이스 번역';
    return translated;
  } catch (chromeError) {
    if (!quiet) setProgress('Bergamot 오프라인 번역 모델로 전환하는 중…', .58);
    const translated = await bergamotTranslate(text, from, to, onChunk, quiet);
    currentEngine = 'Bergamot 오프라인 번역';
    return translated;
  }
}

async function translateLines(lines, { quiet = false } = {}) {
  const unique = [...new Set(lines.map((line) => line.trim()).filter(Boolean))];
  const missing = unique.filter((line) => !translationCache.has(`${direction}:${line}`));
  if (missing.length) {
    const joined = missing.join('\n');
    const translated = await translateText(joined, { quiet });
    const parts = translated.split(/\n+/).map((line) => line.trim()).filter(Boolean);
    if (parts.length === missing.length) {
      missing.forEach((line, index) => translationCache.set(`${direction}:${line}`, parts[index]));
    } else {
      for (const line of missing) {
        const one = await translateText(line, { quiet });
        translationCache.set(`${direction}:${line}`, one.trim());
      }
    }
  }
  return lines.map((line) => translationCache.get(`${direction}:${line.trim()}`) || line);
}

function makePairs(original, translated) {
  const sourceLines = original.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const targetLines = translated.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (sourceLines.length === targetLines.length) return sourceLines.map((source, i) => ({ source, target: targetLines[i], bbox: null }));
  return [{ source: original, target: translated, bbox: null }];
}

function clearOverlay() {
  liveItems = [];
  selectedIndex = -1;
  els.overlayLayer.replaceChildren();
}

function fitPoint(x, y, sourceWidth, sourceHeight, fit = 'cover') {
  const frameWidth = els.frame.clientWidth;
  const frameHeight = els.frame.clientHeight;
  const scale = fit === 'contain' ? Math.min(frameWidth / sourceWidth, frameHeight / sourceHeight) : Math.max(frameWidth / sourceWidth, frameHeight / sourceHeight);
  const offsetX = (frameWidth - sourceWidth * scale) / 2;
  const offsetY = (frameHeight - sourceHeight * scale) / 2;
  return {
    left: ((offsetX + x * sourceWidth * scale) / frameWidth) * 100,
    top: ((offsetY + y * sourceHeight * scale) / frameHeight) * 100,
    width: ((sourceWidth * scale) / frameWidth) * 100,
    height: ((sourceHeight * scale) / frameHeight) * 100
  };
}

function renderOverlay(items, sourceWidth, sourceHeight) {
  liveItems = items;
  els.overlayLayer.replaceChildren(...items.map((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `overlay-label${index === selectedIndex ? ' selected' : ''}`;
    button.textContent = item.target;
    button.setAttribute('aria-label', `${item.source} 번역: ${item.target}`);
    if (item.bbox) {
      const point = fitPoint(item.bbox.x0, item.bbox.y0, sourceWidth, sourceHeight, previewMode ? 'contain' : 'cover');
      const boxWidth = Math.max(8, (item.bbox.x1 - item.bbox.x0) * point.width);
      const boxHeight = Math.max(3, (item.bbox.y1 - item.bbox.y0) * point.height);
      button.style.left = `${Math.max(1, Math.min(92, point.left))}%`;
      button.style.top = `${Math.max(8, Math.min(88, point.top))}%`;
      button.style.minWidth = `${Math.min(86, boxWidth)}%`;
      button.style.fontSize = `${Math.max(13, Math.min(28, els.frame.clientHeight * boxHeight / 100 * .72))}px`;
    } else {
      button.style.left = '4%';
      button.style.top = `${12 + index * 7}%`;
    }
    button.addEventListener('click', () => selectPair(index, true));
    return button;
  }));
}

function selectPair(index, openSheet = false) {
  selectedIndex = index;
  [...els.overlayLayer.children].forEach((label, i) => label.classList.toggle('selected', i === index));
  [...els.pairsResult.children].forEach((pair, i) => pair.classList.toggle('selected', i === index));
  if (openSheet) {
    els.resultCard.hidden = false;
    els.pairsResult.children[index]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function renderResult() {
  els.originalEditor.value = currentOriginal;
  els.engineLabel.textContent = currentEngine;
  els.pairsResult.replaceChildren(...currentPairs.map((pair, index) => {
    const div = document.createElement('div');
    div.className = `pair${index === selectedIndex ? ' selected' : ''}`;
    const source = document.createElement('button');
    source.type = 'button';
    source.className = 'pair-source';
    source.textContent = pair.source;
    const target = document.createElement('button');
    target.type = 'button';
    target.className = 'pair-target';
    target.textContent = pair.target;
    source.addEventListener('click', () => selectPair(index, true));
    target.addEventListener('click', () => selectPair(index, true));
    div.append(source, target);
    return div;
  }));
}

function setCurrentFromItems(items) {
  currentPairs = items;
  currentOriginal = items.map((item) => item.source).join('\n');
  currentTranslation = items.map((item) => item.target).join('\n');
  renderResult();
}

async function completeTranslation(original, imageBlob = undefined) {
  currentOriginal = original.trim();
  currentTranslation = '';
  if (imageBlob !== undefined) currentImageBlob = imageBlob;
  clearOverlay();
  const sourceLines = currentOriginal.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const targets = await translateLines(sourceLines.length ? sourceLines : [currentOriginal]);
  setCurrentFromItems((sourceLines.length ? sourceLines : [currentOriginal]).map((source, i) => ({ source, target: targets[i], bbox: null })));
  await saveHistory();
  els.resultCard.hidden = false;
  setProgress('번역 완료. 문장을 누르면 원문과 번역문이 함께 표시돼요.', 1);
}

async function processImage(blob) {
  if (!blob) return;
  scanGeneration++;
  clearTimeout(liveTimer);
  previewMode = true;
  currentImageBlob = blob;
  els.preview.src = URL.createObjectURL(blob);
  els.preview.hidden = false;
  els.video.hidden = true;
  els.placeholder.hidden = true;
  els.captureButton.disabled = false;
  try {
    setProgress('사진 속 글자를 읽는 중…', .15);
    const result = await runOcrDetailed(blob);
    if (!result.lines.length) throw new Error('글자를 찾지 못했어요. 더 가까이, 밝게, 정면으로 다시 찍어보세요.');
    const targets = await translateLines(result.lines.map((line) => line.source));
    const items = result.lines.map((line, i) => ({ ...line, target: targets[i] }));
    selectedIndex = -1;
    setCurrentFromItems(items);
    renderOverlay(items, result.width, result.height);
    await saveHistory();
    setProgress('번역 완료. 화면 위 번역이나 텍스트 버튼을 눌러보세요.', 1);
  } catch (error) {
    console.error(error);
    setProgress(error.message || '처리 중 문제가 생겼어요. 다시 시도해주세요.');
  }
}

function visibleVideoCanvas(maxSide = 1600, preprocess = true) {
  const videoWidth = els.video.videoWidth;
  const videoHeight = els.video.videoHeight;
  const frameAspect = els.frame.clientWidth / els.frame.clientHeight;
  const videoAspect = videoWidth / videoHeight;
  let cropWidth = videoWidth;
  let cropHeight = videoHeight;
  if (videoAspect > frameAspect) cropWidth = videoHeight * frameAspect;
  else cropHeight = videoWidth / frameAspect;
  const cropX = (videoWidth - cropWidth) / 2;
  const cropY = (videoHeight - cropHeight) / 2;
  const scale = preprocess ? Math.min(2.5, Math.max(1, 1080 / cropWidth), 2400 / cropHeight) : Math.min(1, maxSide / Math.max(cropWidth, cropHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cropWidth * scale));
  canvas.height = Math.max(1, Math.round(cropHeight * scale));
  const ctx = canvas.getContext('2d');
  if (preprocess) ctx.filter = 'grayscale(1) contrast(1.12)';
  ctx.drawImage(els.video, cropX, cropY, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
  return canvas;
}


async function tileOcr(canvas, baseLines) {
  const cols = 2, rows = 3, overlap = 0.28;
  const tileW = canvas.width / cols, tileH = canvas.height / rows;
  const found = [...baseLines];
  let done = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = Math.max(0, c * tileW - tileW * overlap / 2);
      const y = Math.max(0, r * tileH - tileH * overlap / 2);
      const w = Math.min(canvas.width - x, tileW * (1 + overlap));
      const h = Math.min(canvas.height - y, tileH * (1 + overlap));
      const tile = document.createElement('canvas');
      const scale = 1200 / w;
      tile.width = 1200;
      tile.height = Math.round(h * scale);
      const tctx = tile.getContext('2d');
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(canvas, x, y, w, h, 0, 0, tile.width, tile.height);
      done++;
      setLiveStatus(`작은 글자 확대해서 읽는 중… ${done}/${cols * rows}`);
      const part = await runOcrDetailed(tile, { quiet: true });
      for (const line of part.lines) {
        if (!line.bbox) continue;
        const mapped = {
          ...line,
          bbox: {
            x0: (x + line.bbox.x0 * w) / canvas.width,
            y0: (y + line.bbox.y0 * h) / canvas.height,
            x1: (x + line.bbox.x1 * w) / canvas.width,
            y1: (y + line.bbox.y1 * h) / canvas.height
          }
        };
        const cx = (mapped.bbox.x0 + mapped.bbox.x1) / 2;
        const cy = (mapped.bbox.y0 + mapped.bbox.y1) / 2;
        const dup = found.some((other) => {
          if (!other.bbox) return other.source === mapped.source;
          const ox = (other.bbox.x0 + other.bbox.x1) / 2;
          const oy = (other.bbox.y0 + other.bbox.y1) / 2;
          return Math.abs(ox - cx) < 0.08 && Math.abs(oy - cy) < 0.035;
        });
        if (!dup) found.push(mapped);
      }
    }
  }
  found.sort((a, b) => ((a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0)) || ((a.bbox?.x0 ?? 0) - (b.bbox?.x0 ?? 0)));
  return found.slice(0, 60);
}

function scheduleLiveScan(delay = 450) {
  clearTimeout(liveTimer);
  if (!stream || previewMode || document.hidden) return;
  liveTimer = setTimeout(liveScan, delay);
}

async function liveScan() {
  if (!stream || previewMode || liveBusy || document.hidden) return;
  if (!els.video.videoWidth) { scheduleLiveScan(500); return; }
  liveBusy = true;
  const generation = scanGeneration;
  try {
    setLiveStatus('글자 읽는 중… (방향: ' + els.sourceLabel.textContent + ' → ' + els.targetLabel.textContent + ')');
    const canvas = visibleVideoCanvas(1600, true);
    let result = await runOcrDetailed(canvas, { quiet: true });
    if (generation !== scanGeneration || previewMode || !stream) return;
    if (!result.lines.length) {
      setLiveStatus('원본 그대로 다시 읽는 중…');
      result = await runOcrDetailed(visibleVideoCanvas(1600, false), { quiet: true });
      if (generation !== scanGeneration || previewMode || !stream) return;
    }
    if (!result.lines.length) {
      const otherLang = direction === 'en-ko' ? 'kor' : 'eng';
      setLiveStatus(direction === 'en-ko' ? '한국어 글자인지 확인 중…' : '영어 글자인지 확인 중…');
      const other = await runOcrDetailed(canvas, { quiet: true, ocrLang: otherLang });
      if (generation !== scanGeneration || previewMode || !stream) return;
      if (other.lines.length) {
        direction = direction === 'en-ko' ? 'ko-en' : 'en-ko';
        localStorage.setItem('offlineTranslatorDirection', direction);
        translationCache.clear();
        lastLiveSignature = '';
        updateDirection();
        result = other;
        setLiveStatus('방향을 ' + els.sourceLabel.textContent + ' → ' + els.targetLabel.textContent + '로 바꿨어요');
      }
    }
    if (generation !== scanGeneration || previewMode || !stream) return;
    if (result.lines.length < 3) {
      const tiled = await tileOcr(canvas, result.lines);
      if (generation !== scanGeneration || previewMode || !stream) return;
      if (tiled.length > result.lines.length) result = { ...result, lines: tiled };
    }
    const signature = result.lines.map((line) => line.source).join('|');
    if (!result.lines.length) {
      if (lastLiveSignature) clearOverlay();
      lastLiveSignature = '';
      setLiveStatus('글자를 찾지 못했어요 · 방향(' + els.sourceLabel.textContent + ')과 거리를 확인하세요');
    } else if (signature !== lastLiveSignature) {
      setLiveStatus(`글자 ${result.lines.length}줄 찾음 · 번역 중…`);
      const targets = await translateLines(result.lines.map((line) => line.source), { quiet: true });
      if (generation !== scanGeneration || previewMode || !stream) return;
      const items = result.lines.map((line, i) => ({ ...line, target: targets[i] }));
      selectedIndex = -1;
      setCurrentFromItems(items);
      renderOverlay(items, result.width, result.height);
      lastLiveSignature = signature;
      setLiveStatus(`실시간 번역 중 · ${items.length}줄`);
    } else {
      setLiveStatus(`실시간 번역 중 · ${result.lines.length}줄`);
    }
  } catch (error) {
    console.warn('Live scan failed', error);
    setLiveStatus(`문제: ${(error.message || error).toString().slice(0, 90)}`);
  } finally {
    liveBusy = false;
    scheduleLiveScan(650);
  }
}

async function captureOverlayImage() {
  let canvas;
  if (previewMode && currentImageBlob) {
    canvas = await imageToCanvas(currentImageBlob, 1920, false);
  } else if (stream && els.video.videoWidth) {
    canvas = visibleVideoCanvas(1920, false);
  } else {
    setProgress('먼저 카메라를 켜거나 사진을 선택해주세요.');
    return;
  }
  const ctx = canvas.getContext('2d');
  for (const item of liveItems) {
    if (!item.bbox) continue;
    const x = item.bbox.x0 * canvas.width;
    const y = item.bbox.y0 * canvas.height;
    const width = Math.max(120, (item.bbox.x1 - item.bbox.x0) * canvas.width);
    const fontSize = Math.max(24, Math.min(54, (item.bbox.y1 - item.bbox.y0) * canvas.height * .72));
    ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
    const lines = wrapText(ctx, item.target, Math.min(canvas.width - x - 16, width * 1.35));
    const boxWidth = Math.min(canvas.width - x - 8, Math.max(width, ...lines.map((line) => ctx.measureText(line).width + 24)));
    const boxHeight = lines.length * fontSize * 1.3 + 16;
    ctx.fillStyle = 'rgba(2,6,23,.82)';
    ctx.beginPath();
    ctx.roundRect(x, y, boxWidth, boxHeight, 12);
    ctx.fill();
    ctx.fillStyle = '#fff';
    lines.forEach((line, i) => ctx.fillText(line, x + 12, y + 10 + fontSize * (i + .82)));
  }
  const blob = await canvasToBlob(canvas, 'image/png');
  currentImageBlob = blob;
  downloadBlob(blob, `camera-translation-${direction}-${fileStamp()}.png`);
  if (currentOriginal && currentTranslation) await saveHistory().catch(() => {});
  setProgress('번역 오버레이가 포함된 이미지를 다운로드했어요.', 1);
}

els.captureButton.addEventListener('click', captureOverlayImage);
els.textButton.addEventListener('click', () => {
  if (!currentPairs.length) {
    setProgress('아직 읽은 글자가 없어요. 글자를 화면에 비춰주세요.');
    return;
  }
  els.resultCard.hidden = false;
  if (selectedIndex >= 0) selectPair(selectedIndex, true);
});
$('closeResultButton').addEventListener('click', () => { els.resultCard.hidden = true; });
els.toolsButton.addEventListener('click', () => {
  els.toolsCard.hidden = false;
  els.toolsCard.scrollIntoView({ behavior: 'smooth' });
});
$('closeToolsButton').addEventListener('click', () => { els.toolsCard.hidden = true; });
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
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(liveTimer);
  else scheduleLiveScan(200);
});
window.addEventListener('resize', () => {
  if (liveItems.length && els.video.videoWidth && !previewMode) {
    const canvas = visibleVideoCanvas(1600, false);
    renderOverlay(liveItems, canvas.width, canvas.height);
  }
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
      currentPairs = makePairs(currentOriginal, currentTranslation);
      clearOverlay();
      renderResult();
      els.resultCard.hidden = false;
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
  navigator.serviceWorker.register('./sw.js').then((reg) => reg.update()).catch((error) => console.warn('Service worker failed', error));
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!swReloaded) { swReloaded = true; location.reload(); } });
}
startCamera();
