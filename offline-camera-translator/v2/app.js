import { observe, shouldRead, latestQueue } from './flow.js';
import {
  strayFragments,
  primeLive,
  readLiveDetail,
  releaseLiveReader,
  samePixels,
  cleanLive,
  newLabels,
  collapseClips
} from './live.js';
import { setupPack } from './addon.js';
import { printUnits, needsReview } from './print.js';
import { installed } from './pack.js';
import { finishScene, refinePhoto } from './precision.js';
import { LocalEngine, bounded, errorText, translatedPair } from './engines.js';
import {
  canvasToBlob,
  imageToCanvas,
  visibleVideoCanvas,
  videoCrop,
  scanLive,
  scanPhoto,
  sceneText,
  combineSigns
} from './vision.js';

import { isValue } from '../correction.js';
import { ScanDocument, photoUnits } from '../document.js';
import { installExports, wrapText } from '../exports.js';

import { areaPicker, captureStill, requestCamera } from './camera.js';

const VERSION = 'v2-r7.1';
const documents = new Map();
const liveDetail = document.getElementById('liveDetail');
try {
  liveDetail.checked = localStorage.getItem('oct-live-detail') !== 'off';
} catch {}
liveDetail.onchange = () => {
  try {
    localStorage.setItem('oct-live-detail', liveDetail.checked ? 'on' : 'off');
  } catch {}
  if (activeJob?.kind === 'camera') {
    releaseLiveReader(activeJob);
    activeJob.motion = null;
    activeJob.readerFailed = false;
    activeJob.compact = false;
    activeJob.quickReads = activeJob.slowReads = 0;
    hidePreview();
  }
};
let readingDoc = null,
  parallel = false,
  typeSize = 16;
try {
  typeSize = Number(localStorage.getItem('camera-reader-font')) || 16;
} catch {}
const $ = (id) => document.getElementById(id);
const els = {
  directionButton: $('directionButton'),
  sourceLabel: $('sourceLabel'),
  targetLabel: $('targetLabel'),
  frame: $('cameraFrame'),
  video: $('cameraVideo'),
  preview: $('previewImage'),
  placeholder: $('cameraPlaceholder'),
  overlayLayer: $('overlayLayer'),
  liveStatus: $('liveStatus'),
  cameraButton: $('cameraButton'),
  placeholderCameraButton: $('placeholderCameraButton'),
  captureButton: $('captureButton'),
  textButton: $('textButton'),
  photoInput: $('photoInput'),
  cameraInput: $('cameraInput'),
  toolsButton: $('toolsButton'),
  toolsCard: $('toolsCard'),
  textInput: $('textInput'),
  textTranslateButton: $('textTranslateButton'),
  prepareButton: $('prepareButton'),
  progressText: $('progressText'),
  progressBar: $('progressBar'),
  resultCard: $('resultCard'),
  pairsResult: $('pairsResult'),
  originalEditor: $('originalEditor'),
  engineLabel: $('engineLabel'),
  historyCard: $('historyCard'),
  historyList: $('historyList')
};

let direction = 'en-ko';
try {
  if (localStorage.getItem('direction') === 'ko-en') direction = 'ko-en';
} catch {}
let onlySource = false;
const rawResult = () => currentPairs.some((pair) => !pair.target);
let mode = 'live';
let stream = null,
  previewMode = false,
  previewURL;
let currentOriginal = '',
  currentTranslation = '',
  currentPairs = [],
  currentEngine = '';
let fullPhoto = null,
  currentImageBlob = null,
  liveItems = [],
  selectedIndex = -1,
  imageSize;
let activeJob,
  liveTimer,
  busyJob,
  retry,
  preparing = false;
let misses = 0,
  manualDirection = false,
  lastAutoCheck = 0,
  autoChecking = false;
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
    '사진 보정  ' + (stats.page || '—'),
    '인식 경로  ' + (stats.route || '기본') + ' · ' + (stats.elapsed || '—'),
    'OCR 입력  ' + stats.input,
    '번역  ' + (engine.translator?.name || '준비 전'),
    '앱 캐시  ' + stats.sw,
    '교정  ' +
      currentPairs.filter((p) => p.correction).length +
      '건 · 확인 필요 ' +
      currentPairs.filter((p) => p.review).length +
      '건',
    '누적  ' +
      (readingDoc ? readingDoc.pairs.length + '문장 · ' + readingDoc.scan.sections.length + '구간' : '—'),
    '',
    '최근 OCR 원문 (필터 전)',
    stats.raw || '인식한 글자 없음',
    '',
    '번역 대상',
    stats.recognized || '없음',
    '',
    '최근 단계 및 오류',
    ...logs
  ].join('\n');
}
$('diagnosisButton').onclick = () => {
  $('diagnosisCard').showModal();
  showDiagnostics();
};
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
  $('skipPrecision').hidden = true;
  $('skipPrecision').onclick = null;
  const controller = new AbortController();
  const { signal } = controller;
  activeJob = {
    controller,
    signal,
    kind,
    skip(callback) {
      if (signal.aborted) return;
      $('skipPrecision').onclick = callback;
      $('skipPrecision').hidden = !callback;
    },
    report(text, ratio) {
      if (!signal.aborted) setProgress(text, ratio);
    },
    page({ image, angle, cropped }) {
      if (!signal.aborted)
        stats.page =
          image.width +
          '×' +
          image.height +
          (cropped ? ' · 여백 제거' : '') +
          (angle ? ' · 기울기 ' + angle.toFixed(1) + '°' : '');
    },
    refining() {
      if (!signal.aborted && !currentPairs.length) setLiveStatus('작은 글씨와 흐린 부분 재확인 중…', 'busy');
    },
    record(data, lines, canvas, ms) {
      if (signal.aborted) return;
      stats.input = `${canvas.width}×${canvas.height} · ${ms} ms · ${lines.length}줄 통과`;
      const raw = data.text?.trim();
      if (activeJob.kind === 'camera' || !stats.raw) stats.raw = (raw || '').slice(0, 450);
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
    onlySource = false;
  }
  const enKo = direction === 'en-ko';
  els.sourceLabel.textContent = enKo ? '영어' : '한국어';
  els.targetLabel.textContent = enKo ? '한국어' : '영어';
  try {
    localStorage.setItem('direction', direction);
  } catch {}
}
updateDirection();

function controls() {
  $('liveMode').setAttribute('aria-pressed', mode === 'live');
  $('photoMode').setAttribute('aria-pressed', mode === 'photo');
  els.cameraButton.hidden = previewMode;
  $('savePhoto').hidden = !previewMode || preparing || !els.placeholder.hidden;
  $('savePhoto').textContent = liveItems.length && !els.overlayLayer.hidden ? '번역 PNG' : '원본 PNG';
  els.cameraButton.textContent = stream ? '카메라 끄기' : '카메라 켜기';
  els.cameraButton.disabled = preparing && !previewMode;
  els.captureButton.disabled = preparing || (!previewMode && !stream);
  els.prepareButton.disabled = preparing;
  $('zoomButton').hidden = preparing || !stream || previewMode;
  if (preparing || !stream || previewMode || mode !== 'live') $('tryDetail').hidden = true;
  const tools = $('areaTools');
  tools.hidden = !previewMode || !currentImageBlob || !els.placeholder.hidden;
  $('precisionButton').hidden = preparing;
  $('writingButton').hidden = direction !== 'en-ko' || Boolean(preparing && activeJob?.writing);
  $('readAgain').hidden = !previewMode || preparing || !activeJob?.interrupted;
  $('selectArea').textContent = preparing ? '영역 먼저 선택' : '영역 번역';
  $('resetArea').hidden = preparing || !fullPhoto || fullPhoto === currentImageBlob;
  if (preparing || previewMode || !stream || mode !== 'live') hidePreview();
  $('overlayToggle').hidden = !previewMode || !liveItems.length || preparing;
  const shoot = mode === 'photo' && !previewMode;
  els.captureButton.dataset.action = previewMode ? 'retake' : shoot ? 'shoot' : 'save';
  $('shutterLabel').textContent = previewMode ? '다시 촬영' : shoot ? '촬영' : 'PNG 저장';
  els.captureButton.setAttribute(
    'aria-label',
    previewMode ? '다시 촬영' : shoot ? '촬영 후 번역하기' : '현재 사진 PNG 다운로드'
  );
}

function waiting(title = '카메라 대기 중') {
  preparing = true;
  retry = null;
  $('sourceOnly').hidden = true;
  els.placeholder.hidden = false;
  $('waitTitle').textContent = title;
  $('waitNote').textContent = '첫 실행 시 언어별 모델을 받아요. 사진과 글자는 기기 안에서만 처리해요.';
  $('waitProgress').hidden = $('cancelButton').hidden = false;
  els.placeholderCameraButton.hidden = true;
  controls();
  setProgress('기기에서 번역을 준비하고 있어요.', 0.02);
}
function ready() {
  $('sourceOnly').hidden = true;
  preparing = false;
  els.placeholder.hidden = true;
  controls();
}
function idle(title, detail, action, failed = false) {
  preparing = false;
  retry = action;
  $('sourceOnly').hidden = true;
  els.placeholder.hidden = false;
  $('waitTitle').textContent = title;
  $('waitDetail').textContent = detail;
  $('waitNote').textContent = failed
    ? '상단 진단에서 오류와 최근 인식 결과를 확인할 수 있어요.'
    : '사진과 글자는 이 기기에서만 처리해요.';
  $('waitProgress').hidden = $('cancelButton').hidden = true;
  els.placeholderCameraButton.hidden = false;
  els.placeholderCameraButton.textContent = failed ? '다시 시도' : '카메라 켜기';
  controls();
  setLiveStatus(title, failed ? 'error' : 'normal');
}
function fail(ctx, stage, error, action) {
  if (ctx.signal.aborted) return;
  stage = ctx.stage || stage;
  const detail = errorText(error).replace(
    /다운로드 실패 · (.*)/,
    (_, errors) => '다운로드 실패 · ' + [...new Set(errors.split(' / '))].join(' / ')
  );
  log(stage + ' · ' + detail);
  beginJob();
  releaseCamera();
  idle(stage, detail, action, true);
  if (stage === '번역 모델 준비 실패' && engine.ocr) $('sourceOnly').hidden = false;
  els.progressText.textContent = stage + ' · ' + detail;
}

