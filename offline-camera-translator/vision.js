// Coordinates are fractions of the complete displayed image, including for
// a crop recognized at a higher resolution.
function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('이미지 변환에 실패했어요.'));
  }, type, .95));
}

export async function imageToCanvas(blob, maxSide = 2800) {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = canvasOf(bitmap.width * scale, bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally { bitmap.close(); }
}

export function videoCrop(video, frame) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) throw new Error('카메라 영상이 아직 도착하지 않았어요.');
  const aspect = frame.clientWidth / frame.clientHeight;
  const width = Math.min(vw, vh * aspect);
  const height = Math.min(vh, vw / aspect);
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
  const w = canvas.width * rect.w, h = canvas.height * rect.h;
  const scale = Math.min(2.8, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  const out = canvasOf(w * scale, h * scale);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  if (contrast) ctx.filter = 'grayscale(1) contrast(1.32)';
  ctx.drawImage(canvas, rect.x * canvas.width, rect.y * canvas.height, w, h, 0, 0, out.width, out.height);
  return out;
}

function normalize(data, canvas, rect) {
  const blocks = (data.blocks || []).flatMap(block =>
    (block.paragraphs || []).flatMap(p => p.lines || []));
  const lines = blocks.length ? blocks : (data.text || '').split(/\n+/).map(text => ({
    text, confidence: data.confidence ?? 50
  }));
  return lines.map(({ text, confidence = 0, bbox: b }) => ({
    source: text.replace(/\s+/g, ' ').trim(), confidence: Number(confidence),
    bbox: b ? {
      x0: rect.x + rect.w * b.x0 / canvas.width, y0: rect.y + rect.h * b.y0 / canvas.height,
      x1: rect.x + rect.w * b.x1 / canvas.width, y1: rect.y + rect.h * b.y1 / canvas.height
    } : null
  })).filter(line => {
    const chars = line.source.match(/[A-Za-z가-힣]/g)?.length || 0;
    return chars > 0 && line.confidence >= (chars === 1 ? 65 : 25);
  }).slice(0, 60);
}

// Prefer an intact line over a fragment on the other side of a tile boundary.
function merge(found, additions) {
  for (const line of additions) {
    const a = line.bbox;
    const index = found.findIndex(other => {
      const b = other.bbox;
      if (!a || !b) return other.source === line.source;
      const dx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const dy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      return dx > .55 * Math.min(a.x1 - a.x0, b.x1 - b.x0)
        && dy > .5 * Math.min(a.y1 - a.y0, b.y1 - b.y0);
    });
    if (index < 0) found.push(line);
    else if (line.confidence > found[index].confidence + 8 &&
        line.source.length >= found[index].source.length * .85) found[index] = line;
  }
}

function readingOrder(lines) {
  return lines.sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0)
    || (a.bbox?.x0 ?? 0) - (b.bbox?.x0 ?? 0)).slice(0, 60);
}

async function read(engine, canvas, rect, mode, ctx) {
  ctx.signal.throwIfAborted();
  const started = performance.now();
  const data = await engine.recognize(canvas, mode, ctx.signal);
  ctx.signal.throwIfAborted();
  const lines = normalize(data, canvas, rect);
  ctx.record(data, lines, canvas, Math.round(performance.now() - started));
  return lines;
}

// A live tick never waits for a sweep of six tiles. Rotate one enlarged strip
// on misses. It spans the width of a portrait view so words stay together.
const strips = [.28, 0, .56].map(y => ({ x: 0, y, w: 1, h: .44 }));

export async function scanLive(engine, canvas, misses, ctx, tiny = false) {
  const sparse = engine.lang === 'kor' ? 6 : 11;
  const frame = tiny
    ? enlarged(canvas, FULL, 2240, 2400000, true)
    : enlarged(canvas, FULL, 1660, 1450000, misses % 2 === 1);
  const alternate = sparse === 6 ? 11 : 6;
  const lines = await read(engine, frame, FULL, misses % 3 === 2 ? alternate : sparse, ctx);
  if (lines.length) return lines;
  const rect = strips[misses % strips.length];
  const tile = enlarged(canvas, rect, 1640, 1500000, true);
  return read(engine, tile, rect, 6, ctx);
}

export async function scanPhoto(engine, canvas, ctx) {
  const first = engine.lang === 'kor' ? 6 : 11;
  ctx.report('사진 속 글자를 읽는 중…');
  const frame = enlarged(canvas, FULL, 2500, 3400000, false);
  const found = await read(engine, frame, FULL, first, ctx);
  const small = found.some(line => line.bbox && (line.bbox.y1 - line.bbox.y0) * frame.height < 18);
  if (found.length >= 4 && !small && found.every(line => line.confidence >= 60)) return readingOrder(found);

  ctx.report('대비를 높여 다시 읽는 중…');
  merge(found, await read(engine, enlarged(canvas, FULL, 2600, 3600000, true), FULL, first === 6 ? 11 : 6, ctx));
  if (found.length >= 3 && !small) return readingOrder(found);

  const rects = canvas.width > canvas.height * .9
    ? [.18, 0, .36].map(x => ({ x, y: 0, w: .64, h: 1 }))
    : strips;
  for (const [i, rect] of rects.entries()) {
    ctx.report(`작은 글자 확대 인식 · ${i + 1}/${rects.length}`);
    const tile = enlarged(canvas, rect, 2000, 2400000, true);
    const lines = await read(engine, tile, rect, 6, ctx);
    merge(found, lines.filter(({ bbox: b }) => b
      && (!rect.x || b.x0 > rect.x + .006) && (rect.x + rect.w >= .999 || b.x1 < rect.x + rect.w - .006)
      && (!rect.y || b.y0 > rect.y + .006) && (rect.y + rect.h >= .999 || b.y1 < rect.y + rect.h - .006)));
  }
  return readingOrder(found);
}
