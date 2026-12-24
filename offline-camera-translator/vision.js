import { pageView, enhance } from './page.js';
import { compatible, isValue, proofread } from './correction.js';

// Coordinates are fractions of the complete displayed image, including for
// a crop recognized at a higher resolution.
function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('이미지 변환에 실패했어요.'));
      },
      type,
      0.95
    )
  );
}

export async function imageToCanvas(blob, maxSide = 3000, crop) {
  const bitmap = await createImageBitmap(blob);
  try {
    const { x, y, width, height } = crop
      ? crop(bitmap.width, bitmap.height)
      : { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const canvas = canvasOf(width * scale, height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    bitmap.close();
  }
}

export function videoCrop(video, frame) {
  const vw = video.videoWidth,
    vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) throw new Error('카메라 영상이 아직 도착하지 않았어요.');
  const aspect = frame.clientWidth / frame.clientHeight;
  const zoom = Number(video.dataset?.cropZoom) || 1;
  const width = Math.min(vw, vh * aspect) / zoom;
  const height = Math.min(vh, vw / aspect) / zoom;
  return { x: (vw - width) / 2, y: (vh - height) / 2, width, height };
}

export function visibleVideoCanvas(video, frame, maxSide = 2800) {
  const { x, y, width, height } = videoCrop(video, frame);
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = canvasOf(width * scale, height * scale);
  canvas.getContext('2d').drawImage(video, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const FULL = { x: 0, y: 0, w: 1, h: 1 };

function enlarged(canvas, rect, maxSide, maxPixels, contrast) {
  const w = canvas.width * rect.w,
    h = canvas.height * rect.h;
  const scale = Math.min(2.8, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  const out = canvasOf(w * scale, h * scale);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  if (contrast) ctx.filter = 'grayscale(1) contrast(1.32)';
  ctx.drawImage(canvas, rect.x * canvas.width, rect.y * canvas.height, w, h, 0, 0, out.width, out.height);
  return out;
}

export function normalize(data, canvas, rect = FULL) {
  const blocks = (data.blocks || []).flatMap((block) =>
    (block.paragraphs || []).flatMap((p) => p.lines || [])
  );
  const lines = blocks.length
    ? blocks
    : (data.text || '').split(/\n+/).map((text) => ({
        text,
        confidence: data.confidence ?? 50
      }));
  return lines
    .map(({ text, confidence = 0, bbox: b, words }) => ({
      scores: (words || []).map((word) => ({ text: word.text.trim(), confidence: Number(word.confidence) })),
      source: text.replace(/\s+/g, ' ').trim(),
      confidence: Number(confidence),
      bbox: b
        ? {
            x0: rect.x + (rect.w * b.x0) / canvas.width,
            y0: rect.y + (rect.h * b.y0) / canvas.height,
            x1: rect.x + (rect.w * b.x1) / canvas.width,
            y1: rect.y + (rect.h * b.y1) / canvas.height
          }
        : null
    }))
    .filter((line) => {
      const chars = line.source.match(/[A-Za-z가-힣]/g)?.length || 0;
      if (!chars && isValue(line.source)) return line.confidence >= (/^\d$/.test(line.source) ? 60 : 25);
      return chars > 0 && line.confidence >= (chars === 1 ? 65 : 25);
    })
    .slice(0, 60);
}

// Prefer an intact line over a fragment on the other side of a tile boundary.
function merge(found, additions) {
  for (const line of additions) {
    const a = line.bbox;
    const index = found.findIndex((other) => {
      const b = other.bbox;
      if (!a || !b) return other.source === line.source;
      const dx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const dy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      return dx > 0.55 * Math.min(a.x1 - a.x0, b.x1 - b.x0) && dy > 0.5 * Math.min(a.y1 - a.y0, b.y1 - b.y0);
    });
    if (index < 0) found.push(line);
    else reconcile(found[index], line);
  }
}

function readingOrder(lines) {
  return lines
    .sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0) || (a.bbox?.x0 ?? 0) - (b.bbox?.x0 ?? 0))
    .slice(0, 60);
}

// A wrong language can repeatedly produce the same few low-scoring
// fragments. Inspect the full reading before treating repetition as evidence.
export function suspectReading(raw, lines, lang) {
  const text = raw.trim().normalize('NFKC');
  const letters = lang === 'eng' ? /[a-z]/gi : /[가-힣]/g;
  if (!text || text.replace(/\s/g, '').length < 3) return false;
  if (!lines.length) return true;
  if (lines.some((l) => isValue(l.source) && l.confidence >= 55) && isValue(text)) return false;
  if (lines.some((l) => l.confidence >= 60 && (l.source.match(letters)?.length || 0) >= 1)) return false;
  const compact = text.replace(/\s/g, '');
  const words = lang === 'eng' ? /[a-z]{3,}/i : /[가-힣]{2,}/;
  const retained = lines.reduce((n, l) => n + l.source.replace(/\s/g, '').length, 0);
  const fragments = text.split(/\n+/).filter((t) => t.trim()).length;
  const unusual = /[\\|+=\[\]{}×<>ㄱ-ㅎㅏ-ㅣ]/.test(text);
  return (
    (fragments >= 2 && retained < compact.length * 0.48) ||
    (fragments >= 3 && unusual && lines.every((l) => l.confidence < 55)) ||
    (unusual && !lines.some((l) => words.test(l.source))) ||
    ((compact.match(letters)?.length || 0) < compact.length * 0.45 && unusual)
  );
}

async function read(engine, canvas, rect, mode, ctx) {
  ctx.signal.throwIfAborted();
  const started = performance.now();
  const data = await engine.recognize(canvas, mode, ctx.signal);
  ctx.signal.throwIfAborted();
  let lines = normalize(data, canvas, rect);
  if (suspectReading(data.text || '', lines, engine.lang)) {
    ctx.suspect = true;
    lines = [];
  }
  if (lines.length === 60) ctx.truncated = true;
  ctx.record(data, lines, canvas, Math.round(performance.now() - started));
  return lines;
}

// A live tick never waits for a sweep of six tiles. Rotate one enlarged strip
// on misses. It spans the width of a portrait view so words stay together.
const strips = [0.28, 0, 0.56].map((y) => ({ x: 0, y, w: 1, h: 0.44 }));

function quality(lines) {
  if (!lines.length) return 0;
  const chars = lines.reduce((sum, l) => sum + l.source.length, 0);
  const mean = lines.reduce((sum, l) => sum + l.source.length * l.confidence, 0) / Math.max(1, chars);
  return mean * Math.min(1, 0.55 + chars / 60);
}

// Confidence sometimes rises when sparse mode drops difficult words or
// breaks one reliable line into unrelated fragments. Preserve those anchors.
export function coversStrongLines(first, next) {
  const key = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const text = key(next.map((line) => line.source).join(' '));
  return first.every((line) => {
    if (line.confidence < 85) return true;
    if (isValue(line.source)) return next.some((n) => n.source === line.source);
    return text.includes(key(line.source));
  });
}

function smallPrint(lines, frame) {
  const heights = lines
    .filter((l) => l.bbox)
    .map((l) => (l.bbox.y1 - l.bbox.y0) * frame.height)
    .sort((a, b) => a - b);
  return heights.length && heights[Math.floor(heights.length / 3)] < 16;
}

function preparePage(canvas, ctx) {
  const view = pageView(canvas);
  ctx.page?.(view);
  return view;
}

export async function scanLive(engine, canvas, misses, ctx, tiny = false) {
  ctx.truncated = ctx.suspect = false;
  const page = preparePage(canvas, ctx);
  const image = page.image;
  const sparse = engine.lang === 'kor' || page.block ? 6 : 11;
  const alternate = sparse === 6 ? 11 : 6;
  const mode = misses % 3 === 2 ? alternate : sparse;
  const frame = tiny
    ? enlarged(image, FULL, 2320, 2500000, false)
    : enlarged(image, FULL, 1660, 1450000, misses % 2 === 1);
  let lines = await read(engine, frame, FULL, mode, ctx);
  const small = smallPrint(lines, frame);
  // Resolve a weak first read on the SAME frame before the document sees it.
  // Otherwise a better pass can look like a new page and duplicate the text.
  if (lines.length && ((!tiny && small) || quality(lines) < 68)) {
    ctx.refining?.();
    const detail = enlarged(image, FULL, 2400, 2600000, false);
    if (!small || tiny) enhance(detail);
    const retry = await read(engine, detail, FULL, mode === 6 ? 11 : 6, ctx);
    if (
      quality(retry) > quality(lines) &&
      retry.length >= lines.length * 0.5 &&
      coversStrongLines(lines, retry)
    )
      lines = retry;
  }
  if (!lines.length && !(ctx.suspect && !misses)) {
    const rect = strips[misses % strips.length];
    const tile = enlarged(image, rect, 1640, 1500000, true);
    lines = await read(engine, tile, rect, 6, ctx);
  }
  return page.restore(lines);
}

async function photoLines(engine, canvas, ctx, block) {
  const first = engine.lang === 'kor' || block ? 6 : 11;
  ctx.report('사진 속 글자를 읽는 중…');
  const frame = enlarged(canvas, FULL, 2500, 3400000, false);
  const found = await read(engine, frame, FULL, first, ctx);
  const small = found.some((line) => line.bbox && (line.bbox.y1 - line.bbox.y0) * frame.height < 18);
  if (found.length && !small && found.every((line) => line.confidence >= 75)) return readingOrder(found);

  ctx.report('대비를 높여 다시 읽는 중…');
  const second = enhance(enlarged(canvas, FULL, 2600, 3600000, false));
  const alternate = await read(engine, second, FULL, first === 6 ? 11 : 6, ctx);
  if (
    quality(alternate) > quality(found) + 6 &&
    alternate.length >= found.length * 0.8 &&
    coversStrongLines(found, alternate)
  ) {
    found.splice(0, found.length, ...alternate);
  } else if (!found.length || quality(alternate) >= quality(found) - 12) merge(found, alternate);
  if (found.length && !small) return readingOrder(found);

  const rects =
    canvas.width > canvas.height * 0.9 ? [0.18, 0, 0.36].map((x) => ({ x, y: 0, w: 0.64, h: 1 })) : strips;
  for (const [i, rect] of rects.entries()) {
    ctx.report(`작은 글자 확대 인식 · ${i + 1}/${rects.length}`);
    const tile = enlarged(canvas, rect, 2000, 2400000, true);
    const lines = await read(engine, tile, rect, 6, ctx);
    merge(
      found,
      lines.filter(
        ({ bbox: b }) =>
          b &&
          (!rect.x || b.x0 > rect.x + 0.006) &&
          (rect.x + rect.w >= 0.999 || b.x1 < rect.x + rect.w - 0.006) &&
          (!rect.y || b.y0 > rect.y + 0.006) &&
          (rect.y + rect.h >= 0.999 || b.y1 < rect.y + rect.h - 0.006)
      )
    );
  }
  return readingOrder(found);
}

function reconcile(current, candidate) {
  if (!compatible(current.source, candidate.source)) {
    current.review = '다시 읽은 내용이 달라요';
    return;
  }
  if (
    candidate.confidence <= current.confidence + 8 ||
    candidate.source.length < current.source.length * 0.85
  )
    return;
  const original = current.original || current.source;
  Object.assign(current, candidate, { original });
}

export async function scanPhoto(engine, input, ctx) {
  const page = preparePage(input, ctx);
  const canvas = page.image;
  const lines = await photoLines(engine, canvas, ctx, page.block);
  const uncertain = lines
    .filter(
      (l) =>
        l.bbox &&
        (l.confidence < 65 ||
          l.scores.some((w) => w.confidence < 55) ||
          /철자|다시 읽은|숫자와 글자/.test(proofread(l, engine.lang).review))
    )
    .sort((a, b) => a.confidence - b.confidence)
    .slice(0, 2);
  if (uncertain.length) ctx.report('흐린 부분을 확대해 확인 중…');
  for (const line of uncertain) {
    const { x0, y0, x1, y1 } = line.bbox;
    const pad = (y1 - y0) * 0.36;
    const x = Math.max(0, x0 - 0.016),
      y = Math.max(0, y0 - pad);
    const rect = { x, y, w: Math.min(1, x1 + 0.016) - x, h: Math.min(1, y1 + pad) - y };
    const crop = enlarged(canvas, rect, 1680, 440000, true);
    // Read a single printed line. Keep the full-page coordinates for the overlay.
    const pass = await read(engine, crop, rect, 7, ctx);
    if (pass.length !== 1) continue;
    const other = pass[0];
    if (other.source.length > 1.16 * line.source.length + 1) continue;
    reconcile(line, { ...other, bbox: line.bbox });
  }
  return page.restore(lines);
}

// Sample the visible region cheaply before encoding a full OCR input. Allow
// one confirmation immediately and periodically sample again for focus changes.
export function frameChanged(video, frame, ctx) {
  const { x, y, width, height } = videoCrop(video, frame);
  const w = 128,
    h = 192;
  const state = (ctx.motion ??= {
    brush: canvasOf(w, h).getContext('2d', { willReadFrequently: true }),
    stable: 0,
    last: 0
  });
  state.brush.drawImage(video, x, y, width, height, 0, 0, w, h);
  const image = state.brush.getImageData(0, 0, w, h).data;
  let changed = 0;
  if (state.prev) {
    for (let i = 1; i < image.length && changed < 8; i += 4) {
      if (Math.abs(image[i] - state.prev[i]) > 24) changed++;
    }
  }
  if (!state.prev || changed >= 8) state.stable = 0;
  else if (++state.stable >= 2 && performance.now() - state.last < (ctx.confirm ? 850 : 3400)) return false;
  state.prev = image;
  state.last = performance.now();
  return true;
}