function releaseCamera() {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  els.video.dataset.cropZoom = '1';
  els.video.style.transform = '';
  $('zoomButton').textContent = '1×';
  els.video.srcObject = null;
}
function clearPhoto() {
  refineAfterInstall = null;
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = null;
  fullPhoto = currentImageBlob = null;
  previewMode = false;
  els.preview.hidden = true;
  els.preview.removeAttribute('src');
  els.video.hidden = false;
}
function clearResults() {
  hidePreview();
  readingDoc = null;
  els.pairsResult.replaceChildren();
  els.originalEditor.value = '';
  clearOverlay();
  currentEngine = '';
  setCurrentFromItems([]);
  els.resultCard.hidden = true;
  stats.input =
    stats.elapsed =
    stats.route =
    stats.page =
    stats.raw =
    stats.recognized =
    $('diagnosisText').textContent =
      '';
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
  ctx.stage = '글자 인식 준비 실패';
  await engine.prepareOcr({ ...ctx, install: !ctx.cacheOnly });
  ctx.signal.throwIfAborted();
  if (onlySource && ctx.kind !== 'offline') {
    ctx.stage = '';
    return;
  }
  if (ctx.kind === 'camera' || ctx.kind === 'photo') $('sourceOnly').hidden = Boolean(engine.translator);
  ctx.stage = '번역 모델 준비 실패';
  ctx.signal.throwIfAborted();
  await engine.prepareTranslation({ ...ctx, install: !ctx.cacheOnly });
  ctx.stage = '';
  ctx.signal.throwIfAborted();
  onlySource = false;
  $('sourceOnly').hidden = true;
}

async function openVideo(ctx) {
  const { signal } = ctx;
  if (!stream) {
    stream = await requestCamera(navigator.mediaDevices, ctx, log);
    if (signal.aborted) {
      releaseCamera();
      signal.throwIfAborted();
    }
    const [track] = stream.getVideoTracks();
    if (track.getCapabilities?.()?.focusMode?.includes('continuous')) {
      track
        .applyConstraints({ advanced: [{ focusMode: 'continuous' }] })
        .catch((e) => log('자동 초점 · ' + errorText(e)));
    }
    track.onended = () => {
      if (stream?.getVideoTracks().includes(track))
        fail(activeJob, '카메라 연결 끊김', new Error('다시 연결해 주세요.'), startCamera);
    };
    els.video.srcObject = stream;
  }
  await bounded(els.video.play(), 12000, '카메라 재생', signal);
  if (els.video.readyState < 2) {
    await bounded(
      new Promise((resolve) => els.video.addEventListener('loadeddata', resolve, { once: true, signal })),
      10000,
      '첫 영상 수신',
      signal
    );
  }
  signal.throwIfAborted();
  recordVideoSize();
}
$('zoomButton').onclick = () => {
  const video = els.video;
  const previous = Number(video.dataset.cropZoom) || 1;
  const zoom = previous === 1 ? 1.5 : previous === 1.5 ? 2 : 1;
  video.dataset.cropZoom = zoom;
  video.style.transform = 'scale(' + zoom + ')';
  $('zoomButton').textContent = zoom + '×';
  recordVideoSize();
  if (mode === 'live') {
    activeJob.motion = null;
    hidePreview();
    scheduleLiveScan(100);
  }
};
function recordVideoSize() {
  const crop = videoCrop(els.video, els.frame);
  stats.video = els.video.videoWidth + '×' + els.video.videoHeight;
  stats.crop = Math.round(crop.width) + '×' + Math.round(crop.height);
}
async function startCamera(cacheOnly = false) {
  const ctx = beginJob('camera');
  if (mode === 'live' && liveDetail.checked && direction === 'en-ko') primeLive(ctx, log);
  ctx.cacheOnly = cacheOnly === true;
  clearPhoto();
  clearResults();
  waiting();
  let stage = '번역 준비 실패';
  try {
    await prepare(ctx);
    ctx.signal.throwIfAborted();
    stage = '카메라 열기 실패';
    ctx.report('카메라 연결 중 · 권한을 허용해 주세요', 0.98);
    await openVideo(ctx);
    ctx.signal.throwIfAborted();
    ready();
    misses = 0;
    log('카메라 연결 · ' + stats.video);
    if (mode === 'live') {
      const doc = openDocument();
      showDocument(doc);
      setProgress(
        doc.pairs.length
          ? '이어서 스캔 · ' + doc.pairs.length + '문장'
          : '실시간 누적 · 원문을 천천히 비춰 주세요',
        1
      );
      if (onlySource) setLiveStatus('원문 모드 · 글자를 비춰 주세요');
      if (doc.scan.revision !== doc.revision || (rawResult() && !onlySource)) submit(doc, ctx);
      scheduleLiveScan(140);
    } else
      setProgress(onlySource ? '원문 모드 · 촬영해 주세요' : '촬영 준비 완료 · 촬영을 누르면 번역해요', 1);
  } catch (e) {
    if (stage === '카메라 열기 실패' && e.name === 'NotAllowedError')
      e = new Error('카메라 권한이 거부됐어요 (NotAllowedError). 권한을 허용하거나 사진을 선택해 주세요.');
    fail(ctx, stage, e, startCamera);
  }
}
function switchMode(next) {
  if (mode === next && stream && !previewMode) return;
  mode = next;
  controls();
  if (preparing && activeJob.kind === 'camera') return;
  startCamera();
}
$('sourceOnly').onclick = () => {
  onlySource = true;
  if (currentImageBlob) processImage(currentImageBlob);
  else startCamera();
};
$('liveMode').onclick = () => switchMode('live');
$('photoMode').onclick = () => switchMode('photo');
$('cancelButton').onclick = stopCamera;
els.cameraButton.onclick = () => (stream ? stopCamera() : startCamera());
els.placeholderCameraButton.onclick = () => retry?.();
els.directionButton.onclick = () => {
  manualDirection = true;
  beginJob();
  updateDirection(direction === 'en-ko' ? 'ko-en' : 'en-ko');
  if (previewMode && currentImageBlob) processImage(currentImageBlob);
  else startCamera();
};

function makePairs(original, translated) {
  const sourceLines = original
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const targetLines = translated
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (sourceLines.length === targetLines.length)
    return sourceLines.map((source, i) => ({ source, target: targetLines[i], bbox: null }));
  return [{ source: original, target: translated, bbox: null }];
}

$('overlayToggle').onclick = () => {
  els.overlayLayer.hidden = !els.overlayLayer.hidden;
  $('sourceMasks').hidden = els.overlayLayer.hidden;
  $('overlayToggle').setAttribute('aria-pressed', String(!els.overlayLayer.hidden));
  $('overlayToggle').textContent = els.overlayLayer.hidden ? '번역 보기' : '원본 보기';
  if (!els.overlayLayer.hidden && imageSize) renderOverlay(liveItems, imageSize.width, imageSize.height);
  controls();
};

function clearOverlay() {
  $('sourceMasks').hidden = els.overlayLayer.hidden = false;
  $('overlayToggle').hidden = true;
  $('overlayToggle').textContent = '원본 보기';
  $('overlayToggle').setAttribute('aria-pressed', 'true');
  liveItems = [];
  selectedIndex = -1;
  $('sourceMasks').replaceChildren();
  els.overlayLayer.replaceChildren();
}

