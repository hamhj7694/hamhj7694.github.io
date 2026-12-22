import { LocalEngine, bounded, errorText } from './engines.js';
import { canvasToBlob, imageToCanvas, visibleVideoCanvas, videoCrop, scanLive, scanPhoto } from './vision.js';

const VERSION = 'v7-ready-capture';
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

let direction = 'en-ko';
try { if (localStorage.getItem('direction') === 'ko-en') direction = 'ko-en'; } catch {}
let mode = 'live';
let stream = null, previewMode = false, previewURL;
let currentOriginal = '', currentTranslation = '', currentPairs = [], currentEngine = '';
let currentImageBlob = null, liveItems = [], selectedIndex = -1, imageSize;
let activeJob, liveTimer, busyJob, retry, preparing = false;
let misses = 0, manualDirection = false, lastAutoCheck = 0, autoChecking = false;
const logs = [];
const stats = { video: '—', crop: '—', input: '—', raw: '', recognized: '', sw: '확인 중' };
let engine = new LocalEngine(direction, log);

function log(message) {
  logs.unshift(new Date().toLocaleTimeString('ko-KR') + '  ' + message);
  if (logs.length > 12) logs.pop();
  showDiagnostics();
}
function showDiagnostics() {
  if (!$('diagnosisCard').open) return;
  $('diagnosisText').textContent = [
    VERSION + ' · ' + (navigator.onLine ? '온라인' : '오프라인') + ' · ' + direction,
    '상태  ' + els.liveStatus.textContent,
    '화면  ' + els.frame.clientWidth + '×' + els.frame.clientHeight,
    '카메라  ' + stats.video + '  /  표시 영역  ' + stats.crop,
    'OCR 입력  ' + stats.input,
    '번역  ' + (engine.translator?.name || '준비 전'),
    '앱 캐시  ' + stats.sw,
    '', '최근 OCR 원문 (필터 전)', stats.raw || '인식한 글자 없음',
    '', '번역 대상', stats.recognized || '없음', '', '최근 단계 및 오류', ...logs
  ].join('\n');
}
$('diagnosisButton').onclick = () => { $('diagnosisCard').showModal(); showDiagnostics(); };
$('closeDiagnosisButton').onclick = () => $('diagnosisCard').close();

function setLiveStatus(text, state = 'normal') {
  if (els.liveStatus.textContent !== text) els.liveStatus.textContent = text;
  els.liveStatus.dataset.state = state;
  showDiagnostics();
}
function setProgress(text, ratio = null) {
  els.progressText.textContent = text;
  els.progressBar.style.width = ratio == null ? '0%' : Math.round(ratio * 100) + '%';
  if (text) setLiveStatus(text, ratio !== null && ratio < 1 ? 'busy' : 'normal');
  if (!els.placeholder.hidden && preparing) {
    $('waitDetail').textContent = text;
    if (ratio == null) $('waitProgress').removeAttribute('value');
    else $('waitProgress').value = ratio;
  }
}

function beginJob(kind = 'idle') {
  clearTimeout(liveTimer);
  activeJob?.controller.abort();
  const controller = new AbortController();
  const { signal } = controller;
  activeJob = {
    controller, signal, kind,
    report(text, ratio) { if (!signal.aborted) setProgress(text, ratio); },
    record(data, lines, canvas, ms) {
      if (signal.aborted) return;
      stats.input = `${canvas.width}×${canvas.height} · ${ms} ms · ${lines.length}줄 통과`;
      const raw = data.text?.trim();
      if (raw || !stats.raw) stats.raw = (raw || '').slice(0, 450);
      showDiagnostics();
    }
  };
  return activeJob;
}

function updateDirection(next = direction) {
  if (direction !== next) {
    engine.dispose();
    engine = new LocalEngine(next, log);
    direction = next;
  }
  const enKo = direction === 'en-ko';
  els.sourceLabel.textContent = enKo ? '영어' : '한국어';
  els.targetLabel.textContent = enKo ? '한국어' : '영어';
  try { localStorage.setItem('direction', direction); } catch {}
}
updateDirection();

