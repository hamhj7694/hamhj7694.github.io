import { paperView } from './paper.js';
import { bounded } from './engines.js';
import { protectedParts, isValue } from '../correction.js';
import { pageView } from '../page.js';
import { installed } from './pack.js';
import { fragmented } from './vision.js';

export async function predict(canvas, lang, signal, dense = false, writing = false) {
  const iframe = document.createElement('iframe');
  iframe.hidden = true;
  const bitmap = await createImageBitmap(canvas);
  let receive;
  try {
    signal.throwIfAborted();
    const task = new Promise((resolve, reject) => {
      receive = ({ source, origin, data }) => {
        if (origin !== location.origin || !source || source !== iframe.contentWindow) return;
        if (data.error) reject(Error(data.error));
        else if (Array.isArray(data.items)) resolve(data.items);
      };
      window.addEventListener('message', receive);
      iframe.onload = () =>
        iframe.contentWindow.postMessage({ bitmap, lang, dense, writing }, location.origin, [bitmap]);
      iframe.onerror = () => reject(Error('정밀 인식 화면 오류'));
      iframe.src = new URL('./reader.html', import.meta.url);
      document.body.append(iframe);
    });
    return await bounded(task, 35000, '정밀 인식', signal);
  } finally {
    window.removeEventListener('message', receive);
    iframe.remove();
    bitmap.close();
  }
}

export function asLines(items, { width, height }) {
  const lines = [];
  for (const { text, score, poly } of items) {
    const source = text.trim().replace(/\s+/g, ' ');
    if (score < 0.55 || (!/[a-z가-힣]/i.test(source) && !isValue(source))) continue;
    const x = poly.map((p) => p[0] / width),
      y = poly.map((p) => p[1] / height);
    const bbox = {
      x0: Math.max(0, Math.min(...x)),
      x1: Math.min(1, Math.max(...x)),
      y0: Math.max(0, Math.min(...y)),
      y1: Math.min(1, Math.max(...y))
    };
    if (bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0)
      lines.push({
        source,
        confidence: score * 100,
        scores: [],
        bbox,
        review: score < 0.8 ? '원본과 대조해 주세요' : ''
      });
  }
  // On tilted signs a long lower word can start above a shorter word.
  // Read the centers top-to-bottom before merging vertically stacked text.
  return lines.sort((a, b) => a.bbox.y0 + a.bbox.y1 - b.bbox.y0 - b.bbox.y1 || a.bbox.x0 - b.bbox.x0);
}

export function chooseLines(first, next, force) {
  if (!next.length) return first;
  const protectedText = (lines) =>
    lines
      .map((l) => protectedParts(l.source))
      .filter(Boolean)
      .join('|');
  const changed = first.length && protectedText(first) !== protectedText(next);
  // Repeated bars and borders can add many punctuation characters or split
  // a word into several detections. Compare actual letters and digits.
  const length = (lines) => lines.reduce((n, l) => n + (l.source.match(/[\p{L}\p{N}]/gu)?.length || 0), 0);
  // A tilted paragraph can be read as many left/right fragments. A lower
  // box count then means reconstruction rather than omission. Require the
  // new lines to account for the fragments and any reliable original lines.
  const key = (line) => line.source.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const packed = next.map(key).join('');
  const covered = (line) => key(line).length >= 3 && packed.includes(key(line));
  const reconstructed =
    next.length >= 2 &&
    next.every((line) => line.confidence >= 85) &&
    packed.length >= 0.85 * length(first) &&
    length(first.filter(covered)) >= 0.5 * length(first) &&
    first.every((line) => line.confidence < 90 || packed.includes(key(line)));
  const strong = next.filter((l) => l.confidence >= 85 && /[a-z]{3}|[가-힣]{2}/i.test(l.source));
  const recoveredScene =
    fragmented(first) &&
    strong.length >= 2 &&
    length(strong) >= 8 &&
    first.every((l) => l.confidence < 90 || key(l).length < 3 || covered(l));
  const better =
    recoveredScene ||
    force ||
    !first.length ||
    (length(next) >= 0.75 * length(first) &&
      next.some((l) => l.confidence >= 80) &&
      (next.length >= Math.ceil(first.length / 2) || reconstructed));
  const choice = better ? next : first;
  if (changed) for (const line of choice) line.review = '두 판독의 숫자·조건이 달라요. 사진과 대조해 주세요';
  return choice;
}

