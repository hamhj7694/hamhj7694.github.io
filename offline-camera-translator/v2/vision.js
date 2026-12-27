import { inspectLayout, pagePlan, paperView } from './paper.js';
import { shadowCandidate } from './lighting.js';
import { pageView, enhance } from '../page.js';
import { compatible, isValue, proofread, protectedParts } from '../correction.js';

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
  const blocks = (data.blocks || []).flatMap((block, group) =>
    (block.paragraphs || []).flatMap((p) => (p.lines || []).map((line) => ({ ...line, group })))
  );
  const lines = blocks.length
    ? blocks
    : (data.text || '').split(/\n+/).map((text) => ({
        text,
        confidence: data.confidence ?? 50
      }));
  return lines
    .map(({ text, confidence = 0, bbox: b, words, group }) => ({
      group,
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
  const data =
    ctx.kind === 'photo'
      ? await engine.recognize(canvas, mode, ctx.signal, false, 14000)
      : await engine.recognize(canvas, mode, ctx.signal);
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

// Alternating strokes in a patterned background can resemble a serial number.
// Suppress only groups made entirely of low-confidence, repetitive strokes.
export function rejectPatternNoise(lines, light) {
  if (!light || light.low >= 85 || light.high <= 165 || !lines.length) return lines;
  const noise = lines.every(
    (l) => l.confidence < 60 && /^(?:[01Il|! ]{3,}|([A-Za-z0-9])\1{2,})$/.test(l.source)
  );
  return noise ? [] : lines;
}

function preparePage(canvas, ctx) {
  const { image, stats } = shadowCandidate(canvas, enhance);
  ctx.light = stats;
  const view = pageView(image);
  ctx.page?.(view);
  return view;
}

// Text that was visible earlier may still be useful in the accumulated
// document. Do not promote weak fragments from a moving view.
export function movingLines(lines) {
  return lines.filter(({ source, confidence, scores = [], bbox }) => {
    // Motion plus a clipped word at an edge is not a reliable anchor.
    if (bbox && (bbox.x0 < 0.005 || bbox.x1 > 0.995 || bbox.y0 < 0.004 || bbox.y1 > 0.996)) return false;
    if (/^[a-z] | [a-z]$/i.test(source) && source.length < 10) return false;
    if (confidence < 82 || scores.some((w) => w.confidence < 60)) return false;
    if (!/[a-z]{4}|[가-힣]{2}/i.test(source) && !/^[A-Z]{3}$/.test(source)) return false;
    if (/([a-z])\1{3}|[|{}\[\]<>]/i.test(source)) return false;
    const compact = source.replace(/\s/g, '');
    return (compact.match(/[a-z가-힣0-9]/gi)?.length || 0) >= compact.length * 0.75;
  });
}

// Unrelated frames can contain a repeated stand-alone heading. Reuse
// its earlier reading without collapsing case-sensitive codes or amounts.
// Longer passages still go to ScanDocument for sequence alignment.
export function novelLabels(lines, sections) {
  if (!sections.length) return lines;
  const key = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const label = (s) => !protectedParts(s) && /^[a-z가-힣]{4,}(?: :)?(?: [a-z가-힣]{2,})?$/i.test(s);
  const known = new Set();
  for (const section of sections) for (const { source } of section) if (label(source)) known.add(key(source));
  return lines.filter((l) => !label(l.source) || !known.has(key(l.source)));
}

export async function scanLive(engine, canvas, misses, ctx, tiny = false, changed = () => false) {
  ctx.truncated = ctx.suspect = false;
  const page = preparePage(canvas, ctx);
  const image = page.image;
  const sparse = engine.lang === 'kor' || page.block ? 6 : 11;
  const alternate = sparse === 6 ? 11 : 6;
  const mode = misses % 3 === 2 ? alternate : sparse;
  const frame = ctx.motion?.moving
    ? enlarged(image, FULL, 1360, 1050000, false)
    : tiny
      ? enlarged(image, FULL, 2320, 2500000, false)
      : enlarged(image, FULL, 1660, 1450000, misses % 2 === 1);
  let lines = await read(engine, frame, FULL, mode, ctx);
  if (changed()) return page.restore(lines);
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
  if (!changed() && !lines.length && !(ctx.suspect && !misses)) {
    const rect = strips[misses % strips.length];
    const tile = enlarged(image, rect, 1640, 1500000, true);
    lines = await read(engine, tile, rect, 6, ctx);
  }
  return page.restore(rejectPatternNoise(lines, ctx.light));
}

// Leaves, window frames and paving produce many isolated low-score boxes.
// A few good words should survive, but the fragments must not win by count.
export function fragmented(lines) {
  return lines.length >= 5 && lines.filter((l) => l.confidence < 65).length >= lines.length * 0.55;
}

export function sceneText(lines) {
  if (!fragmented(lines)) return lines;
  return lines.filter(
    (l) => l.confidence >= 72 && (/[a-z]{3}|[가-힣]{2}/i.test(l.source) || isValue(l.source))
  );
}

async function photoLines(engine, canvas, ctx, block) {
  const first = engine.lang === 'kor' || block ? 6 : 11;
  ctx.report('사진 속 글자를 읽는 중…');
  const frame = enlarged(canvas, FULL, 2500, 3400000, false);
  const found = await read(engine, frame, FULL, first, ctx);
  if (
    ctx.hasDetail &&
    (fragmented(found) ||
      found.length === 60 ||
      (found.length >= 12 && found.filter((l) => l.confidence < 70).length >= 3))
  ) {
    ctx.fastDetail = true;
    return readingOrder(found);
  }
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
  if ((found.length && !small) || fragmented(found)) return readingOrder(found);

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

async function scanPrint(engine, input, ctx, plan) {
  const page = paperView(input, plan.angle, plan.strip ? 1940 : 1800);
  ctx.page?.(page);
  ctx.print = plan;
  ctx.signal.throwIfAborted();
  ctx.report(
    plan.strip
      ? '선택한 글줄을 읽는 중…'
      : plan.news
        ? '지면의 단과 제목을 찾는 중…'
        : '기울기를 맞추고 본문을 읽는 중…'
  );
  if (ctx.hasDetail && ((plan.angle === 90 && !plan.strip) || (plan.columns && !plan.slanted))) {
    ctx.packFirst = true;
    ctx.fastDetail = true;
    return [];
  }
  const mode = plan.strip ? 6 : 3;
  let found = await read(engine, page.image, FULL, mode, ctx);
  if (plan.strip && !found.length) {
    const retry = enhance(enlarged(page.image, FULL, 1550, 780000, false));
    found = await read(engine, retry, FULL, 7, ctx);
  }
  const strong = found.filter((l) => l.confidence >= 75 && /[a-z]{3}/i.test(l.source));
  ctx.printOK = strong.length >= Math.max(1, found.length * 0.62);
  if (ctx.hasDetail && !ctx.printOK) ctx.fastDetail = true;
  if (plan.news || found.length === 60) ctx.truncated = true;
  return page.restore(found);
}

// Re-check at most two questionable labels against the original pixels.
// Do not replace any text with a guess from a second, possibly tilted crop.
export async function checkSceneRows(engine, input, lines, ctx, log) {
  const weak = lines.filter((l) => l.confidence < 90);
  for (const line of lines) {
    if (/\d/.test(line.source) && !isValue(line.source)) line.review ||= '숫자와 시간은 원본과 대조해 주세요';
    if (line.confidence < 90) line.review ||= '흐린 부분은 원본과 대조해 주세요';
  }
  if (!weak.length) return 0;
  ctx.report('흐린 글자만 확대해 대조하는 중…');
  let checked = 0;
  for (const line of weak.slice(0, 2)) {
    const { x0, x1, y0, y1 } = line.bbox;
    const x = Math.max(0, x0 - 0.01),
      y = Math.max(0, y0 - 0.01);
    const rect = { x, y, w: Math.min(1, x1 + 0.01) - x, h: Math.min(1, y1 + 0.01) - y };
    const crop = enlarged(input, rect, 1120, 225000, true);
    try {
      const data = await engine.recognize(crop, 7, ctx.signal, false, 3500);
      ctx.signal.throwIfAborted();
      const alternative = data.text?.trim().replace(/\s+/g, ' ');
      if (alternative) {
        checked++;
        if (alternative !== line.source) {
          line.review = '두 판독이 달라요 · 원본과 대조해 주세요';
          if (data.confidence >= 80 && isValue(alternative) === isValue(line.source))
            line.review += ' (추가 판독 ' + alternative.slice(0, 64) + ')';
        } else if (!/\d/.test(line.source) && data.confidence >= 85) {
          line.review = '';
        }
      }
    } catch (err) {
      ctx.signal.throwIfAborted();
      log('부분 확인 실패 · ' + err.message);
      break;
    }
  }
  return checked;
}

// Most of the pixels of an outdoor photo may be foliage, pavement or sky.
// A dense page, a tight selection and an explicit full-size pass retain the
// original document pipeline. This shortcut uses installed weights only.
export function preferScene(layout, ctx) {
  return Boolean(
    ctx.hasDetail &&
      !ctx.area &&
      !ctx.fullDetail &&
      layout.light < 0.45 &&
      layout.total > 4000 &&
      Math.max(layout.w, layout.h) >= 720
  );
}

export async function scanPhoto(engine, input, ctx) {
  if (engine.lang === 'eng' && ctx.kind === 'photo') {
    const layout = inspectLayout(input);
    const plan = pagePlan(layout, ctx.area);
    if (plan) return scanPrint(engine, input, ctx, plan);
    if (preferScene(layout, ctx)) {
      ctx.sceneFirst = ctx.fastDetail = true;
      return [];
    }
  }

  const page = preparePage(input, ctx);
  const canvas = page.image;
  const lines = await photoLines(engine, canvas, ctx, page.block);
  if (ctx.fastDetail) return page.restore(lines);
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
  return page.restore(rejectPatternNoise(lines, ctx.light));
}

// Join only known stacked labels, in reading order in the same column.
// Do not infer a missing negation, direction, price, day or time.
export function combineSigns(lines) {
  const label =
    /^(?:NO (?:STOPPING|PARKING|SMOKING|ENTRY|LEFT TURN|RIGHT TURN)|TOW[- ]AWAY ZONE|DO NOT ENTER|RESERVED FOR|RESERVED FOR [A-Z]{3,}|EMERGENCY EXIT|INFORMATION DESK)$/;
  const output = lines.slice();
  const union = (a, b) => ({
    x0: Math.min(a.x0, b.x0),
    x1: Math.max(a.x1, b.x1),
    y0: Math.min(a.y0, b.y0),
    y1: Math.max(a.y1, b.y1)
  });
  for (let i = 0; i < output.length; i++) {
    const line = output[i],
      a = line.layout || line.bbox;
    if (!a || line.confidence < 78) continue;
    for (let j = i + 1; j < output.length; j++) {
      const other = output[j],
        b = other.layout || other.bbox;
      if (!b || !line.bbox || !other.bbox) continue;
      const gap = b.y0 - a.y1,
        height = Math.max(a.y1 - a.y0, b.y1 - b.y0);
      const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (overlap < 0.6 * Math.min(a.x1 - a.x0, b.x1 - b.x0)) continue;
      const source = line.source + ' ' + other.source;
      // Keep short, vertically stacked conditions together. Never supply
      // missing words or attach a condition from a neighboring column.
      const continuation =
        /^(?:DURING|BEFORE|AFTER|EXCEPT)(?: [A-Z]{2,})? [A-Z]{2,}$/.test(source) ||
        /^EITHER SIDE$/.test(source) ||
        /^No [A-Z]{2,6} (?:Parking|Stopping|Entry)(?: or(?: Waiting)?)?$/.test(source);
      if (
        other.confidence >= 78 &&
        (b.y0 + b.y1 - a.y0 - a.y1) / 2 >= 0.28 * height &&
        gap <= height &&
        (label.test(source) || continuation)
      ) {
        output[i] = {
          ...line,
          source,
          original: source,
          confidence: Math.min(line.confidence, other.confidence),
          bbox: union(line.bbox, other.bbox),
          layout: union(a, b),
          scores: [...(line.scores || []), ...(other.scores || [])],
          review: line.review || other.review
        };
        output.splice(j, 1);
        if (source === 'RESERVED FOR' || continuation) i--;
      }
      break;
    }
  }
  return output;
}