function controls() {
  $('liveMode').setAttribute('aria-pressed', mode === 'live');
  $('photoMode').setAttribute('aria-pressed', mode === 'photo');
  els.cameraButton.textContent = previewMode ? '다시 촬영' : stream ? '카메라 끄기' : '카메라 켜기';
  els.cameraButton.disabled = preparing && !previewMode;
  els.captureButton.disabled = preparing || (!previewMode && !stream);
  els.prepareButton.disabled = preparing;
  const shoot = mode === 'photo' && !previewMode;
  const rescan = previewMode && !liveItems.length && !preparing;
  els.captureButton.dataset.action = shoot ? 'shoot' : rescan ? 'rescan' : 'save';
  $('shutterLabel').textContent = shoot ? '촬영' : rescan ? '다시 인식' : 'PNG 저장';
  els.captureButton.setAttribute('aria-label', shoot ? '촬영 후 번역하기' : rescan ? '사진 다시 인식' : '번역 이미지 PNG 다운로드');
}

function waiting(title = '카메라 대기 중') {
  preparing = true;
  retry = null;
  els.placeholder.hidden = false;
  $('waitTitle').textContent = title;
  $('waitNote').textContent = '첫 실행 시 언어별 모델을 받아요. 사진과 글자는 기기 안에서만 처리해요.';
  $('waitProgress').hidden = $('cancelButton').hidden = false;
  els.placeholderCameraButton.hidden = true;
  controls();
  setProgress('기기에서 번역을 준비하고 있어요.', .02);
}
function ready() {
  preparing = false;
  els.placeholder.hidden = true;
  controls();
}
function idle(title, detail, action, failed = false) {
  preparing = false;
  retry = action;
  els.placeholder.hidden = false;
  $('waitTitle').textContent = title;
  $('waitDetail').textContent = detail;
  $('waitNote').textContent = failed ? '상단 진단에서 오류와 최근 인식 결과를 확인할 수 있어요.' : '사진과 글자는 이 기기에서만 처리해요.';
  $('waitProgress').hidden = $('cancelButton').hidden = true;
  els.placeholderCameraButton.hidden = false;
  els.placeholderCameraButton.textContent = failed ? '다시 시도' : '카메라 켜기';
  controls();
  setLiveStatus(title, failed ? 'error' : 'normal');
}
function fail(ctx, stage, error, action) {
  if (ctx.signal.aborted) return;
  const detail = errorText(error);
  log(stage + ' · ' + detail);
  beginJob();
  releaseCamera();
  idle(stage, detail, action, true);
  els.progressText.textContent = stage + ' · ' + detail;
}

function releaseCamera() {
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  els.video.srcObject = null;
}
function clearPhoto() {
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = null;
  currentImageBlob = null;
  previewMode = false;
  els.preview.hidden = true;
  els.preview.removeAttribute('src');
  els.video.hidden = false;
}
function clearResults() {
  clearOverlay();
  currentEngine = '';
  setCurrentFromItems([]);
  els.resultCard.hidden = true;
  stats.raw = stats.recognized = '';
}
function stopCamera() {
  beginJob();
  releaseCamera();
  clearPhoto();
  clearResults();
  idle('카메라가 꺼져 있어요', '카메라를 켜거나 사진을 선택해 주세요.', startCamera);
}

async function prepare(ctx) {
  // Let an interrupted recognition release its old worker before reusing it.
  await Promise.resolve();
  ctx.signal.throwIfAborted();
  await engine.prepareOcr(ctx);
  ctx.signal.throwIfAborted();
  await engine.prepareTranslation(ctx);
  ctx.signal.throwIfAborted();
}