function fitPoint(x, y, sourceWidth, sourceHeight, fit = 'cover') {
  const frameWidth = els.frame.clientWidth;
  const frameHeight = els.frame.clientHeight;
  const scale =
    fit === 'contain'
      ? Math.min(frameWidth / sourceWidth, frameHeight / sourceHeight)
      : Math.max(frameWidth / sourceWidth, frameHeight / sourceHeight);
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
  // Labels may need more room than the printed line. Mask each source box
  // independently so neighbouring text cannot show through the new gaps.
  const masks = document.createDocumentFragment();
  els.overlayLayer.replaceChildren(
    ...items.map((item, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `overlay-label${index === selectedIndex ? ' selected' : ''}`;
      button.textContent = item.target;
      if (item.translationCheck) button.classList.add('translation-check');
      button.setAttribute('aria-label', `${item.source} 번역: ${item.target}`);
      if (item.bbox) {
        const point = fitPoint(
          item.bbox.x0,
          item.bbox.y0,
          sourceWidth,
          sourceHeight,
          previewMode ? 'contain' : 'cover'
        );
        const boxWidth = Math.max(7, (item.bbox.x1 - item.bbox.x0) * point.width);
        const boxHeight = (item.bbox.y1 - item.bbox.y0) * point.height;
        const mask = document.createElement('span');
        mask.style.left = 'calc(' + point.left + '% - 2px)';
        mask.style.top = 'calc(' + point.top + '% - 1px)';
        mask.style.width = 'calc(' + (item.bbox.x1 - item.bbox.x0) * point.width + '% + 4px)';
        mask.style.height = 'calc(' + boxHeight + '% + 3px)';
        masks.append(mask);
        const left = Math.max(1, Math.min(80, point.left));
        button.style.left = left + '%';
        button.style.top = Math.max(1, Math.min(95, point.top)) + '%';
        button.style.minWidth = Math.min(99 - left, boxWidth + 2.5) + '%';
        button.style.maxWidth = 99 - left + '%';
        // A multi-line translation uses a larger region, not a larger font.
        const rowHeight = (item.lineHeight || item.bbox.y1 - item.bbox.y0) * point.height;
        button.style.fontSize =
          Math.max(11, Math.min(16, ((els.frame.clientHeight * rowHeight) / 100) * 0.88)) + 'px';
        button.style.minHeight = Math.max(14, (els.frame.clientHeight * boxHeight) / 100 + 4) + 'px';
      } else {
        button.style.left = '4%';
        button.style.top = `${12 + index * 7}%`;
      }
      button.addEventListener('click', () => selectPair(index, true));
      return button;
    })
  );
  $('sourceMasks').replaceChildren(masks);
  // Short lines on a phone can be closer together than the minimum readable
  // label height. Keep the OCR order and separate intersecting labels.
  const boxes = [...els.overlayLayer.children]
    .map((button) => ({
      button,
      x: button.offsetLeft,
      y: button.offsetTop,
      width: button.offsetWidth,
      height: button.offsetHeight
    }))
    .sort((a, b) => a.y - b.y);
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

// Keep a separate working document per translation direction. A photo, a
// history entry or a text paste can be viewed without destroying either scan.
function workingDocument() {
  return documents.get(direction);
}
function openDocument() {
  if (!workingDocument())
    documents.set(direction, {
      id: crypto.randomUUID(),
      scan: new ScanDocument(engine.lang),
      edits: new Map(),
      pairs: [],
      raw: [],
      revision: 0,
      scroll: 0
    });
  return workingDocument();
}
function showDocument(doc) {
  readingDoc = doc;
  currentEngine = doc.engine || '';
  selectedIndex = -1;
  setCurrentFromItems(doc.pairs);
}

let previewTimeout;
function hidePreview() {
  clearTimeout(previewTimeout);
  $('recentLabel').hidden = true;
  $('livePreview').hidden = true;
  $('liveSnippet').textContent = '';
}
function previewTranslation(doc, lines, recent = false, fresh = []) {
  if (onlySource || !doc.pairs.length || mode !== 'live' || !stream || preparing || previewMode)
    return hidePreview();
  // Match what is in the viewfinder even when revisiting an older page.
  const key = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const visible = key(lines.map((l) => l.source).join(' '));
  const matches = doc.pairs.filter((p) => {
    const source = p.original || p.source;
    const subject = key(source);
    if (isValue(source) || subject.length < 4) return lines.some((line) => line.source === source);
    return subject && visible.includes(subject);
  });
  if (!matches.length) return hidePreview();
  const snippet = recent ? matches.filter((m) => fresh.includes(m.source)) : matches;
  const preview = (snippet.length ? snippet : matches).slice(0, 3);
  $('liveSnippet').textContent = preview
    .map((p) => (p.translationCheck ? '원문 확인 · ' + p.source : p.target))
    .join(' ');
  clearTimeout(previewTimeout);
  $('recentLabel').hidden = !recent;
  if (recent) previewTimeout = setTimeout(hidePreview, 3000);
  $('livePreview').hidden = false;
}
$('livePreview').onclick = openReader;
function syncResultButton() {
  const button = els.textButton;
  button.hidden = !currentPairs.length;
  if (button.hidden) return;
  const count = readingDoc ? currentPairs.length + '문장' : '';
  const label = rawResult() ? '원문 보기' : '번역본 보기';
  button.textContent = label;
  if (count) button.append(Object.assign(document.createElement('small'), { textContent: count }));
  button.setAttribute('aria-label', label + ' ' + count);
}
function selectPair(index, openSheet = false) {
  if (openSheet && els.resultCard.hidden) openReader();
  selectedIndex = selectedIndex === index && !openSheet ? -1 : index;
  [...els.overlayLayer.children].forEach((label, i) =>
    label.classList.toggle('selected', i === selectedIndex)
  );
  for (const el of els.pairsResult.querySelectorAll('.pair.selected')) {
    el.classList.remove('selected');
    el.querySelector('.pair-target').setAttribute('aria-expanded', String(parallel));
  }
  const pair = $('pair-' + selectedIndex);
  if (pair) {
    pair.classList.add('selected');
    pair.querySelector('.pair-target').setAttribute('aria-expanded', 'true');
    pair.querySelector('.pair-target').scrollIntoView({ block: 'nearest' });
  }
}
function renderResult() {
  const doc = readingDoc,
    count = currentPairs.length;
  $('newDocument').hidden = !doc;
  const raw = rawResult();
  els.resultCard.classList.toggle('raw', raw);
  const review = raw && previewMode && currentPairs.some((p) => p.checkFirst);
  els.resultCard.classList.toggle('check-first', review);
  $('recover').hidden = $('copyRaw').hidden = !raw;
  $('recover').textContent = review ? '그대로 번역하기' : '읽은 원문 번역하기';
  els.originalEditor.oninput = review
    ? () => {
        const hasText = !!els.originalEditor.value.trim();
        $('recover').disabled = !hasText;
        $('recover').textContent =
          els.originalEditor.value === currentPairs.map((l) => l.source).join('\n')
            ? '그대로 번역하기'
            : '수정한 원문 번역';
      }
    : null;
  $('recover').disabled = false;
  $('askDocument').hidden = $('showSources').hidden = $('exportButton').hidden = raw;
  $('resultTitle').textContent = raw
    ? '인식한 원문'
    : doc
      ? '누적 번역본'
      : previewMode
        ? '사진 번역본'
        : '번역본';
  $('closeResultButton').textContent = doc && stream ? '이어서 스캔' : '닫기';
  const sections = currentPairs.filter((pair) => pair.section).length + 1;
  const info =
    (doc ? count + '문장' : count + '개 항목') +
    ' · ' +
    currentTranslation.length.toLocaleString('ko-KR') +
    '자';
  $('readingMeta').textContent = raw
    ? '기기에서 읽은 원문이에요. 번역 모델을 준비하면 바로 번역할 수 있어요.'
    : info + (sections > 1 ? ' · 점선은 별도 구간이에요.' : ' · 문장을 누르면 원문이 보여요.');
  const conflict = currentPairs.some((p) => p.review?.includes('두 판독의 숫자·조건'));
  if (conflict) $('readingMeta').textContent = info + ' · 두 판독의 숫자·조건이 달라요. 원본을 확인하세요.';
  if (review)
    $('resultTitle').textContent = currentEngine.startsWith('영어 필기') ? '영어 필기 확인' : '원문 확인';
  if (review)
    $('readingMeta').textContent = '원문에 틀린 글자가 있을 수 있어요. 아래에서 직접 고친 뒤 번역하세요.';
  else if (previewMode && activeJob?.truncated)
    $('readingMeta').textContent = info + ' · 지면의 일부예요. 닫고 영역 번역으로 한 단씩 확인하세요.';
  if (!raw && currentPairs.some((l) => l.translationCheck))
    $('readingMeta').textContent += ' · 번역이 불완전한 항목은 원문도 확인하세요.';
  const corrected = currentPairs.filter((p) => p.correction).length;
  const uncertain = currentPairs.filter((p) => p.review).length;
  $('nextReview').hidden = !corrected && !uncertain;
  $('nextReview').textContent = [corrected && '교정 ' + corrected, uncertain && '확인 필요 ' + uncertain]
    .filter(Boolean)
    .join(' · ');
  $('nextReview').setAttribute('aria-label', $('nextReview').textContent + ' · 다음 문장 확인');
  $('nextReview').onclick = () => {
    for (let n = 1; n <= count; n++) {
      const i = (selectedIndex + n) % count;
      if (!currentPairs[i].review && !currentPairs[i].correction) continue;
      selectPair(i, true);
      $('pair-' + i)
        .querySelector('.pair-target')
        .scrollIntoView({ block: 'center' });
      return;
    }
  };
  els.resultCard.classList.toggle('photo', previewMode);
  els.engineLabel.textContent = currentEngine;
  els.originalEditor.value = currentPairs.map((x) => x.source).join('\n');
  const fragment = document.createDocumentFragment();
  let paragraph;
  currentPairs.forEach((pair, index) => {
    if (!paragraph || pair.paragraph || pair.section || previewMode) {
      paragraph = document.createElement('p');
      if (pair.section) {
        paragraph.className = 'separate';
        paragraph.setAttribute('aria-label', '별도로 인식한 구간');
      }
      fragment.append(paragraph);
    } else paragraph.append(' ');
    const span = document.createElement('span');
    span.id = 'pair-' + index;
    span.className = 'pair' + (index === selectedIndex ? ' selected' : '');
    if (pair.review) span.classList.add('review');
    if (pair.correction) span.classList.add('corrected');
    for (const type of ['target', 'source']) {
      // Inline elements wrap in normal prose, even across screen-width lines.
      const part = document.createElement('span');
      part.setAttribute('role', 'button');
      part.tabIndex = 0;
      part.className = 'pair-' + type;
      part.textContent = raw ? pair.source : pair[type];
      if (type === 'target') part.setAttribute('aria-expanded', String(parallel || index === selectedIndex));
      if (type === 'source' && pair.correction) {
        const before = document.createElement('small');
        before.className = 'before';
        before.textContent = '처음 인식  ' + pair.original;
        const tag = document.createElement('b');
        tag.className = 'method';
        tag.textContent = pair.correction;
        part.prepend(before, tag);
      }
      const note = pair.review?.replace(/^두 판독의 숫자·조건이 달라요\. 사진과 대조해 주세요(?: · )?/, '');
      if (type === 'source' && pair.clip) {
        const clip = document.createElement('small');
        clip.className = 'before';
        clip.textContent = '함께 읽힌 조각  ' + pair.clip;
        part.append(clip);
      }
      if (type === 'source' && note) {
        const hint = document.createElement('small');
        hint.className = 'check-note';
        hint.textContent = note;
        part.append(hint);
      }
      span.append(part);
    }
    const edit = document.createElement('button');
    edit.className = 'edit-one';
    edit.type = 'button';
    edit.textContent = '이 문장 수정';
    edit.onclick = (e) => {
      e.stopPropagation();
      const editor = els.originalEditor;
      editor.closest('details').open = true;
      const start = editor.value
        .split('\n')
        .slice(0, index)
        .reduce((n, l) => n + l.length + 1, 0);
      editor.focus();
      editor.setSelectionRange(start, start + (editor.value.split('\n')[index]?.length || 0));
      editor.scrollIntoView({ block: 'center' });
    };
    span.append(edit);
    paragraph.append(span);
  });
  els.pairsResult.replaceChildren(fragment);
}
function chooseSentence(e) {
  const pair = e.target.closest('.pair');
  if (!pair || e.target.closest('button')) return;
  if (e.type === 'keydown') {
    if (!['Enter', ' '].includes(e.key)) return;
    e.preventDefault();
  }
  selectPair(Number(pair.id.slice(5)));
}
els.pairsResult.addEventListener('click', chooseSentence);
els.pairsResult.addEventListener('keydown', chooseSentence);
function changeSize(delta) {
  typeSize = Math.min(23, Math.max(13, typeSize + delta));
  els.resultCard.style.setProperty('--size', typeSize + 'px');
  $('smallerText').disabled = typeSize === 13;
  $('largerText').disabled = typeSize === 23;
  try {
    localStorage.setItem('camera-reader-font', String(typeSize));
  } catch {}
}
$('smallerText').onclick = () => changeSize(-1);
$('largerText').onclick = () => changeSize(1);
changeSize(0);
$('showSources').onclick = () => {
  parallel = !parallel;
  $('showSources').setAttribute('aria-pressed', String(parallel));
  els.pairsResult.classList.toggle('parallel', parallel);
  for (const part of els.pairsResult.querySelectorAll('.pair-target')) {
    part.setAttribute('aria-expanded', String(parallel || part.parentElement.classList.contains('selected')));
  }
};
function openReader() {
  if (!currentPairs.length) return;
  clearTimeout(liveTimer);
  renderResult();
  if (els.resultCard.hidden && !history.state?.octReader) history.pushState({ octReader: true }, '');
  els.resultCard.hidden = false;
  els.resultCard.querySelector('details').open = els.resultCard.classList.contains('check-first');
  $('readerBody').scrollTop = readingDoc?.scroll || 0;
  if (selectedIndex >= 0) $('pair-' + selectedIndex)?.scrollIntoView({ block: 'nearest' });
  else if (previewMode && currentPairs.length > 9) {
    // Do not let distant shop names push a prominent road sign below the fold.
    // Keep the full spatial order and all conditions in the reader.
    const main = currentPairs.findIndex(
      (p) =>
        p.bbox &&
        p.bbox.y1 - p.bbox.y0 > 0.1 &&
        /^(?:NO (?:STOPPING|PARKING|ENTRY)|TOW[- ]AWAY ZONE|DO NOT ENTER)$/.test(p.source)
    );
    if (main > 0) $('pair-' + main)?.scrollIntoView({ block: 'start' });
  }
}
window.addEventListener('popstate', (event) => {
  if (!els.resultCard.hidden && !event.state?.octReader) closeReader(true);
  else if (event.state?.octReader && currentPairs.length) openReader();
});
function closeReader(fromBack = false) {
  if (activeJob?.recovering) beginJob(stream ? 'camera' : 'photo');
  if (fromBack !== true && history.state?.octReader) history.back();
  if (readingDoc) readingDoc.scroll = $('readerBody').scrollTop;
  els.resultCard.hidden = true;
  if (stream && readingDoc && readingDoc.scan.revision !== readingDoc.revision) submit(readingDoc, activeJob);
  scheduleLiveScan(200);
}
$('newDocument').onclick = () => $('newDocDialog').showModal();
$('cancelNew').onclick = () => $('newDocDialog').close();
$('discardNew').onclick = () => newDocument(false);
$('saveNew').onclick = () => newDocument(true);
async function newDocument(save) {
  const previous = readingDoc;
  if (!previous) return;
  $('newDocDialog').close();
  $('newDocument').disabled = true;
  try {
    if (save) await saveHistory();
    if (previous !== readingDoc) return;
    if (history.state?.octReader) history.back();
    documents.delete(direction);
    stopCamera();
    engine.cache.clear();
    $('diagnosisText').textContent = els.textInput.value = '';
    mode = 'live';
    idle('새 문서 준비', '새 원문을 비춘 뒤 시작하세요.', startCamera);
    els.placeholderCameraButton.textContent = '스캔 시작';
  } catch (e) {
    log('기록 저장 오류 · ' + errorText(e));
    $('readingMeta').textContent = '기록 저장 실패 · TXT로 저장한 뒤 다시 시도해 주세요.';
  } finally {
    $('newDocument').disabled = false;
  }
}
function setCurrentFromItems(items) {
  currentPairs = items;
  const textFor = (key) =>
    items
      .map(
        (p, i) => (!i ? '' : p.section || p.paragraph ? '\n\n' : p.paragraph === false ? ' ' : '\n') + p[key]
      )
      .join('');
  currentOriginal = textFor('source');
  currentTranslation = textFor('target');
  syncResultButton();
}
function manualEdit(item, source) {
  if (item.source === source) return item;
  return { ...item, source, original: item.original || item.source, correction: '직접 수정', review: '' };
}
function correctedUnits(doc, raw) {
  return raw.flatMap((u) => {
    const edit = doc.edits.get(u.id);
    if (!edit) return [u];
    return edit.map((source, i) => ({
      ...manualEdit(u, source),
      section: !i && u.section,
      paragraph: !i && u.paragraph
    }));
  });
}
function applyCorrections(doc, items) {
  // Keep OCR anchors intact so revisiting a manually corrected passage cannot
  // add its old wording back as a second paragraph.
  const raw = doc.raw;
  doc.edits.clear();
  let left = 0,
    right = 0;
  while (left < Math.min(raw.length, items.length) && raw[left].source === items[left].source) left++;
  while (
    right < Math.min(raw.length, items.length) - left &&
    raw.at(-1 - right).source === items.at(-1 - right).source
  )
    right++;
  if (left + right === raw.length && items.length > raw.length) {
    if (left) left--;
    else right--;
  }
  const last = raw.length - right;
  for (let i = left; i < last; i++) {
    const values = items
      .slice(i, i === last - 1 ? items.length - right : Math.min(i + 1, items.length - right))
      .map((t) => t.source);
    doc.edits.set(raw[i].id, values);
  }
  doc.pairs = correctedUnits(doc, raw).map((p, i) => ({ ...p, target: items[i].target }));
  doc.engine = currentEngine;
}

async function translatedItems(lines, ctx) {
  stats.recognized = lines
    .map((line) => line.source)
    .join('\n')
    .slice(0, 450);
  const targets = await engine.translate(
    lines.map((line) => line.source),
    ctx
  );
  ctx.signal.throwIfAborted();
  currentEngine = engine.translator.name;
  return lines.map((line, i) => translatedPair(line, targets[i], engine.lang));
}

function display(items, canvas) {
  selectedIndex = -1;
  setCurrentFromItems(items);
  renderOverlay(items, canvas.width, canvas.height);
}

function scanning(ctx) {
  return (
    ctx &&
    !ctx.signal.aborted &&
    stream &&
    !previewMode &&
    mode === 'live' &&
    !preparing &&
    !document.hidden &&
    !$('aiDialog').open &&
    els.resultCard.hidden &&
    els.toolsCard.hidden &&
    els.historyCard.hidden
  );
}
function scheduleLiveScan(delay = 160) {
  clearTimeout(liveTimer);
  const ctx = activeJob;
  if (!scanning(ctx)) return;
  liveTimer = setTimeout(() => {
    if (!scanning(ctx)) return;
    try {
      if (els.video.paused) {
        if (!ctx.resuming) {
          ctx.resuming = true;
          bounded(els.video.play(), 10000, '영상 재개', ctx.signal)
            .catch((e) => fail(ctx, '영상 재개 실패', e, startCamera))
            .finally(() => {
              ctx.resuming = false;
            });
        }
      } else if (els.video.readyState >= 2) {
        const state = observe(els.video, els.frame, ctx);
        if (state.hide) state.settled = null;
        if (state.movement >= 0.38) {
          state.edges = [];
          state.candidates = [];
        }
        if (state.movement > 0.15) misses = 0;
        if (state.hide && !$('livePreview').hidden && $('recentLabel').hidden) hidePreview();
        if (state.moving) {
          if (!ctx.movingSince) ctx.movingSince = performance.now();
          if (performance.now() - ctx.movingSince > 600 && !currentPairs.length)
            setLiveStatus('천천히 비춰 주세요 · 멈추면 더 잘 읽어요');
        } else ctx.movingSince = 0;
        if (
          busyJob !== ctx &&
          shouldRead(state, ctx.confirm, performance.now()) &&
          (!state.settled || !samePixels(state.settled, state.prev))
        )
          void liveScan(ctx, state, state.revision);
      }
    } catch (e) {
      fail(ctx, '영상 확인 실패', e, startCamera);
    }
    if (scanning(ctx)) scheduleLiveScan();
  }, delay);
}

function submit(doc, ctx) {
  const raw = doc.scan.lang === 'eng' ? collapseClips(doc.scan.units(), doc.edits) : doc.scan.units(),
    units = correctedUnits(doc, raw);
  stats.recognized = units
    .map((u) => u.source)
    .join('\n')
    .slice(0, 450);
  ctx.submit ??= latestQueue(
    async (job) => {
      if (ctx.signal.aborted || workingDocument() !== doc) return;
      const known = new Map(doc.pairs.filter((p) => p.target).map((p) => [p.source, p.target]));
      const fresh = [...new Set(job.units.map((u) => u.source).filter((s) => !known.has(s)))];
      let failure = '';
      if (!onlySource && fresh.length) {
        if (scanning(ctx)) setLiveStatus('새 문장 ' + fresh.length + '개 번역 중…', 'busy');
        try {
          const answers = await engine.translate(fresh, ctx);
          fresh.forEach((s, i) => known.set(s, answers[i]));
        } catch (e) {
          if (ctx.signal.aborted) return;
          onlySource = true;
          failure = errorText(e);
          log('실시간 번역 실패 · ' + failure);
        }
      }
      if (ctx.signal.aborted || workingDocument() !== doc || job.revision !== doc.scan.revision) return;
      if (!els.resultCard.hidden) return;
      doc.raw = job.raw;
      doc.pairs = job.units.map((u) => translatedPair(u, known.get(u.source) || '', engine.lang));
      doc.revision = job.revision;
      doc.engine = onlySource ? '원문 모드 · 번역 대기' : engine.translator?.name;
      showDocument(doc);
      const view = ctx.view;
      if (!scanning(ctx) || !view || view.motion !== ctx.motion) return;
      // A moving camera only gets a short, explicitly labelled history preview.
      const visible = view.revision === ctx.motion.revision;
      previewTranslation(doc, view.lines, !visible, fresh);
      const sections = 1 + doc.pairs.filter((p) => p.section).length;
      const count = doc.pairs.length + '문장' + (sections > 1 ? ' · ' + sections + '구간' : '');
      setLiveStatus(
        failure
          ? '번역 실패 · 원문 유지 · 진단에서 오류 확인'
          : onlySource
            ? '원문 모드 · ' + count
            : (visible && view.hint) || '누적 번역 · ' + count,
        failure ? 'error' : 'normal'
      );
    },
    (e) => fail(ctx, '실시간 번역 실패', e, startCamera)
  );
  void ctx.submit({ raw, units, revision: doc.scan.revision });
}

async function checkOtherLanguage(frame, ctx) {
  // Check only installed models. Never override an explicit direction,
  // a confirmed document, or a newer camera / photo request.
  const photo = ctx.kind === 'photo';
  const valid = () => !ctx.signal.aborted && (photo || (scanning(ctx) && !workingDocument()?.pairs.length));
  if (onlySource || manualDirection || ctx.cacheOnly || autoChecking || !valid()) return false;
  if (!photo && ((!ctx.suspect && misses < 3) || Date.now() - lastAutoCheck < 15000)) return false;
  autoChecking = true;
  lastAutoCheck = Date.now();
  const other = new LocalEngine(direction === 'en-ko' ? 'ko-en' : 'en-ko', log);
  const local = { ...ctx, report() {}, install: false };
  try {
    log('저장된 반대 방향 모델 확인 중');
    setLiveStatus('글자와 번역 방향을 확인하는 중…', 'busy');
    await other.prepareOcr(local);
    const data = await other.recognize(
      frame,
      other.lang === 'kor' ? 6 : 11,
      ctx.signal,
      !photo,
      photo ? 8000 : 25000
    );
    const chars = data.text.match(other.lang === 'kor' ? /[가-힣]/g : /[a-z]/gi);
    if (!valid() || !(chars?.length >= 3 && data.confidence >= 65)) return false;
    await other.prepareTranslation(local);
    if (!valid()) return false;
    engine.dispose();
    engine = other;
    direction = other.direction;
    updateDirection();
    log('방향 자동 변경 · ' + direction);
    if (photo) void processImage(currentImageBlob, true);
    else void startCamera(true);
    return true;
  } catch (e) {
    if (!ctx.signal.aborted) log('반대 방향 확인 생략 · ' + errorText(e));
    return false;
  } finally {
    autoChecking = false;
    if (other !== engine) other.dispose();
  }
}

async function liveScan(ctx, motion, revision) {
  if (!scanning(ctx) || busyJob === ctx) return;
  busyJob = ctx;
  let stage = '글자 인식 실패';
  try {
    const started = performance.now();
    recordVideoSize();
    const doc = openDocument();
    if (!doc.pairs.length && !misses) setLiveStatus('화면에서 글자를 읽는 중…', 'busy');
    // Avoid allocating a 2240px live frame only to rescale it in the
    // detector. The capture button still uses the full camera resolution.
    const useDetail = liveDetail.checked && engine.lang === 'eng' && misses % 3 !== 2;
    const detailReady = useDetail && ctx.reader && !ctx.readerFailed;
    const frame = visibleVideoCanvas(els.video, els.frame, detailReady ? (ctx.compact ? 704 : 960) : 2240);
    const changed = () => ctx.motion !== motion || motion.revision !== revision;
    // Calibration misses belong to the previous view. A low-confidence
    // row repeated on identical pixels is not independent new evidence.
    const fingerprint = motion.prev;
    let lines = useDetail ? await readLiveDetail(frame, ctx, log) : null;
    const detail = lines !== null;
    if (!scanning(ctx) || ctx.motion !== motion) return;
    if (!detail) {
      // A failed worker cannot be used as evidence about a later scene.
      if (detailReady && changed()) {
        motion.waiting = true;
        return;
      }
      lines = await scanLive(engine, frame, misses, ctx, false, changed);
    }
    if (!scanning(ctx)) return;
    stats.route = detail ? '실시간 정밀' : ctx.light?.normalize ? '그림자 보정' : '기본';
    stats.elapsed = Math.round(performance.now() - started) + ' ms (OCR)';
    if (ctx.motion !== motion) return;
    const moved = changed();
    const fragments = !detail && engine.lang === 'eng' && strayFragments(lines);
    if (fragments) {
      $('tryDetail').hidden = ctx.hasLivePack !== false || !liveDetail.checked;
      setLiveStatus('글자가 조각나 보여요 · 더 가까이 비추거나 촬영하세요');
      hidePreview();
      ctx.confirm = false;
      misses = 0;
      doc.scan.pending = [];
      return;
    }
    $('tryDetail').hidden = !(
      direction === 'en-ko' &&
      ctx.hasLivePack === false &&
      liveDetail.checked &&
      !doc.pairs.length &&
      (misses >= 1 || (lines.length > 4 && lines.every((l) => l.confidence < 74)))
    );
    lines = cleanLive(lines, motion, started, moved, detail);
    if (moved) {
      if (lines.length) motion.accumulated = true;
      if (!lines.length) {
        if (!doc.pairs.length)
          setLiveStatus(
            motion.clipped ? '문장이 잘려요 · 조금 더 멀리 비춰 주세요' : '글자가 흔들려요 · 잠시 멈춰 주세요'
          );
        return;
      }
    }
    // A paused video can end on a blurred frame. Do not append a page
    // of stray characters simply because that frame remains unchanged.
    if (
      !moved &&
      motion.revision &&
      lines.length &&
      !lines.some(
        (l) =>
          l.confidence >= 65 &&
          (/[a-z]{3}|[가-힣]{2}/i.test(l.source) || isValue(l.source) || /^[A-Z]{2,}$/.test(l.source))
      )
    )
      lines = [];
    ctx.confirm = !lines.length && misses < 3;
    if (!lines.length) {
      hidePreview();
      doc.scan.pending = [];
      misses++;
      if (motion.clipped) setLiveStatus('문장이 잘려요 · 조금 더 멀리 비춰 주세요');
      else if (doc.pairs.length) {
        if (misses >= 2) setLiveStatus('누적 내용 유지 중 · 이어서 비춰 주세요');
      } else {
        if ((await checkOtherLanguage(frame, ctx)) || !scanning(ctx)) return;
        setLiveStatus(
          ctx.suspect
            ? '왼쪽 위에서 번역 방향을 확인해 주세요'
            : '글자를 찾는 중 · 원문을 가까이 비춰 주세요',
          'busy'
        );
      }
      return;
    }
    misses = 0;
    $('tryDetail').hidden = true;
    const incoming = motion.accumulated ? newLabels(lines, doc.scan.sections) : lines;
    const result = incoming.length ? doc.scan.ingest(incoming) : 'seen';
    const hint = ctx.readerFailed
      ? '정밀 인식 중단 · 기본 인식 사용 · 진단 확인'
      : motion.clipped
        ? '문장이 잘려요 · 조금 더 멀리 비춰 주세요'
        : ctx.truncated
          ? '긴 문서 · 아래쪽을 이어서 비춰 주세요'
          : lines.filter((l) => l.confidence < 65).length > lines.length / 3
            ? '흐린 글씨 · 가까이 비추거나 촬영해 주세요'
            : '';
    ctx.view = { lines, hint, motion, revision };
    ctx.confirm = result === 'pending' || motion.needsSecond;
    motion.settled = !moved && !ctx.confirm ? fingerprint : null;
    if (doc.scan.revision === doc.revision) {
      if (moved) return;
      previewTranslation(doc, lines);
      if (result === 'pending') setLiveStatus('글자를 다시 확인하는 중…', 'busy');
      else if (doc.pairs.length)
        setLiveStatus(
          hint || (onlySource ? '원문 모드 · ' : '이미 읽은 부분 · ') + doc.pairs.length + '문장 유지'
        );
      return;
    }
    submit(doc, ctx);
  } catch (e) {
    fail(ctx, stage, e, startCamera);
  } finally {
    if (busyJob === ctx) busyJob = null;
  }
}

const choose = areaPicker(
  $,
  (blob) => processImage(blob, false, fullPhoto),
  (e) => setLiveStatus('영역 선택 실패 · ' + errorText(e), 'error')
);
// Stop and resume the current image, without discarding the capture. Keep
// elapsed time out of the live region so it isn't announced every second.
function showStopReading(ctx) {
  const button = $('stopReading');
  const seconds = button.querySelector('span');
  const start = performance.now();
  seconds.textContent = '0초';
  button.hidden = false;
  const timer = setInterval(() => {
    seconds.textContent = Math.floor((performance.now() - start) / 1000) + '초';
  }, 1000);
  const stop = () => {
    clearInterval(timer);
    button.hidden = true;
    ctx.signal.removeEventListener('abort', stop);
  };
  ctx.signal.addEventListener('abort', stop, { once: true });
  ctx.hideStop = stop;
}
$('stopReading').onclick = interruptPhoto;
function interruptPhoto() {
  if (!preparing) return;
  const job = beginJob('photo');
  job.interrupted = true;
  ready();
  setLiveStatus('인식을 멈췄어요 · 범위를 고르거나 다시 읽으세요');
}
$('selectArea').onclick = () => {
  if (!currentImageBlob) return;
  interruptPhoto();
  choose(previewURL, currentImageBlob);
};
$('readAgain').onclick = () => processImage(currentImageBlob, false, fullPhoto);
$('resetArea').onclick = () => processImage(fullPhoto);
// Never infer the direction of a road sign. Keep independent labels,
// distances and their actual boxes. Leave the photograph visible by default.
function signUnits(lines) {
  return lines.flatMap((line) => {
    const source = line.source.replace(/[←→↑↓↗↘↙↖⬅➡⬆⬇]/gu, '').trim();
    if (!source) return [];
    const [unit] = photoUnits([{ ...line, source }], engine.lang);
    if (!unit) return [];
    // A line can contain multiple sentences. Preserve the entire label.
    return [
      {
        ...unit,
        source,
        original: line.source,
        correction: source !== line.source ? '방향 기호 제외' : '',
        review: '방향과 거리는 원본 표지판에서 확인하세요',
        paragraph: true
      }
    ];
  });
}
async function processImage(
  blob,
  cacheOnly = false,
  original = blob === currentImageBlob ? fullPhoto : blob,
  precise = false
) {
  if (!blob) return;
  const ctx = beginJob('photo');
  ctx.cacheOnly = cacheOnly;
  ctx.area = original !== blob;
  ctx.writing = precise === 'writing' && engine.lang === 'eng';
  releaseCamera();
  clearPhoto();
  clearResults();
  mode = 'photo';
  previewMode = true;
  fullPhoto = original;
  currentImageBlob = blob;
  previewURL = URL.createObjectURL(blob);
  els.preview.src = previewURL;
  els.preview.hidden = false;
  els.video.hidden = true;
  waiting(onlySource ? '사진 인식 대기 중' : '사진 번역 대기 중');
  let stage = '사진 번역 준비 실패';
  try {
    await prepare(ctx);
    ctx.signal.throwIfAborted();
    // Keep the frozen image visible while OCR runs. Saving is enabled only
    // after this image's OCR/translation has finished.
    els.placeholder.hidden = true;
    controls();
    showStopReading(ctx);
    stage = '사진 인식 실패';
    const canvas = await bounded(imageToCanvas(blob), 15000, '사진 열기', ctx.signal);
    const started = performance.now();
    ctx.fullDetail = Boolean(precise);
    ctx.hasDetail = await installed().catch(() => false);
    let lines = [];
    if (!ctx.writing) {
      try {
        lines = await scanPhoto(engine, canvas, ctx);
      } catch (e) {
        ctx.signal.throwIfAborted();
        if (!ctx.hasDetail || !String(e.message).includes('글자 인식 시간 초과')) throw e;
        log('기본 인식 제한 시간 초과 · 정밀 인식으로 전환');
        ctx.fastDetail = true;
      }
    }
    ctx.signal.throwIfAborted();
    try {
      lines = await refinePhoto(canvas, lines, engine.lang, ctx, precise);
    } catch (e) {
      ctx.signal.throwIfAborted();
      ctx.detail = '정밀 인식 실패 · ' + errorText(e);
      ctx.detailFailed = true;
      log(ctx.detail);
    }
    if (ctx.sceneFirst) lines = await finishScene(engine, canvas, lines, ctx, log);
    if (ctx.packFirst && !lines.length) {
      ctx.signal.throwIfAborted();
      ctx.report('기본 인식으로 지면을 다시 확인하고 있어요');
      ctx.hasDetail = false;
      lines = await scanPhoto(engine, canvas, ctx);
      ctx.hasDetail = true;
    }
    const readable = ctx.writing ? lines : sceneText(lines);
    ctx.sceneNoise = readable.length < lines.length;
    lines = combineSigns(readable);
    if (ctx.sceneNoise && !ctx.writing && lines.length && lines.every((l) => /^\d$/.test(l.source)))
      lines = [];
    stats.route =
      (ctx.print
        ? '지면 분석'
        : ctx.sceneFirst
          ? '배경 사진'
          : ctx.light?.normalize
            ? '그림자 보정'
            : '기본') + (ctx.detail ? ' · ' + ctx.detail : '');
    if (ctx.detailRaw && !ctx.sceneFirst && !ctx.packFirst)
      stats.raw = '기본\n' + (stats.raw || '없음') + '\n\n정밀\n' + ctx.detailRaw;
    stats.elapsed = Math.round(performance.now() - started) + ' ms (OCR)';
    ctx.signal.throwIfAborted();
    if (!ctx.writing && !ctx.print && ctx.suspect && !lines.some((l) => l.confidence >= 60)) {
      if (await checkOtherLanguage(canvas, ctx)) return;
      ctx.signal.throwIfAborted();
    }
    if (!lines.length) {
      ready();
      setLiveStatus(
        ctx.detailFailed
          ? '정밀 인식 실패 · 진단 확인 또는 영역 번역'
          : ctx.sceneNoise && !ctx.hasDetail
            ? '배경이 복잡해요 · 영역 번역 또는 정밀 인식을 이용하세요'
            : '글자가 안 보여요 · 영역 번역으로 글자만 선택해 주세요',
        'error'
      );
      log('사진 인식 · 통과한 글자 없음');
      return;
    }
    stage = '사진 번역 실패';
    const directional =
      lines.some((l) => /[←→↑↓↗↘↙↖⬅➡⬆⬇]/u.test(l.source)) ||
      lines.filter((l) => /\d\s*(km|m|㎞)\b/i.test(l.source)).length > 1;
    const units = directional
      ? signUnits(lines)
      : ctx.print && lines.every((l) => l.bbox)
        ? printUnits(lines)
        : photoUnits(lines, engine.lang);
    if (units.length && (ctx.writing || (!ctx.print && needsReview(lines, ctx.sceneNoise, engine.lang)))) {
      stats.recognized = units
        .map((u) => u.source)
        .join('\n')
        .slice(0, 450);
      currentEngine = ctx.writing ? '영어 필기 · 원문 확인' : '인식 불확실 · 원문 확인';
      imageSize = { width: canvas.width, height: canvas.height };
      setCurrentFromItems(units.map((u) => ({ ...u, target: '', checkFirst: true })));
      ready();
      setLiveStatus('원문 확인이 필요해요 · 고친 뒤 번역하세요');
      openReader();
      return;
    }
    if (!units.length) {
      ready();
      setLiveStatus('인식한 문장이 없어요 · 영역을 선택해 주세요', 'error');
      return;
    }
    let items;
    if (!onlySource) {
      ctx.report(`사진 ${lines.length}줄 인식 · 번역 중…`);
      try {
        items = await translatedItems(units, ctx);
      } catch (e) {
        ctx.signal.throwIfAborted();
        onlySource = true;
        log('사진 번역 실패 · ' + errorText(e));
      }
    }
    if (onlySource) {
      currentEngine = '원문 모드 · 번역 대기';
      imageSize = { width: canvas.width, height: canvas.height };
      stats.recognized = units
        .map((u) => u.source)
        .join('\n')
        .slice(0, 450);
      setCurrentFromItems(units.map((u) => ({ ...u, target: '' })));
      ready();
      setLiveStatus('원문 모드 · ' + units.length + '개 항목 · 원문 보기에서 번역 가능');
      return;
    }
    ctx.signal.throwIfAborted();
    display(items, canvas);
    const longPage = items.length > 9 || Boolean(ctx.print && items.some((i) => i.source.length > 160));
    if (longPage || directional) {
      // A dense page is easier to read in the document view. Keep the
      // translated overlay available on demand without obscuring the page.
      $('sourceMasks').hidden = els.overlayLayer.hidden = true;
      $('overlayToggle').textContent = '번역 보기';
      $('overlayToggle').setAttribute('aria-pressed', 'false');
    }
    ready();
    const uncertain = lines.filter((line) => line.confidence < 65 || line.review).length;
    if (ctx.detailFailed) setLiveStatus('정밀 인식 실패 · 기본 결과 표시 · 진단 확인', 'error');
    else if (ctx.print && ctx.truncated) setLiveStatus('지면 일부만 읽었어요 · 영역 번역으로 확인하세요');
    else if (!ctx.hasDetail && (ctx.truncated || ctx.sceneNoise))
      setLiveStatus('일부만 읽었어요 · 정밀 인식 버튼으로 설치할 수 있어요');
    else if (ctx.sceneNoise) setLiveStatus('일부만 읽었어요 · 영역 번역 또는 정밀 인식을 이용하세요');
    else if (items.some((i) => i.translationCheck))
      setLiveStatus('번역 확인 필요 · 밑줄 친 항목을 눌러 보세요');
    else if (directional) setLiveStatus('사진 번역 완료 · 방향은 원본 화살표를 확인하세요');
    else if (ctx.noDetail) setLiveStatus('정밀 인식에서 찾지 못해 기본 결과를 표시해요');
    else if (ctx.sceneFirst && lines.some((l) => l.review))
      setLiveStatus('사진 번역 완료 · 밑줄 친 항목을 원본과 대조하세요');
    else if (lines.some((l) => l.review?.includes('두 판독의 숫자·조건')))
      setLiveStatus('사진 번역 완료 · 숫자·조건을 원본과 대조하세요');
    else
      setProgress(
        ctx.truncated
          ? '사진 번역 완료 · 최대 60줄까지 읽었어요. 나머지는 영역 번역을 이용하세요'
          : uncertain
            ? '사진 번역 완료 · 흐린 부분은 영역 번역으로 확인하세요'
            : `사진 번역 완료 · ${items.length}개 항목`,
        1
      );
    if (longPage && !directional) openReader();
  } catch (e) {
    if (!ctx.signal.aborted && !ctx.stage && currentImageBlob === blob && els.preview.naturalWidth) {
      log(stage + ' · ' + errorText(e));
      const job = beginJob('photo');
      job.interrupted = true;
      ready();
      setLiveStatus(stage + ' · ' + errorText(e) + ' · 영역 번역을 이용하세요', 'error');
      return;
    }
    fail(ctx, stage, e, () => processImage(blob, false, original, precise));
  } finally {
    if (activeJob === ctx) ctx.hideStop?.();
  }
}

async function takePhoto() {
  const ctx = beginJob();
  try {
    preparing = true;
    controls();
    setLiveStatus('촬영한 사진을 여는 중…', 'busy');
    const blob = await captureStill(els.video, els.frame, stream.getVideoTracks()[0], ctx.signal, log);
    ctx.signal.throwIfAborted();
    await processImage(blob);
  } catch (e) {
    fail(ctx, '촬영 실패', e, startCamera);
  }
}

async function completeTranslation(original, edit = false) {
  const sources = original
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!sources.length) {
    setProgress('번역할 텍스트를 입력해 주세요.');
    return;
  }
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
    await engine.prepareTranslation({ ...ctx, install: !edit || !stream });
    ctx.signal.throwIfAborted();
    onlySource = false;
    const lines = sources.map((source, i) => {
      if (oldPairs.length !== sources.length) return { source, bbox: null };
      return manualEdit(oldPairs[i], source);
    });
    const items = await translatedItems(lines, ctx);
    ctx.signal.throwIfAborted();
    ready();
    clearOverlay();
    if (edit && readingDoc) applyCorrections(readingDoc, items);
    setCurrentFromItems(readingDoc?.pairs || items);
    if (items.some((item) => item.bbox) && imageSize) renderOverlay(items, imageSize.width, imageSize.height);
    if (!previewMode && !stream) idle('텍스트 번역 완료', '번역문 보기에서 내용을 확인하세요.', startCamera);
    controls();
    openReader();
    setProgress('번역 완료', 1);
  } catch (e) {
    fail(ctx, '텍스트 번역 실패', e, () => completeTranslation(original, edit));
  }
}

