import { compatible, isValue, protectedParts, proofread } from './correction.js';

// Keep OCR evidence, never the camera frames. Coordinates are comparable within
// a frame only. Across frames we align original text, never its translation.
const keyOf = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
const listStart = /^(?:[•●▪►–—-]\s*|\d{1,3}[.)]\s+|\([a-z\d]+\)\s+)/i;
const endMark = /[.!?。？！…]["'”’)\]]*$/;
const abbreviation = /(?:\b(?:Mr|Ms|Mrs|Dr|Prof|St|e\.g|i\.e|vs|No)|(?:[A-Za-z]\.)+[A-Za-z])\.$/i;
const finished = (s) => endMark.test(s) && !abbreviation.test(s);
const height = (b) => Math.max(0.001, b.y1 - b.y0);
function separate(a, b) {
  if (!a) return false;
  if (listStart.test(b.source)) return true;
  const x = a.layout,
    y = b.layout;
  if (!x || !y) return false;
  const h = Math.max(height(x), height(y));
  return (
    y.y0 - x.y1 > 1.85 * h ||
    y.y0 < x.y1 - h * 0.5 ||
    Math.min(height(x), height(y)) < 0.58 * h ||
    y.x0 > x.x1 ||
    y.x1 < x.x0 ||
    y.x0 - x.x0 > 0.16
  );
}

let serial = 0;
function row(line) {
  const source = line.source.replace(/\s+/g, ' ').trim();
  const key = keyOf(source);
  return {
    id: ++serial,
    source,
    original: line.original ?? source,
    review: line.review,
    scores: line.scores || [],
    key,
    confidence: line.confidence ?? 90,
    bbox: line.bbox || null,
    layout: line.layout || line.bbox || null,
    lineHeight: line.lineHeight,
    numbers: protectedParts(source),
    negated: /\b(?:not|never|no|without)\b|n['’]t\b|않|없|금지/i.test(source)
  };
}
// Sort and group in the deskewed plane. The axis-aligned display boxes
// grow with the length of tilted lines and can overlap the following row.
function ordered(lines) {
  const rows = lines.map(row).filter((l) => l.key);
  rows.sort((a, b) => {
    const x = a.layout,
      y = b.layout;
    if (!x || !y) return 0;
    if (Math.abs(x.y0 - y.y0) < 0.5 * Math.min(height(x), height(y))) return x.x0 - y.x0;
    return x.y0 - y.y0;
  });
  // Require a continuous gutter with several overlapping rows on each side.
  if (rows.length >= 6 && rows.every((r) => r.layout)) {
    const byX = [...rows].sort((a, b) => a.layout.x0 - b.layout.x0);
    let edge = 0;
    for (let i = 0; i < byX.length - 1; i++) {
      edge = Math.max(edge, byX[i].layout.x1);
      if (i < 2 || byX.length - i < 4 || byX[i + 1].layout.x0 - edge < 0.055) continue;
      const a = rows.filter((l) => l.layout.x1 <= edge),
        b = rows.filter((l) => l.layout.x0 > edge);
      if (a.at(-1).layout.y0 <= b[0].layout.y1 || b.at(-1).layout.y0 <= a[0].layout.y1) continue;
      rows.splice(0, rows.length, ...a, ...b);
      break;
    }
  }
  return rows.map((l, i) => ({ ...l, gap: separate(rows[i - 1], l) }));
}

// A bounded edit distance tolerates OCR substitutions without equating two
// amounts, dates, or short labels. Skip distant matches before allocating.
function similarity(a, b) {
  const x = a.key,
    y = b.key;
  if (a.numbers !== b.numbers || a.negated !== b.negated) return 0;
  if (x === y) return 1;
  const n = Math.max(x.length, y.length);
  const limit = Math.min(6, Math.floor(n / 8));
  if (
    !limit ||
    Math.abs(x.length - y.length) > limit ||
    (!x.includes(y.slice(0, 3)) && !x.includes(y.slice(-3)) && !x.includes(y.slice(n >> 1, (n >> 1) + 3)))
  )
    return 0;
  const cost = new Uint16Array(y.length + 1);
  for (let j = 1; j <= y.length; j++) cost[j] = j;
  for (let i = 1; i <= x.length; i++) {
    let before = cost[0],
      min = (cost[0] = i);
    for (let j = 1; j <= y.length; j++) {
      const t = cost[j];
      cost[j] = Math.min(before + (x[i - 1] !== y[j - 1]), t + 1, cost[j - 1] + 1);
      min = Math.min(min, cost[j]);
      before = t;
    }
    if (min > limit) return 0;
  }
  return cost[y.length] <= limit && compatible(a.source, b.source) ? 1 - cost[y.length] / n : 0;
}

// A vote belongs to a matched line, never to an entire page. Don't mutate
// candidates while searching for the best matching section. Only the winning
// alignment is committed. Repeated weak reads cannot displace a strong one.
function better(a, b) {
  if (a.manual) return a;
  const votes = [...(a.votes || [a.source]), ...(b.votes || [b.source])].slice(-5);
  const score = (l) =>
    l.confidence +
    (finished(l.source) ? 3 : 0) +
    Math.min(2, votes.filter((v) => v === l.source).length - 1) * 7;
  const change = a.source !== b.source && score(b) > score(a) + 2;
  if (!change) return { ...a, votes };
  return { ...b, original: a.original, gap: a.gap, id: a.id, votes };
}

// Weighted monotone alignment. Repeated lines are different occurrences. A
// single ubiquitous heading in two unrelated passages cannot join them.
function align(old, incoming) {
  let prev = new Array(incoming.length + 1).fill(null);
  for (let i = 0; i < old.length; i++) {
    const cur = [null];
    for (let j = 0; j < incoming.length; j++) {
      const up = prev[j + 1],
        left = cur[j];
      let best = (up?.score || 0) >= (left?.score || 0) ? up : left;
      let strength = similarity(old[i], incoming[j]);
      // A clipped boundary is supporting evidence only.
      if (
        !strength &&
        Math.min(old[i].key.length, incoming[j].key.length) >= 7 &&
        old[i].numbers === incoming[j].numbers &&
        old[i].negated === incoming[j].negated
      ) {
        const [x, y] = [old[i].key, incoming[j].key];
        if (
          (!j && x.endsWith(y)) ||
          (!i && y.endsWith(x)) ||
          (j === incoming.length - 1 && x.startsWith(y)) ||
          (i === old.length - 1 && y.startsWith(x))
        )
          strength = 0.4;
      }
      if (strength) {
        const score = (prev[j]?.score || 0) + strength * (1 + Math.min(30, old[i].key.length) / 30);
        if (!best || score > best.score) best = { i, j, score, strength, from: prev[j] };
      }
      cur.push(best);
    }
    prev = cur;
  }
  let hit = prev.at(-1);
  if (!hit) return null;
  const matches = [];
  const score = hit.score;
  while (hit) {
    matches.push(hit);
    hit = hit.from;
  }
  matches.reverse();
  if (matches.every((m) => m.strength < 0.5)) return null;
  const first = matches[0],
    last = matches.at(-1);
  const full = matches.length === incoming.length || matches.length === old.length;
  const single = new Set(matches.map((m) => old[m.i].key)).size === 1;
  if (!full && single) {
    const line = old[first.i];
    if (
      line.key.length < (/[가-힣]/.test(line.key) ? 4 : 7) ||
      (first.i && first.j) ||
      (last.i < old.length - 1 && last.j < incoming.length - 1) ||
      old.filter((x) => x.key === line.key).length > 1
    )
      return null;
  }
  // Do not transpose or splice contradictory passages between two anchors.
  if (!full && ((first.i && first.j) || (last.i < old.length - 1 && last.j < incoming.length - 1)))
    return null;
  const out = [];
  let oi = 0,
    ni = 0;
  for (const { i, j, strength } of matches) {
    const a = old.slice(oi, i),
      b = incoming.slice(ni, j);
    if (a.length && b.length && a.map((l) => l.key).join('') !== b.map((l) => l.key).join('')) {
      // Conflicting interiors (e.g. prices) are independent evidence.
      return null;
    }
    out.push(...(a.length ? a : b));
    const chosen =
      strength > 0.5
        ? better(old[i], incoming[j])
        : incoming[j].key.length > old[i].key.length
          ? { ...incoming[j], id: old[i].id }
          : old[i];
    out.push(i === 0 && j > 0 ? { ...chosen, gap: incoming[j].gap } : chosen);
    oi = i + 1;
    ni = j + 1;
  }
  out.push(...old.slice(oi), ...incoming.slice(ni));
  return { score, rows: out };
}

// A close-up may split one printed line horizontally. Require a distinctive
// sequence at both edges, never just the last word or an article.
function overlap(a, b) {
  if (isValue(a.source) || isValue(b.source) || finished(a.source) || a.manual || b.manual) return null;
  const left = a.source.split(' '),
    right = b.source.split(' ');
  for (let n = Math.min(left.length, right.length) - 1; n >= 2; n--) {
    const x = keyOf(left.slice(-n).join(''));
    if (x.length >= 10 && x === keyOf(right.slice(0, n).join(''))) {
      return {
        ...row({
          scores: [...a.scores, ...b.scores.slice(n)],
          source: a.source + ' ' + right.slice(n).join(' '),
          confidence: Math.min(a.confidence, b.confidence)
        }),
        gap: a.gap
      };
    }
  }
  return null;
}
function connect(a, b) {
  const m = align(a, b);
  if (m) return m;
  const tail = overlap(a.at(-1), b[0]);
  if (tail) return { score: 0.5, rows: [...a.slice(0, -1), tail, ...b.slice(1)] };
  const head = overlap(b.at(-1), a[0]);
  return head ? { score: 0.5, rows: [...b.slice(0, -1), head, ...a.slice(1)] } : null;
}

function continues(a, b, lang) {
  if (!a || isValue(a.source) || isValue(b.source) || b.gap || finished(a.source) || listStart.test(b.source))
    return false;
  if (/[,:;(\-–—“]$/.test(a.source) || abbreviation.test(a.source)) return true;
  if (lang === 'kor')
    return !/(?:니다|세요|해요|시오|입니다|됩니다|있음|없음|금지|주의|입구|출구)$/.test(a.source);
  return (
    /^[a-z]/.test(b.source) ||
    /\b(?:a|an|the|and|or|of|to|by|on|from|for|in|with|is|at|about|near|visit|through|between|until)$/i.test(
      a.source
    )
  );
}
function joined(a, b) {
  if (/[a-z]\-$/i.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return a + (/^[,.;!?)]/.test(b) ? '' : ' ') + b;
}
function union(a, b) {
  if (!a || !b) return a || b;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1)
  };
}

function units(rows, lang, photo) {
  const chunks = [];
  for (let i = 0; i < rows.length; i++) {
    const l = rows[i],
      prev = chunks.at(-1);
    if (prev && continues(rows[i - 1], l, lang) && prev.source.length + l.source.length < 760) {
      prev.source = joined(prev.source, l.source);
      prev.original = joined(prev.original, l.original);
      prev.scores.push(...l.scores);
      prev.confidence = Math.min(prev.confidence, l.confidence);
      prev.review ||= l.review;
      if (photo) prev.bbox = union(prev.bbox, l.bbox);
    } else {
      chunks.push({
        id: l.id,
        source: l.source,
        original: l.original,
        confidence: l.confidence,
        scores: [...l.scores],
        review: l.review,
        bbox: photo ? l.bbox : null,
        lineHeight: photo && l.bbox ? l.lineHeight || height(l.bbox) : 0,
        paragraph: l.gap || i === 0
      });
    }
  }
  if (photo) return chunks.map((unit) => proofread(unit, lang));
  const output = [];
  let count = 0;
  for (const piece of chunks) {
    // Split at sentence boundaries, retaining punctuation, abbreviations,
    // decimals and quotation marks. Keep long runs readable on small screens.
    const split = (text) => {
      const sentences = [];
      for (const part of text.split(/(?<=[.!?。？！]["”’)]?)\s+(?=[A-Z0-9가-힣"'“‘])/u)) {
        if (sentences.length && abbreviation.test(sentences.at(-1)))
          sentences[sentences.length - 1] += ' ' + part;
        else sentences.push(part);
      }
      return sentences;
    };
    const sentences = split(piece.source);
    const originals = piece.original === piece.source ? sentences : split(piece.original);
    let offset = 0;
    for (let i = 0; i < sentences.length; i++) {
      const paragraph = (piece.paragraph && i === 0) || count >= 5 || listStart.test(sentences[i]);
      count = paragraph ? 1 : count + 1;
      const countWords = sentences[i].split(/\s+/).length;
      const scores = piece.scores.slice(offset, i === sentences.length - 1 ? undefined : offset + countWords);
      offset += countWords;
      output.push(
        proofread(
          {
            id: piece.id + '-' + i,
            source: sentences[i],
            paragraph,
            bbox: null,
            original: originals.length === sentences.length ? originals[i] : piece.original,
            confidence: piece.confidence,
            review: piece.review,
            scores
          },
          lang
        )
      );
    }
  }
  return output;
}

export function photoUnits(lines, lang) {
  return units(ordered(lines), lang, true);
}

export class ScanDocument {
  constructor(lang) {
    this.lang = lang;
    this.sections = [];
    this.pending = [];
    this.revision = 0;
  }
  ingest(lines) {
    const seen = ordered(lines);
    // A low-confidence fragment cannot permanently pollute a document on
    // the first sighting. Confirm it in a subsequent frame.
    let part = seen.filter((l) => l.confidence >= 55 || this.pending.some((x) => similarity(x, l)));
    this.pending = seen;
    if (!part.length) return 'pending';
    const all = this.sections.slice();
    let slot = all.length;
    const packed = part.map((l) => l.key).join('');
    const signature = (ls) =>
      ls
        .map((l) => l.numbers)
        .filter(Boolean)
        .join('|');
    for (const block of all) {
      // Fast path for repeated still frames and differently wrapped text.
      for (let i = 0; i < block.length; i++) {
        if (block[i].key === part[0].key && part.every((l, n) => l.source === block[i + n]?.source)) {
          part.forEach((line, n) => {
            block[i + n] = better(block[i + n], line);
          });
          return 'seen';
        }
        if (packed.length < 10 || !packed.startsWith(block[i].key)) continue;
        let j = i,
          segment = '';
        while (j < block.length && segment.length < packed.length) segment += block[j++].key;
        if (segment !== packed || (j - i === part.length && block[i].key === part[0].key)) continue;
        if (signature(block.slice(i, j)) === signature(part)) return 'seen';
      }
      if (
        part.length === 1 &&
        packed.length >= 10 &&
        block.some(
          (l) =>
            l.key.length > packed.length &&
            l.key.includes(packed) &&
            l.numbers === part[0].numbers &&
            l.negated === part[0].negated
        )
      )
        return 'seen';
    }
    // A later frame can bridge any two previously disjoint sections, in either
    // direction. Search the entire session, even after long gaps or reversals.
    while (all.length) {
      let best = null;
      for (const [index, block] of all.entries()) {
        const candidate = connect(block, part);
        if (candidate && (!best || candidate.score > best.score)) best = { ...candidate, index };
      }
      if (!best) break;
      slot = Math.min(slot, best.index);
      all.splice(best.index, 1);
      part = best.rows;
    }
    all.splice(slot, 0, part);
    if (
      all.length === this.sections.length &&
      all.every(
        (block, i) =>
          block === this.sections[i] ||
          (block.length === this.sections[i].length &&
            block.every((l, j) => l.source === this.sections[i][j].source))
      )
    ) {
      this.sections = all;
      return 'seen';
    }
    const isolated = this.sections.length && all.length > this.sections.length;
    this.sections = all;
    this.revision++;
    return isolated ? 'separate' : 'merged';
  }
  units() {
    return this.sections.flatMap((block, i) =>
      units(block, this.lang, false).map((u, j) => ({ ...u, section: i > 0 && j === 0 }))
    );
  }
}