// On curved pages, long lines near a binding may disappear entirely in
// the detector. Retain strong first-pass lines in *empty* vertical bands.
// Never interleave fragments at the same height as a reconstructed line.
export function fillPageGaps(first, next) {
  if (next.length < 15 || next.length >= 60 || !next.every((l) => l.bbox)) return next;
  const rows = next.slice();
  for (const line of first) {
    if (rows.length >= 60) break;
    const b = line.bbox;
    if (!b || line.confidence < 85 || !/[a-z]{3,} [a-z]{2,}/i.test(line.source)) continue;
    const mid = (b.y0 + b.y1) / 2;
    if (next.some(({ bbox: r }) => mid >= r.y0 && mid <= r.y1)) continue;
    rows.push({ ...line, review: line.review || '페이지 가장자리 · 원본과 대조해 주세요' });
  }
  return rows.sort((a, b) => a.bbox.y0 - b.bbox.y0);
}

export async function refinePhoto(input, first, lang, ctx, force) {
  const light = ctx.light;
  if (ctx.printOK && !force) return first;
  const difficult =
    !first.length ||
    ctx.fastDetail ||
    ctx.suspect ||
    first.some((l) => l.confidence < 72) ||
    (light?.low < 85 && light.high > 165);
  if (!force && !difficult) return first;
  if (!ctx.writing && !(ctx.hasDetail ?? (await installed()))) return first;
  ctx.signal.throwIfAborted();
  ctx.report('사진의 글자 위치를 다시 찾는 중…');
  // The detector sees whole words more readily at an intermediate size.
  // Scale before deskew. Coordinates already use fractions of the image.
  // Keep the explicit precision action available at native resolution.
  const dense =
    !ctx.print &&
    lang === 'eng' &&
    first.length === 60 &&
    first.filter((l) => l.confidence >= 80).length >= 30;
  const scale = (dense || ctx.writing ? 1152 : 1440) / Math.max(input.width, input.height);
  let image = input;
  if (!ctx.print && scale < 1 && (ctx.writing || (!force && (first.length >= 5 || ctx.fastDetail)))) {
    image = document.createElement('canvas');
    image.width = Math.round(input.width * scale);
    image.height = Math.round(input.height * scale);
    const brush = image.getContext('2d');
    brush.imageSmoothingQuality = dense ? 'low' : 'high';
    brush.drawImage(input, 0, 0, image.width, image.height);
  }
  const page = ctx.print
    ? paperView(input, ctx.print.angle, ctx.print.strip ? 1152 : ctx.print.news ? 1100 : 1440)
    : pageView(image);
  let items;
  const attempt = new AbortController();
  const abort = () => attempt.abort(ctx.signal.reason);
  ctx.signal.addEventListener('abort', abort, { once: true });
  if (first.length) ctx.skip?.(() => attempt.abort());
  try {
    items = await predict(
      page.image,
      lang,
      attempt.signal,
      dense || ctx.writing || Boolean(ctx.print?.strip),
      ctx.writing
    );
  } catch (e) {
    ctx.signal.throwIfAborted();
    if (!attempt.signal.aborted) throw e;
    ctx.detail = '사용자가 정밀 인식 중단 · 기본 사용';
    return first;
  } finally {
    ctx.signal.removeEventListener('abort', abort);
    ctx.skip?.(null);
  }
  ctx.signal.throwIfAborted();
  const next = asLines(items, page.image);
  if (next.length > 60) ctx.truncated = true;
  const detected = page.restore(next.slice(0, 60));
  const candidate = dense && !force ? fillPageGaps(first, detected) : detected;
  const chosen = chooseLines(first, candidate, force || Boolean(ctx.print && candidate.length));
  ctx.usingPack = chosen === candidate;
  if (chosen === candidate) ctx.truncated = next.length > 60 || Boolean(ctx.print?.news);
  if (force && !next.length && first.length) ctx.noDetail = true;
  ctx.detail =
    '기본 ' +
    first.length +
    '줄 · 정밀 ' +
    next.length +
    '줄 · ' +
    (chosen === first ? '기본 유지' : '정밀 사용');
  ctx.detailRaw = items
    .map((i) => i.text)
    .join('\n')
    .slice(0, 450);
  return chosen;
}
