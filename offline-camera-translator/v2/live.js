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
  ctx.sampledLiveReader = false;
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

// Warm-up includes the first ONNX compilation. Reduce work on subsequent
// frames before abandoning the detector. Recover full size after sustained
// headroom, without oscillating on the occasional easy frame.
export function adjustLiveSize(ctx, ms) {
  // Initialization and the first prediction share a deadline. That sample
  // includes setup and cannot reliably predict the cost of later frames.
  if (!ctx.sampledLiveReader) {
    ctx.sampledLiveReader = true;
    return;
  }
  if (!ctx.compact && ms > 3000) {
    ctx.compact = true;
    ctx.quickReads = ctx.slowReads = 0;
    return 'reduce';
  }
  if (!ctx.compact) return;
  ctx.slowReads = ms > 3200 ? (ctx.slowReads || 0) + 1 : 0;
  ctx.quickReads = ms < 1150 ? (ctx.quickReads || 0) + 1 : 0;
  if (ctx.slowReads >= 2) return 'fallback';
  if (ctx.quickReads >= 3) {
    ctx.compact = false;
    ctx.quickReads = 0;
    return 'restore';
  }
}

export async function readLiveDetail(frame, ctx, log) {
  if (ctx.readerFailed) return null;
  primeLive(ctx, log);
  await ctx.warm;
  ctx.signal.throwIfAborted();
  if (!ctx.reader) return null;
  const limit = ctx.compact ? 704 : 960;
  const scale = Math.min(
    1,
    limit / Math.max(frame.width, frame.height),
    Math.sqrt((ctx.compact ? 290000 : 540000) / (frame.width * frame.height))
  );
  let input = frame;
  if (scale < 1) {
    input = document.createElement('canvas');
    input.width = Math.max(1, Math.round(frame.width * scale));
    input.height = Math.max(1, Math.round(frame.height * scale));
    input.getContext('2d').drawImage(frame, 0, 0, input.width, input.height);
  }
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
    const adjustment = adjustLiveSize(ctx, ms);
    if (adjustment === 'reduce') log('정밀 인식 지연 · 다음 화면부터 704px');
    if (adjustment === 'restore') log('정밀 인식 속도 회복 · 다음 화면부터 960px');
    if (adjustment === 'fallback') {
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

// A small but real left margin can be narrower than the ordinary edge
// guard. Accept an introductory line only with a nearby lower-case wrap in
// the same frame. A touching edge or a second column is not evidence.
function hasWrap(line, lines) {
  const b = bounds(line);
  if (
    b.x0 < 0.006 ||
    b.x0 > 0.013 ||
    b.x1 >= 0.987 ||
    b.y0 < 0.01 ||
    line.confidence < 96 ||
    !/^[A-Z][a-z].{19,} (?:of|for|between|and|to|with|the|in)$/.test(line.source) ||
    protectedParts(line.source)
  )
    return false;
  const h = b.y1 - b.y0;
  return lines.some((lower) => {
    const box = bounds(lower);
    if (
      !box ||
      lower.confidence < 95 ||
      !/^[a-z]{3,} .{12,}/.test(lower.source) ||
      protectedParts(lower.source)
    )
      return false;
    return (
      box.x0 > 0.013 &&
      box.x0 - b.x0 < 0.15 &&
      box.x1 < 0.987 &&
      box.y0 - b.y1 > -0.25 * h &&
      box.y0 - b.y1 < h &&
      box.y1 - box.y0 > h * 0.65 &&
      box.y1 - box.y0 < h * 1.45 &&
      Math.abs(box.x0 + box.x1 - b.x0 - b.x1) < 0.18
    );
  });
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
      if (detail && hasWrap(line, lines)) {
        output.push({ ...line, review: '왼쪽 가장자리의 원문을 확인하세요' });
        continue;
      }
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

// Compare assembled units, since a title can cross two OCR rows. A shorter
// sentence is not a duplicate just because its topic or vocabulary is similar.
// Require literal anchors AND an unfinished word at a cut, never numbers,
// restrictions, separate names, or user corrections. Keep the alternate text.
function titleWords(unit) {
  const s = unit.source;
  if (
    unit.correction ||
    s.length < 36 ||
    s.length > 360 ||
    protectedParts(s) ||
    !/^[a-zA-Z ,.-]+$/.test(s) ||
    /\b(?:except|unless|can|may|will|should|restricted|free|paid|excluding|including|closed|open|less|more|out|in|off|on|left|right)\b/i.test(
      s
    )
  )
    return;
  const words = s.split(/\s+/);
  if (words.length >= 7) return words;
}

// The last word must itself have been clipped. Permit a single extra glyph
// within a long prefix only when there is a second, unambiguous cut.
function unfinished(short, long, allowNoise) {
  if (!short || !long || short.length < 4 || short.length >= long.length || !/^[a-z]+$/.test(short))
    return false;
  if (long.startsWith(short)) return true;
  if (!allowNoise || short.length < 7 || short.slice(0, 2) !== long.slice(0, 2)) return false;
  for (let i = 2; i < short.length; i++)
    if (long.startsWith(short.slice(0, i) + short.slice(i + 1))) return true;
  return false;
}

function clippedVersion(short, long) {
  const cut = short.findIndex((word, i) => word !== long[i]);
  if (cut < 4 || !unfinished(short[cut], long[cut], false)) return false;
  if (cut === short.length - 1) return short.length === long.length;
  const missing = long.length - short.length;
  if (missing < 0 || missing > 2 || short.length - cut < 4) return false;
  if (long.slice(cut + 1, cut + 1 + missing).some((w) => !/^[a-z]+$/.test(w))) return false;
  for (let i = cut + 1; i < short.length - 1; i++) if (short[i] !== long[i + missing]) return false;
  return unfinished(short.at(-1), long.at(-1), true);
}

export function collapseClips(units, edits) {
  const candidates = new Map(),
    hidden = new Set(),
    alternate = new Map();
  let section = 0;
  for (const [i, u] of units.entries()) {
    if (u.section) section++;
    const words = titleWords(u);
    if (!words || edits?.has(u.id)) continue;
    const key = words.slice(0, 4).join(' ');
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push({ i, words, section });
  }
  for (const group of candidates.values()) {
    if (group.length < 2 || group.length > 16) continue;
    for (const part of group) {
      const matches = group.filter(
        (full) => full.section !== part.section && clippedVersion(part.words, full.words)
      );
      if (matches.length !== 1) continue;
      const target = matches[0].i;
      if (hidden.has(target) || alternate.has(part.i)) continue;
      hidden.add(part.i);
      alternate.set(target, units[part.i].source);
    }
  }
  if (!hidden.size) return units;
  const kept = [];
  let start = false;
  units.forEach((unit, i) => {
    start ||= Boolean(unit.section);
    if (hidden.has(i)) return;
    const clip = alternate.get(i);
    kept.push({ ...unit, section: start && kept.length > 0, ...(clip ? { clip } : {}) });
    start = false;
  });
  return kept;
}