async function captureOverlayImage() {
  const ctxJob = activeJob;
  const items = els.overlayLayer.hidden ? [] : liveItems;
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
    const left = x0 * canvas.width,
      top = y0 * canvas.height;
    const w = (x1 - x0) * canvas.width,
      h = (y1 - y0) * canvas.height;
    const fontSize = Math.max(18, Math.min(44, (item.lineHeight * canvas.height || h) * 0.96));
    const pad = Math.ceil(fontSize * 0.34);
    const font = `700 ${fontSize}px system-ui, sans-serif`;
    ctx.font = font;
    const limit = Math.max(1, Math.min(canvas.width - pad * 2, Math.max(180, w * 1.65)));
    const lines = wrapText(ctx, item.target, limit);
    const width = Math.min(
      canvas.width,
      Math.max(w, ...lines.map((line) => ctx.measureText(line).width)) + pad * 2
    );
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
    lines.forEach((line, i) => ctx.fillText(line, x + pad, y + pad + (i + 0.5) * fontSize * 1.23));
  }
  const blob = await canvasToBlob(canvas, 'image/png');
  if (ctxJob.signal.aborted) return;
  downloadBlob(blob, `camera-translation-${direction}-${fileStamp()}.png`);
  setProgress(items.length ? '번역 이미지 PNG 저장 완료' : '원본 사진 PNG 저장 완료', 1);
}

