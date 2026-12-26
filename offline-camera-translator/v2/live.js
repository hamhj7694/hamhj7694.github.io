import { asLines, createReader } from './precision.js';
import { bounded } from './engines.js';
import { installed } from './pack.js';
import { isValue, protectedParts } from '../correction.js';
import { combineSigns, movingLines, sceneText } from './vision.js';

// A live session never installs a pack. Hold at most one worker and only
// while scanning. Leave the standard camera path available on slower phones.
export function releaseLiveReader(ctx) {
  if (!ctx) return;
  ctx.warm = null;
  ctx.reader?.close();
  ctx.reader = null;
  ctx.hasLivePack = undefined;
}

// Start loading *already installed* local weights alongside app startup.
// Never block the camera permission dialog or the standard OCR path.
export function primeLive(ctx, log) {
  if (ctx.warm || ctx.readerFailed || ctx.reader) return;
  const warm = bounded(installed(), 2500, '정밀 인식 설치 확인', ctx.signal)
    .then((available) => {
      if (ctx.signal.aborted || ctx.warm !== warm) return;
      ctx.hasLivePack = available;
      if (available) ctx.reader = createReader(ctx.signal, { live: true });
    })
    .catch((e) => {
      if (ctx.signal.aborted || ctx.warm !== warm) return;
      ctx.readerFailed = true;
      log('정밀 인식 준비 실패 · ' + e.message);
    });
  ctx.warm = warm;
}

export async function readLiveDetail(frame, ctx, log) {
  if (ctx.readerFailed) return null;
  primeLive(ctx, log);
  await ctx.warm;
  ctx.signal.throwIfAborted();
  if (!ctx.reader) return null;
  const scale = Math.min(
    1,
    960 / Math.max(frame.width, frame.height),
    Math.sqrt(540000 / (frame.width * frame.height))
  );
  const input = document.createElement('canvas');
  input.width = Math.max(1, Math.round(frame.width * scale));
  input.height = Math.max(1, Math.round(frame.height * scale));
  const brush = input.getContext('2d');
  brush.drawImage(frame, 0, 0, input.width, input.height);
  const started = performance.now();
  const reader = ctx.reader;
  try {
    const items = await reader.recognize(input);
    ctx.signal.throwIfAborted();
    if (reader !== ctx.reader) return [];
    const ms = Math.round(performance.now() - started);
    const lines = asLines(items, input);
    ctx.truncated = lines.length > 36;
    ctx.light = null;
    ctx.suspect = false;
    ctx.page({ image: input });
    ctx.record({ text: items.map((i) => i.text).join('\n') }, lines, input, ms);
    ctx.slowReads = ms > 3200 ? (ctx.slowReads || 0) + 1 : 0;
    if (ctx.slowReads >= 2) {
      releaseLiveReader(ctx);
      ctx.readerFailed = true;
      log('실시간 정밀 인식 지연 · 기본 인식으로 전환');
    }
    return lines.slice(0, 36);
  } catch (e) {
    ctx.signal.throwIfAborted();
    if (reader !== ctx.reader) return [];
    releaseLiveReader(ctx);
    ctx.readerFailed = true;
    log('실시간 정밀 인식 실패 · 기본 인식으로 전환 · ' + e.message);
    return null;
  }
}

const textKey = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const bounds = (l) => l.bbox || l.layout;