async function openVideo(ctx) {
  const { signal } = ctx;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서 카메라를 열 수 없어요. 기본 카메라 또는 사진을 선택해 주세요.');
  if (!stream) {
    const pending = navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
      audio: false
    });
    try {
      stream = await bounded(pending, 45000, '카메라 권한 확인', signal);
    } catch (e) {
      pending.then(late => late.getTracks().forEach(t => t.stop()), () => {});
      throw e;
    }
    const [track] = stream.getVideoTracks();
    if (track.getCapabilities?.()?.focusMode?.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })
        .catch(e => log('자동 초점 · ' + errorText(e)));
    }
    track.onended = () => {
      if (stream?.getVideoTracks().includes(track)) fail(activeJob, '카메라 연결 끊김', new Error('다시 연결해 주세요.'), startCamera);
    };
    els.video.srcObject = stream;
  }
  await bounded(els.video.play(), 12000, '카메라 재생', signal);
  if (els.video.readyState < 2) {
    await bounded(new Promise(resolve => els.video.addEventListener('loadeddata', resolve, { once: true, signal })), 10000, '첫 영상 수신', signal);
  }
  signal.throwIfAborted();
  recordVideoSize();
}
function recordVideoSize() {
  const crop = videoCrop(els.video, els.frame);
  stats.video = els.video.videoWidth + '×' + els.video.videoHeight;
  stats.crop = Math.round(crop.width) + '×' + Math.round(crop.height);
}
async function startCamera() {
  const ctx = beginJob('camera');
  clearPhoto();
  clearResults();
  waiting();
  let stage = '번역 준비 실패';
  try {
    await prepare(ctx);
    ctx.signal.throwIfAborted();
    stage = '카메라 열기 실패';
    ctx.report('카메라 연결 중 · 권한을 허용해 주세요', .98);
    await openVideo(ctx);
    ctx.signal.throwIfAborted();
    ready();
    misses = 0;
    log('카메라 연결 · ' + stats.video);
    if (mode === 'live') {
      setProgress('실시간 번역 준비 완료 · 글자를 비춰 주세요', 1);
      scheduleLiveScan(200);
    } else setProgress('촬영 준비 완료 · 촬영을 누르면 번역해요', 1);
  } catch (e) {
    if (e.name === 'NotAllowedError') e = new Error('카메라 권한이 거부됐어요 (NotAllowedError). 권한을 허용하거나 사진을 선택해 주세요.');
    fail(ctx, stage, e, startCamera);
  }
}
function switchMode(next) {
  mode = next;
  controls();
  if (preparing && activeJob.kind === 'camera') return;
  startCamera();
}
$('liveMode').onclick = () => switchMode('live');
$('photoMode').onclick = () => switchMode('photo');
$('cancelButton').onclick = stopCamera;
els.cameraButton.onclick = () => stream ? stopCamera() : startCamera();
els.placeholderCameraButton.onclick = () => retry?.();
els.directionButton.onclick = () => {
  manualDirection = true;
  beginJob();
  updateDirection(direction === 'en-ko' ? 'ko-en' : 'en-ko');
  if (previewMode && currentImageBlob) processImage(currentImageBlob);
  else startCamera();
};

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
  imageSize = { width: sourceWidth, height: sourceHeight };
  els.overlayLayer.replaceChildren(...items.map((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `overlay-label${index === selectedIndex ? ' selected' : ''}`;
    button.textContent = item.target;
    button.setAttribute('aria-label', `${item.source} 번역: ${item.target}`);
    if (item.bbox) {
      const point = fitPoint(item.bbox.x0, item.bbox.y0, sourceWidth, sourceHeight, previewMode ? 'contain' : 'cover');
      const boxWidth = Math.max(7, (item.bbox.x1 - item.bbox.x0) * point.width);
      const boxHeight = (item.bbox.y1 - item.bbox.y0) * point.height;
      const left = Math.max(1, Math.min(80, point.left));
      button.style.left = left + '%';
      button.style.top = Math.max(1, Math.min(95, point.top)) + '%';
      button.style.minWidth = Math.min(99 - left, boxWidth + 1.2) + '%';
      button.style.maxWidth = (99 - left) + '%';
      button.style.fontSize = Math.max(13, Math.min(26, els.frame.clientHeight * boxHeight / 100 * .86)) + 'px';
    } else {
      button.style.left = '4%';
      button.style.top = `${12 + index * 7}%`;
    }
    button.addEventListener('click', () => selectPair(index, true));
    return button;
  }));
  // Short lines on a phone can be closer together than the minimum readable
  // label height. Keep the OCR order and separate intersecting labels.
  const boxes = [...els.overlayLayer.children].map(button => ({
    button, x: button.offsetLeft, y: button.offsetTop,
    width: button.offsetWidth, height: button.offsetHeight
  })).sort((a, b) => a.y - b.y);
  separateLabels(boxes, els.frame.clientHeight);
  for (const box of boxes) box.button.style.top = box.y + 'px';
}