els.captureButton.onclick = () => {
  if (preparing) return;
  if (els.captureButton.dataset.action === 'shoot') return takePhoto();
  if (els.captureButton.dataset.action === 'retake') return startCamera();
  captureOverlayImage().catch((e) => {
    log(errorText(e));
    setLiveStatus('PNG 저장 실패 · ' + errorText(e), 'error');
  });
};
$('savePhoto').onclick = () =>
  captureOverlayImage().catch((e) => setLiveStatus('PNG 저장 실패 · ' + errorText(e), 'error'));
els.textButton.onclick = openReader;
$('copyRaw').onclick = async () => {
  try {
    await navigator.clipboard.writeText(currentOriginal);
    $('readingMeta').textContent = '원문을 복사했어요.';
  } catch {
    $('readingMeta').textContent = '원문을 길게 눌러 복사해 주세요.';
  }
};

$('recover').onclick = async () => {
  const items = currentPairs;
  if (
    currentPairs.some((p) => p.checkFirst) &&
    els.originalEditor.value !== items.map((l) => l.source).join('\n')
  ) {
    return completeTranslation(els.originalEditor.value, true);
  }
  const ctx = beginJob(stream ? 'camera' : 'photo');
  ctx.recovering = true;
  $('recover').disabled = true;
  try {
    await engine.prepareTranslation({
      ...ctx,
      install: true,
      report: (message) => {
        if (!ctx.signal.aborted) $('readingMeta').textContent = message;
      }
    });
    ctx.signal.throwIfAborted();
    const translated = await translatedItems(items, ctx);
    ctx.signal.throwIfAborted();
    onlySource = false;
    if (readingDoc) {
      readingDoc.pairs = translated;
      readingDoc.engine = currentEngine;
    }
    setCurrentFromItems(translated);
    if (previewMode && imageSize) {
      renderOverlay(translated, imageSize.width, imageSize.height);
      if (translated.length > 9 || translated.some((i) => i.review?.includes('표지판'))) {
        $('sourceMasks').hidden = els.overlayLayer.hidden = true;
        $('overlayToggle').textContent = '번역 보기';
        $('overlayToggle').setAttribute('aria-pressed', 'false');
      }
    }
    if (!els.resultCard.hidden) renderResult();
    controls();
    setLiveStatus('번역 완료 · ' + translated.length + '문장');
  } catch (e) {
    if (ctx.signal.aborted) return;
    log('번역 재시도 · ' + errorText(e));
    $('readingMeta').textContent = '원문 유지 · ' + errorText(e);
    setLiveStatus('번역 실패 · 원문 유지', 'error');
  } finally {
    ctx.recovering = false;
    $('recover').disabled = false;
    if (scanning(ctx)) scheduleLiveScan();
  }
};
let refineAfterInstall = null;
setupPack($, log, (writing) => {
  if (
    refineAfterInstall &&
    currentImageBlob === refineAfterInstall.blob &&
    writing === refineAfterInstall.writing &&
    !els.toolsCard.hidden
  ) {
    els.toolsCard.hidden = true;
    void processImage(currentImageBlob, false, fullPhoto, writing ? 'writing' : true);
  }
  refineAfterInstall = null;
});
$('precisionButton').onclick = () => usePack(false);
$('writingButton').onclick = () => usePack(true);
async function usePack(writing) {
  interruptPhoto();
  const input = currentImageBlob;
  if (!input) return;
  if (await installed(writing).catch(() => false)) {
    if (input === currentImageBlob) void processImage(input, false, fullPhoto, writing ? 'writing' : true);
  } else {
    if (input !== currentImageBlob) return;
    refineAfterInstall = { blob: input, writing };
    els.toolsButton.click();
    $(writing ? 'writingPack' : 'packButton').focus();
  }
}