// A cut word touching the camera boundary can still score 99%. Join
// only two observed ends of the same row, with multiple identical words.
function joinEdges(left, right) {
  const a = bounds(left),
    b = bounds(right);
  if (
    a.x1 < 0.987 ||
    b.x0 > 0.013 ||
    left.hasEnd ||
    right.hasStart ||
    b.y0 <= 0.004 ||
    b.y1 >= 0.996 ||
    a.y0 <= 0.004 ||
    a.y1 >= 0.996
  )
    return;
  const hasStart = left.hasStart || a.x0 > 0.013,
    hasEnd = right.hasEnd || b.x1 < 0.987;
  if (!hasStart && !hasEnd) return;
  if (Math.abs(a.y0 + a.y1 - (b.y0 + b.y1)) > 0.16) return;
  const ratio = (a.y1 - a.y0) / (b.y1 - b.y0);
  if (!(ratio > 0.6 && ratio < 1.65)) return;
  if (
    protectedParts(left.source) ||
    protectedParts(right.source) ||
    /[@#$%₩]/.test(left.source + right.source)
  )
    return;
  // Allow an interior frame with both ends cut. Only literal suffix/prefix
  // overlap can extend the row. Do not invent the missing part of a word.
  const x = left.source,
    y = right.source;
  if (x.length + y.length > 520) return;
  for (let n = Math.min(x.length, y.length); n >= 12; n--) {
    const seam = y.slice(0, n);
    if (!x.endsWith(seam) || !/\S+\s+\S+\s+\S+/.test(seam) || textKey(seam).length < 10) continue;
    if (x.indexOf(seam) !== x.length - n || y.lastIndexOf(seam) !== 0) return;
    return { source: x + y.slice(n), hasStart, hasEnd };
  }
}

export function cleanLive(lines, state, now, moved, detail) {
  const clipped = [],
    output = [];
  state.clipped = false;
  const previous = (state.edges || []).filter((item) => now - item.time < 5000);
  const recent = (state.candidates || []).filter((r) => now - r.time < 4500);
  const pending = [];
  const indexNumbers = detail && lines.filter((l) => /^\d$/.test(l.source)).length >= 5;
  for (const line of combineSigns(sceneText(lines))) {
    const b = bounds(line),
      s = line.source;
    if (detail) {
      if (line.confidence < (moved ? 91 : 84) || !/^[\x20-\x7e\s\p{P}€£¥₩°©®]+$/u.test(s)) continue;
      if (!isValue(s) && !/[a-z]{3}/i.test(s) && !/^[A-Z0-9][A-Z0-9&]{1,6}$/.test(s)) continue;
      if (indexNumbers && /^\d$/.test(s) && b && b.y1 - b.y0 < 0.055) continue;
      if (/^[a-z]{1,3}$/.test(s) && line.confidence < 98) continue;
    }
    if (b && (b.x0 <= 0.013 || b.x1 >= 0.987) && /[A-Za-z]/.test(s)) {
      if (!moved && line.confidence >= 87 && /^[A-Z]{3,}( [A-Z]{3,})+$/.test(s)) {
        output.push({ ...line, review: '가장자리에서 글자가 잘렸는지 확인하세요' });
        continue;
      }
      state.clipped = true;
      if (line.confidence >= 90 && s.length >= 13) {
        if (b.x0 > 0.013 || b.x1 < 0.987) clipped.push({ line, time: now });
        const joins = new Map();
        for (const { line: old } of previous) {
          const joined = joinEdges(old, line) || joinEdges(line, old);
          if (joined) joins.set(joined.source, joined);
        }
        if (joins.size === 1) {
          const [{ source, hasStart, hasEnd }] = joins.values();
          const bridge = {
            ...line,
            stitched: true,
            source,
            original: source,
            scores: [],
            review: '화면 양쪽을 연결했어요. 원문을 확인하세요'
          };
          if (!hasStart || !hasEnd) {
            // Keep only text and row coordinates. The outside end is still missing.
            clipped.push({ line: { ...bridge, hasStart, hasEnd }, time: now });
          } else output.push(bridge);
        }
      }
      continue;
    }
    if (moved && !movingLines([line]).length && !(/^(NO|DO NOT)$/.test(s) && line.confidence >= 90)) continue;
    if (detail && moved && /:\s*\S{0,4}$/.test(s)) continue;
    if (detail && moved && s.includes('@') && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) continue;
    // Crowded, moving backgrounds give confidently misread labels. Wait for
    // a second sighting only for the ambiguous short ones.
    if (
      detail &&
      lines.length >= 5 &&
      /^[a-z][a-z ]{2,25}$/i.test(s) &&
      !protectedParts(s) &&
      (line.confidence < 96 ||
        /[a-z][A-Z][a-z]/.test(s) ||
        (s.length < 7 && /^[a-z]/.test(s) && b && (b.x0 < 0.045 || b.x1 > 0.955)))
    ) {
      pending.push({ source: s, time: now });
      if (!recent.some((r) => r.source === s)) continue;
    }
    output.push(line);
  }
  state.candidates = [...recent, ...pending].slice(-48);
  state.edges = [...previous, ...clipped].slice(-36);

  state.needsSecond = pending.some((l) => !recent.some((r) => r.source === l.source));
  return groupTitles(output);
}

export function samePixels(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) return false;
  return true;
}