function separateLabels(boxes, bottom) {
  boxes.forEach((box, i) => {
    for (let j = 0; j < i; j++) {
      const prev = boxes[j];
      if (box.x < prev.x + prev.width && prev.x < box.x + box.width) {
        box.y = Math.max(box.y, prev.y + prev.height + 2);
      }
    }
    box.y = Math.max(0, Math.min(box.y, bottom - box.height));
  });
}

function selectPair(index, openSheet = false) {
  selectedIndex = index;
  [...els.overlayLayer.children].forEach((label, i) => label.classList.toggle('selected', i === index));
  [...els.pairsResult.children].forEach((pair, i) => pair.classList.toggle('selected', i === index));
  if (openSheet) {
    els.resultCard.hidden = false;
    clearTimeout(liveTimer);
    const pair = els.pairsResult.children[index];
    if (pair) {
      const top = pair.offsetTop - els.resultCard.scrollTop;
      if (top < 90 || top + pair.offsetHeight > els.resultCard.clientHeight) {
        els.resultCard.scrollTop = Math.max(0, pair.offsetTop - 100);
      }
    }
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

async function translatedItems(lines, ctx) {
  stats.recognized = lines.map(line => line.source).join('\n').slice(0, 450);
  const targets = await engine.translate(lines.map(line => line.source), ctx);
  ctx.signal.throwIfAborted();
  currentEngine = engine.translator.name;
  return lines.map((line, i) => ({ ...line, target: targets[i] }));
}

function display(items, canvas) {
  selectedIndex = -1;
  setCurrentFromItems(items);
  renderOverlay(items, canvas.width, canvas.height);
}

function scanning(ctx) {
  return ctx && !ctx.signal.aborted && stream && !previewMode && mode === 'live' &&
    !preparing && !document.hidden && els.resultCard.hidden && els.toolsCard.hidden && els.historyCard.hidden;
}
function scheduleLiveScan(delay = 650) {
  clearTimeout(liveTimer);
  if (scanning(activeJob)) liveTimer = setTimeout(() => liveScan(activeJob), delay);
}

async function checkOtherLanguage(frame, ctx) {
  // Never switch on a stray character or download a second *translation*
  // model on an empty frame. An explicit direction choice takes priority.
  if (manualDirection || autoChecking || misses < 3 || Date.now() - lastAutoCheck < 30000) return;
  autoChecking = true;
  lastAutoCheck = Date.now();
  const other = new LocalEngine(direction === 'en-ko' ? 'ko-en' : 'en-ko', log);
  try {
    log('반대 방향 글자 확인 중');
    await other.prepareOcr({ ...ctx, report() {} });
    const data = await other.recognize(frame, other.lang === 'kor' ? 6 : 11, ctx.signal);
    const chars = data.text.match(other.lang === 'kor' ? /[가-힣]/g : /[a-z]/gi);
    if (chars?.length >= 3 && data.confidence >= 65 && misses >= 3 && scanning(ctx)) {
      engine.dispose();
      engine = other;
      direction = other.direction;
      updateDirection();
      log('방향 자동 변경 · ' + direction);
      startCamera();
    }
  } catch (e) {
    if (!ctx.signal.aborted) log('반대 방향 확인 실패 · ' + errorText(e));
  } finally {
    autoChecking = false;
    if (other !== engine) other.dispose();
  }
}

async function liveScan(ctx) {
  if (!scanning(ctx) || busyJob === ctx) return;
  busyJob = ctx;
  let stage = '글자 인식 실패';
  try {
    if (els.video.paused) await bounded(els.video.play(), 10000, '영상 재개', ctx.signal);
    recordVideoSize();
    if (!liveItems.length && !misses) setLiveStatus('실시간 · 글자 읽는 중…', 'busy');
    const frame = visibleVideoCanvas(els.video, els.frame, 2240);
    stats.raw = '';
    const tiny = liveItems.some(({ bbox }) => bbox && (bbox.y1 - bbox.y0) * frame.height < 14);
    const lines = await scanLive(engine, frame, misses, ctx, tiny);
    if (!scanning(ctx)) return;
    if (!lines.length) {
      misses++;
      if (misses >= 2 && liveItems.length) clearResults();
      if (!liveItems.length) {
        setLiveStatus('글자를 찾는 중 · 가까이 비추거나 촬영해 주세요', 'busy');
        // An optional language-pack download must not block the next frame.
        void checkOtherLanguage(frame, ctx);
      }
      return;
    }
    misses = 0;
    stage = '실시간 번역 실패';
    if (lines.some(line => !engine.cache.has(line.source))) setLiveStatus(`글자 ${lines.length}줄 인식 · 번역 중…`, 'busy');
    const items = await translatedItems(lines, ctx);
    if (!scanning(ctx)) return;
    // Recalculate the positions even when the words are cached and only
    // the camera has moved.
    display(items, frame);
    setLiveStatus(`실시간 번역 · ${items.length}줄`);
  } catch (e) { fail(ctx, stage, e, startCamera); }
  finally {
    if (busyJob === ctx) busyJob = null;
    if (scanning(ctx)) scheduleLiveScan();
  }
}

async function processImage(blob) {
  if (!blob) return;
  const ctx = beginJob();
  releaseCamera();
  clearPhoto();
  clearResults();
  mode = 'photo';
  previewMode = true;
  currentImageBlob = blob;
  previewURL = URL.createObjectURL(blob);
  els.preview.src = previewURL;
  els.preview.hidden = false;
  els.video.hidden = true;
  waiting('사진 번역 대기 중');
  let stage = '사진 번역 준비 실패';
  try {
    await prepare(ctx);
    ctx.signal.throwIfAborted();
    // Keep the frozen image visible while OCR runs. Saving is enabled only
    // after this image's OCR/translation has finished.
    els.placeholder.hidden = true;
    stage = '사진 인식 실패';
    const canvas = await bounded(imageToCanvas(blob), 15000, '사진 열기', ctx.signal);
    const lines = await scanPhoto(engine, canvas, ctx);
    ctx.signal.throwIfAborted();
    if (!lines.length) {
      ready();
      setLiveStatus('글자가 안 보여요 · 방향을 바꾸거나 더 가까이 촬영해 주세요', 'error');
      log('사진 인식 · 통과한 글자 없음');
      return;
    }
    stage = '사진 번역 실패';
    ctx.report(`사진 ${lines.length}줄 인식 · 번역 중…`);
    const items = await translatedItems(lines, ctx);
    ctx.signal.throwIfAborted();
    display(items, canvas);
    ready();
    setProgress(`사진 번역 완료 · ${items.length}줄`, 1);
    saveHistory().catch(e => log('기록 저장 실패 · ' + errorText(e)));
  } catch (e) { fail(ctx, stage, e, () => processImage(blob)); }
}

async function takePhoto() {
  const ctx = beginJob();
  try {
    const canvas = visibleVideoCanvas(els.video, els.frame);
    els.captureButton.disabled = true;
    els.video.pause();
    setLiveStatus('촬영한 사진을 여는 중…', 'busy');
    const blob = await bounded(canvasToBlob(canvas), 10000, '사진 처리', ctx.signal);
    ctx.signal.throwIfAborted();
    await processImage(blob);
  } catch (e) { fail(ctx, '촬영 실패', e, startCamera); }
}

async function completeTranslation(original, edit = false) {
  const sources = original.split(/\n+/).map(line => line.trim()).filter(Boolean);
  if (!sources.length) { setProgress('번역할 텍스트를 입력해 주세요.'); return; }
  const ctx = beginJob();
  if (!edit) {
    const hangul = (original.match(/[가-힣]/g) || []).length;
    const latin = (original.match(/[A-Za-z]/g) || []).length;
    if (hangul !== latin) updateDirection(hangul > latin ? 'ko-en' : 'en-ko');
    clearPhoto();
    clearResults();
    releaseCamera();
    els.toolsCard.hidden = true;
    window.scrollTo(0, 0);
  }
  const oldPairs = currentPairs;
  els.resultCard.hidden = true;
  waiting('텍스트 번역 중');
  try {
    await engine.prepareTranslation(ctx);
    ctx.signal.throwIfAborted();
    const lines = sources.map((source, i) => ({ source, bbox: oldPairs.length === sources.length ? oldPairs[i].bbox : null }));
    const items = await translatedItems(lines, ctx);
    ctx.signal.throwIfAborted();
    ready();
    clearOverlay();
    setCurrentFromItems(items);
    if (items.some(item => item.bbox) && imageSize) renderOverlay(items, imageSize.width, imageSize.height);
    if (!previewMode && !stream) idle('텍스트 번역 완료', '번역문 보기에서 내용을 확인하세요.', startCamera);
    els.resultCard.hidden = false;
    setProgress('번역 완료', 1);
    saveHistory().catch(e => log('기록 저장 실패 · ' + errorText(e)));
  } catch (e) { fail(ctx, '텍스트 번역 실패', e, () => completeTranslation(original, edit)); }
}

async function captureOverlayImage() {
  const ctxJob = activeJob;
  const items = liveItems;
  let canvas;
  if (previewMode && currentImageBlob) {
    canvas = await imageToCanvas(currentImageBlob, 1920);
  } else if (stream && els.video.videoWidth) {
    canvas = visibleVideoCanvas(els.video, els.frame, 1920);
  } else {
    setProgress('먼저 카메라를 켜거나 사진을 선택해주세요.');
    return;
  }
  const ctx = canvas.getContext('2d');
  const boxes = [];
  // Mask the source glyphs first, including any that would show through a
  // rounded corner or behind a label moved down to avoid another line.
  for (const item of items) {
    if (!item.bbox) continue;
    const { x0, y0, x1, y1 } = item.bbox;
    const left = x0 * canvas.width, top = y0 * canvas.height;
    const w = (x1 - x0) * canvas.width, h = (y1 - y0) * canvas.height;
    const fontSize = Math.max(22, Math.min(54, h * .92));
    const pad = Math.ceil(fontSize * .34);
    const font = `700 ${fontSize}px system-ui, sans-serif`;
    ctx.font = font;
    const limit = Math.max(1, Math.min(canvas.width - pad * 2, Math.max(180, w * 1.65)));
    const lines = wrapText(ctx, item.target, limit);
    const width = Math.min(canvas.width, Math.max(w, ...lines.map(line => ctx.measureText(line).width)) + pad * 2);
    const height = Math.max(h, lines.length * fontSize * 1.23) + pad * 2;
    const x = Math.max(0, Math.min(left - pad, canvas.width - width));
    boxes.push({ x, y: top - pad, width, height, font, fontSize, pad, lines });
    ctx.fillStyle = '#12212c';
    ctx.fillRect(left - 2, top - 2, w + 4, h + 4);
  }
  boxes.sort((a, b) => a.y - b.y);
  separateLabels(boxes, canvas.height);
  ctx.textBaseline = 'middle';
  for (const { x, y, width, height, font, fontSize, pad, lines } of boxes) {
    ctx.fillStyle = '#12212c';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, width, height, pad);
    else ctx.rect(x, y, width, height);
    ctx.fill();
    ctx.font = font;
    ctx.fillStyle = '#fff';
    lines.forEach((line, i) => ctx.fillText(line, x + pad, y + pad + (i + .5) * fontSize * 1.23));
  }
  const blob = await canvasToBlob(canvas, 'image/png');
  if (ctxJob.signal.aborted) return;
  downloadBlob(blob, `camera-translation-${direction}-${fileStamp()}.png`);
  if (!previewMode && currentOriginal && liveItems === items) saveHistory().catch(e => log('기록 저장 실패 · ' + errorText(e)));
  setProgress(items.length ? '번역 이미지 PNG 저장 완료' : '원본 사진 PNG 저장 완료', 1);
}

els.captureButton.onclick = () => {
  if (preparing) return;
  if (els.captureButton.dataset.action === 'shoot') return takePhoto();
  if (els.captureButton.dataset.action === 'rescan') return processImage(currentImageBlob);
  captureOverlayImage().catch(e => { log(errorText(e)); setLiveStatus('PNG 저장 실패 · ' + errorText(e), 'error'); });
};
els.textButton.onclick = () => {
  if (!currentPairs.length) {
    if (!preparing && els.placeholder.hidden) setLiveStatus('아직 읽은 글자가 없어요.');
    return;
  }
  clearTimeout(liveTimer);
  els.resultCard.hidden = false;
  if (selectedIndex >= 0) selectPair(selectedIndex, true);
};
$('closeResultButton').onclick = () => { els.resultCard.hidden = true; scheduleLiveScan(200); };
els.toolsButton.onclick = () => {
  els.toolsCard.hidden = false;
  els.historyCard.hidden = true;
};
$('closeToolsButton').onclick = () => {
  els.toolsCard.hidden = true;
  window.scrollTo(0, 0);
  scheduleLiveScan();
};
for (const input of [els.photoInput, els.cameraInput]) {
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) processImage(file);
  };
}
els.textTranslateButton.onclick = () => completeTranslation(els.textInput.value);
$('retranslateButton').onclick = () => completeTranslation(els.originalEditor.value, true);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(liveTimer);
  else scheduleLiveScan(200);
});
window.addEventListener('resize', () => {
  if (liveItems.length && imageSize) renderOverlay(liveItems, imageSize.width, imageSize.height);
  scheduleLiveScan(150);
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
      stopCamera();
      updateDirection(item.direction);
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
$('historyButton').addEventListener('click', async () => {
  els.historyCard.hidden = false;
  els.toolsCard.hidden = true;
  try { await renderHistory(); }
  catch (e) { els.historyList.textContent = '기록 열기 실패 · ' + errorText(e); }
});
$('closeHistoryButton').addEventListener('click', () => { els.historyCard.hidden = true; window.scrollTo(0, 0); scheduleLiveScan(); });
$('exportHistoryButton').addEventListener('click', async () => {
  const items = await dbAction('readonly', (store) => store.getAll());
  downloadBlob(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }), `translation-history-${fileStamp()}.json`);
});