// Neither the assistant nor its model runs in the camera/translation path.
const aiDialog = $('aiDialog');
let assistantSession;
$('aiClose').onclick = () => aiDialog.close();
$('askDocument').onclick = () => openAssistant(true);
$('freeChat').onclick = () => openAssistant(false);
async function openAssistant(withDocument) {
  if (aiDialog.open) return;
  releaseLiveReader(activeJob);
  assistantSession?.abort();
  const controller = new AbortController();
  assistantSession = controller;
  const tracks = stream?.getVideoTracks().filter((t) => t.enabled) || [];
  for (const track of tracks) track.enabled = false;
  const pairs = withDocument ? currentPairs : [];
  const selected = withDocument ? selectedIndex : -1;
  clearTimeout(liveTimer);
  $('aiTabs').hidden = !withDocument;
  $('aiInstall').hidden = $('aiRemove').hidden = true;
  $('aiPrompt').disabled = $('aiSend').disabled = true;
  $('aiState').textContent = '기기 내 AI 준비 중…';
  aiDialog.showModal();
  aiDialog.addEventListener('close', () => controller.abort(), { once: true });
  controller.signal.addEventListener(
    'abort',
    () => {
      for (const track of tracks) if (track.readyState === 'live') track.enabled = true;
      scheduleLiveScan(200);
    },
    { once: true }
  );
  try {
    const { open } = await import('./ai/assistant.js');
    if (!controller.signal.aborted && aiDialog.open)
      open(
        pairs,
        selected,
        (index) => {
          aiDialog.close();
          if (currentPairs === pairs) selectPair(index, true);
        },
        controller.signal,
        direction === 'en-ko' && engine.translator
          ? (lines, signal) => engine.translator.run(lines, signal)
          : null
      );
  } catch {
    $('aiState').textContent = 'AI 화면을 열지 못했어요. 연결 후 앱을 새로 열어 주세요.';
  }
}
$('closeResultButton').onclick = closeReader;
$('tryDetail').onclick = () => {
  $('tryDetail').hidden = true;
  els.toolsButton.click();
  $('packButton').focus();
};
els.toolsButton.onclick = () => {
  releaseLiveReader(activeJob);
  els.toolsCard.hidden = false;
  els.historyCard.hidden = true;
};
$('labLink').onclick = (event) => {
  if (
    (currentImageBlob || currentPairs.length || [...documents.values()].some((d) => d.pairs.length)) &&
    !confirm('실험 화면으로 이동하면 저장하지 않은 사진과 번역문은 사라져요. 이동할까요?')
  ) {
    event.preventDefault();
  }
};
$('closeToolsButton').onclick = () => {
  refineAfterInstall = null;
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
window.addEventListener('pagehide', () => {
  assistantSession?.abort();
  stopCamera();
  engine.dispose();
  documents.clear();
  els.textInput.value = '';
  els.historyList.replaceChildren();
  $('historyCard').hidden = $('toolsCard').hidden = true;
  document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) startCamera();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(liveTimer);
    releaseLiveReader(activeJob);
  } else scheduleLiveScan(200);
});
window.addEventListener('resize', () => {
  if (liveItems.length && imageSize) renderOverlay(liveItems, imageSize.width, imageSize.height);
  scheduleLiveScan(150);
});

