import { bounded } from './engines.js';
import { protectedParts, isValue } from '../correction.js';
import { pageView } from '../page.js';
import { installed } from './pack.js';

export async function predict(canvas, lang, signal) {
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
      iframe.onload = () => iframe.contentWindow.postMessage({ bitmap, lang }, location.origin, [bitmap]);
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
  return lines.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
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
  const better =
    force ||
    !first.length ||
    (length(next) >= 0.75 * length(first) &&
      next.some((l) => l.confidence >= 80) &&
      (next.length >= Math.ceil(first.length / 2) || reconstructed));
  const choice = better ? next : first;
  if (changed) for (const line of choice) line.review = '두 판독의 숫자·조건이 달라요. 사진과 대조해 주세요';
  return choice;
}

export async function refinePhoto(input, first, lang, ctx, force) {
  const light = ctx.light;
  const difficult =
    !first.length ||
    ctx.suspect ||
    first.some((l) => l.confidence < 72) ||
    (light?.low < 85 && light.high > 165);
  if (!force && !difficult) return first;
  if (!(await installed())) return first;
  ctx.signal.throwIfAborted();
  ctx.report('사진의 글자 위치를 다시 찾는 중…');
  const page = pageView(input);
  let items;
  const attempt = new AbortController();
  const abort = () => attempt.abort(ctx.signal.reason);
  ctx.signal.addEventListener('abort', abort, { once: true });
  if (first.length) ctx.skip?.(() => attempt.abort());
  try {
    items = await predict(page.image, lang, attempt.signal);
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
  const candidate = page.restore(next.slice(0, 60));
  const chosen = chooseLines(first, candidate, force);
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