// Standalone centered title fragments should not become independent
// translations. Require a narrow vertical gap and an aligned center.
export function groupTitles(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i],
      second = rows[i + 1];
    out.push(first);
    if (!second || !first.bbox || !second.bbox || first.confidence < 80 || second.confidence < 80) continue;
    if (
      !/^(?:THE|AN|A|BY|NEW|WITH|FOR|NO)$/.test(first.source) ||
      !/^[A-Z]{3,}(?: [A-Z]{2,}){0,4}$/.test(second.source) ||
      protectedParts(second.source)
    )
      continue;
    const a = first.bbox,
      b = second.bbox;
    const h = Math.max(a.y1 - a.y0, b.y1 - b.y0);
    if (b.y0 - a.y1 > 2.3 * h || b.y0 <= a.y0 || Math.abs(a.x0 + a.x1 - b.x0 - b.x1) > 0.16) continue;
    const source = first.source + ' ' + second.source;
    const bbox = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: a.y0, y1: b.y1 };
    out[out.length - 1] = {
      source,
      original: source,
      bbox,
      layout: bbox,
      confidence: Math.min(first.confidence, second.confidence),
      review: first.review || second.review,
      scores: [...(first.scores || []), ...(second.scores || [])]
    };
    i++;
  }
  return out;
}

// A section number or an alphanumeric ID can belong to the heading
// itself. Only suppress literal repeats, never align by the numeric part.
// Leave prices, dates, standalone numbers and instructions to the document.
function indexedHeading(s) {
  if (s.length > 100 || /[.!?]$/.test(s) || /[$₩€£¥%]/.test(s)) return false;
  const m = /^(?:[A-Z]{1,8}-?\d+[a-zA-Z]*|\d+(?:\.\d+){2,})(?:\s+(.+))?$/.exec(s);
  if (!m) return false;
  if (!m[1]) return /^[A-Z]{2,}-\d+$/.test(s);
  return /[a-z]{3}/i.test(m[1]) && !protectedParts(m[1]) && !/^\d+\.\d+\.\d{4}\b/.test(s);
}

// Deduplicate isolated labels in a moving view. Keep amounts, polarity,
// qualifying words and connected body text for full sequence alignment.
export function newLabels(rows, sections) {
  if (!sections.length) return rows;
  const key = (s) =>
    s
      .normalize('NFKC')
      .trim()
      .replace(/\s*([:;,/])\s*/g, '$1')
      .replace(/\s+/g, ' ');
  // Shared label text may be an anchor for different prices or rules.
  // In a view with protected qualifiers keep those anchors for ScanDocument.
  const qualified = rows.some(
    ({ source }) =>
      protectedParts(source) &&
      /^(?:[$€£₩+\d]|no\b|not\b|only\b|except\b)/i.test(source) &&
      !indexedHeading(source)
  );
  const label = (s) =>
    s.length >= 4 && !protectedParts(s) && !/[.!?]$/.test(s) && (s.split(' ').length <= 8 || /[:@]/.test(s));
  const known = new Set();
  const indexed = new Set();
  for (const section of sections) {
    for (const { source } of section) {
      if (label(source)) known.add(key(source));
      else if (indexedHeading(source)) indexed.add(source);
    }
  }
  return rows.filter(({ source, stitched }, i) => {
    const following = rows[i + 1]?.source;
    if (indexed.has(source) && !qualified && !(following && protectedParts(following))) return false;
    if (label(source) && known.has(key(source)) && (!qualified || /[:@]/.test(source))) return false;
    if (stitched) return !sections.some((block) => block.some((l) => key(l.source) === key(source)));
    return true;
  });
}

// A textured background can be decoded as a column of two-letter bits.
// Don't append that noise to an already good document. A clear short label,
// a list of numbers, and signs with actual conditions still pass through.
export function strayFragments(lines) {
  if (lines.length < 4 || lines.some((l) => !/^[a-z0-9]{1,3}$/i.test(l.source))) return false;
  const words = lines.filter((l) => /^[a-z]+$/i.test(l.source));
  return (
    words.length >= 3 &&
    !words.some((l) => protectedParts(l.source)) &&
    words.some((l) => /^[A-Z][a-z]/.test(l.source)) &&
    words.filter((l) => l.source.length < 3).length >= 2 &&
    (words.some((l) => l.confidence < 90) || lines.some((l) => isValue(l.source)))
  );
}