installExports({ fileStamp, downloadBlob, saveHistory }, () => ({
  direction,
  original: currentOriginal,
  translation: currentTranslation,
  photo: currentImageBlob,
  changes: currentPairs.filter((p) => p.correction).map((p) => p.original + ' → ' + p.source)
}));

function fileStamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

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
    // A request may succeed before its transaction actually commits.
    tx.oncomplete = () => {
      db.close();
      resolve(request.result);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('기록 저장을 완료하지 못했어요.'));
    };
  });
}
async function saveHistory() {
  const item = {
    id: readingDoc?.id || crypto.randomUUID(),
    createdAt: Date.now(),
    direction,
    original: currentOriginal,
    translation: currentTranslation,
    engine: currentEngine,
    pairs: currentPairs.map(({ source, target, paragraph, section, original, correction, review }) => ({
      source,
      target,
      paragraph,
      section,
      original,
      correction,
      review
    }))
  };
  await dbAction('readwrite', (store) => store.put(item));
}
async function renderHistory() {
  const items = (await dbAction('readonly', (store) => store.getAll())).sort(
    (a, b) => b.createdAt - a.createdAt
  );
  $('deleteHistoryButton').hidden = $('exportHistoryButton').hidden = !items.length;
  els.historyList.replaceChildren(
    ...(items.length
      ? items.map((item) => {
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
            currentPairs = item.pairs || makePairs(currentOriginal, currentTranslation);
            clearOverlay();
            syncResultButton();
            openReader();
            els.historyCard.hidden = true;
          });
          return button;
        })
      : [Object.assign(document.createElement('p'), { textContent: '아직 기록이 없어요.' })])
  );
}
$('historyButton').addEventListener('click', async () => {
  els.historyCard.hidden = false;
  els.toolsCard.hidden = true;
  try {
    await renderHistory();
  } catch (e) {
    els.historyList.textContent = '기록 열기 실패 · ' + errorText(e);
  }
});
$('closeHistoryButton').addEventListener('click', () => {
  els.historyCard.hidden = true;
  window.scrollTo(0, 0);
  scheduleLiveScan();
});
$('deleteHistoryButton').onclick = async () => {
  if (!confirm('이 브라우저에 저장된 카메라 번역 기록을 모두 삭제할까요? 삭제하면 복구할 수 없어요.')) return;
  try {
    await dbAction('readwrite', (store) => store.clear());
    await renderHistory();
  } catch (e) {
    els.historyList.textContent = '기록 삭제 실패 · ' + errorText(e);
  }
};
$('exportHistoryButton').addEventListener('click', async () => {
  const items = await dbAction('readonly', (store) => store.getAll());
  downloadBlob(
    new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }),
    `translation-history-${fileStamp()}.json`
  );
});