els.prepareButton.onclick = async () => {
  const original = currentImageBlob;
  const hadStream = Boolean(stream);
  const ctx = beginJob('offline');
  waiting('오프라인 준비 중');
  try {
    await prepare(ctx);
    ctx.signal.throwIfAborted();
    navigator.storage?.persist?.().catch(e => log(errorText(e)));
    if (!navigator.serviceWorker) throw new Error('이 브라우저는 앱 캐시를 지원하지 않아요.');
    await bounded(navigator.serviceWorker.ready, 30000, '앱 캐시 설치', ctx.signal);
    if (!engine.translator.persisted) throw new Error('저장 공간을 확인해 주세요. 번역 모델을 저장하지 못했어요.');
    ctx.signal.throwIfAborted();
    ready();
    if (!hadStream && !original) idle('오프라인 준비 완료', '현재 번역 방향의 모델을 준비했어요.', startCamera);
    setProgress('오프라인 준비 완료 · ' + els.sourceLabel.textContent + ' → ' + els.targetLabel.textContent, 1);
    scheduleLiveScan(2000);
  } catch (e) { fail(ctx, '오프라인 준비 실패', e, () => els.prepareButton.click()); }
};
window.addEventListener('paste', event => {
  const image = [...event.clipboardData.files].find(file => file.type.startsWith('image/'));
  if (image) processImage(image);
});
window.addEventListener('unhandledrejection', event => {
  const text = errorText(event.reason);
  log(text);
  setLiveStatus('작업 오류 · 진단을 확인해 주세요', 'error');
});
if ('serviceWorker' in navigator) {
  // First install also fires controllerchange. Don't interrupt a first-use
  // model download or the browser's camera permission prompt with a reload.
  let controlled = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled && !reloading) { reloading = true; location.reload(); }
    controlled = true;
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(() => navigator.serviceWorker.ready)
    .then(() => { stats.sw = '설치됨'; showDiagnostics(); })
    .catch(e => { stats.sw = '설치 실패'; log('앱 캐시 설치 실패 · ' + errorText(e)); });
} else stats.sw = '지원 안 됨';
startCamera();