els.prepareButton.onclick = async () => {
  const original = currentImageBlob;
  const hadStream = Boolean(stream);
  if (rawResult()) {
    openReader();
    $('recover').click();
    return;
  }
  const ctx = beginJob('offline');
  waiting('오프라인 준비 중');
  try {
    await prepare(ctx);
    ctx.signal.throwIfAborted();
    navigator.storage?.persist?.().catch((e) => log(errorText(e)));
    if (!navigator.serviceWorker) throw new Error('이 브라우저는 앱 캐시를 지원하지 않아요.');
    await bounded(shellReady, 45000, '앱 캐시 설치', ctx.signal);
    if (stats.sw !== '설치됨') throw Error('앱 설치에 실패했어요. 온라인에서 다시 열어 주세요.');
    if (!engine.translator.persisted || !engine.ocrPersisted)
      throw new Error('저장 공간을 확인해 주세요. 번역 모델을 저장하지 못했어요.');
    ctx.signal.throwIfAborted();
    ready();
    if (!hadStream && !original)
      idle('오프라인 준비 완료', '현재 번역 방향의 모델을 준비했어요.', startCamera);
    setProgress(
      '오프라인 준비 완료 · ' + els.sourceLabel.textContent + ' → ' + els.targetLabel.textContent,
      1
    );
    scheduleLiveScan(2000);
  } catch (e) {
    if (ctx.signal.aborted) return;
    if (hadStream || original) {
      ready();
      log('오프라인 준비 실패 · ' + errorText(e));
      setLiveStatus('오프라인 준비 실패 · 진단 확인', 'error');
      scheduleLiveScan(2500);
    } else fail(ctx, '오프라인 준비 실패', e, () => els.prepareButton.click());
  }
};
window.addEventListener('paste', (event) => {
  const image = [...event.clipboardData.files].find((file) => file.type.startsWith('image/'));
  if (image && !$('aiDialog').open && els.resultCard.hidden && !$('exportCard').open) processImage(image);
});
window.addEventListener('unhandledrejection', (event) => {
  const text = errorText(event.reason);
  log(text);
  setLiveStatus('작업 오류 · 진단을 확인해 주세요', 'error');
});
let shellReady;
if ('serviceWorker' in navigator) {
  // First install also fires controllerchange. Don't interrupt a first-use
  // model download or the browser's camera permission prompt with a reload.
  let controlled = navigator.serviceWorker.controller?.scriptURL === new URL('./sw.js', location.href).href;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled && !reloading) {
      if (
        $('aiDialog').open ||
        currentImageBlob ||
        currentPairs.length ||
        [...documents.values()].some((doc) => doc.pairs.length)
      ) {
        log('업데이트 설치 완료 · 다음에 열 때 새 버전을 사용해요.');
      } else {
        reloading = true;
        location.reload();
      }
    }
    controlled = true;
  });
  shellReady = navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then(async (reg) => {
      if (reg.active?.state === 'activated') return;
      const worker = reg.installing || reg.waiting || reg.active;
      if (!worker) throw Error('앱 캐시를 설치할 수 없어요');
      await new Promise((resolve, reject) => {
        worker.onstatechange = () => {
          if (worker.state === 'activated') resolve();
          if (worker.state === 'redundant') reject(Error('앱 파일 설치 중단'));
        };
      });
    })
    .then(() => {
      stats.sw = '설치됨';
      showDiagnostics();
    })
    .catch((e) => {
      stats.sw = '설치 실패';
      log('앱 캐시 설치 실패 · ' + errorText(e));
    });
} else stats.sw = '지원 안 됨';
startCamera();
