import { proofread, isValue } from '../correction.js';

const box = (l) => l.layout || l.bbox;
const width = (b) => b.x1 - b.x0;
const height = (b) => b.y1 - b.y0;
function union(a, b) {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1)
  };
}

// Paddle returns individual rectangles. Look for a vertical gutter crossed by
// very few lines. Running headings may cross the gutter, so keep them first.
// Annotations and page numbers stay accessible after the body of a column.
export function columnsOf(lines, depth = 0) {
  if (depth >= 3 || lines.length < 8) return [lines];
  const span = lines.map(box).reduce(union);
  const minWidth = 0.16 * width(span);
  let best = 0,
    split;
  for (let i = 1; i < 40; i++) {
    const x = span.x0 + (i * width(span)) / 40;
    const left = [],
      right = [],
      bridges = [],
      notes = [];
    for (const l of lines) {
      const b = box(l);
      if (width(b) < minWidth && /^[\d.,: ]+$/.test(l.source)) notes.push(l);
      else if (b.x1 <= x) left.push(l);
      else if (b.x0 >= x) right.push(l);
      else bridges.push(l);
    }
    const n = Math.min(left.length, right.length);
    if (n < 3 || bridges.length > n * 0.65) continue;
    const a = left.map(box).reduce(union),
      b = right.map(box).reduce(union);
    const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (overlap < 0.4 * Math.min(height(a), height(b)) || width(a) < minWidth || width(b) < minWidth)
      continue;
    const score = n - bridges.length * 2 + (b.x0 - a.x1) * 10;
    if (score <= best) continue;
    best = score;
    split = { left, right, bridges, notes };
  }
  if (!split) return [lines];
  const { left, right, bridges, notes } = split;
  const top = Math.max(box(left[0]).y1, box(right[0]).y1);
  return [
    bridges.filter((l) => box(l).y0 <= top),
    ...columnsOf(left, depth + 1),
    ...columnsOf(right, depth + 1),
    bridges.filter((l) => box(l).y0 > top),
    notes
  ].filter((g) => g.length);
}
function textBlocks(lines) {
  const blocks = [];
  for (const l of lines) {
    if (blocks.at(-1)?.[0].group !== l.group || !blocks.length) blocks.push([]);
    blocks.at(-1).push(l);
  }
  return blocks;
}
function continues(a, b) {
  const x = box(a),
    y = box(b),
    h = Math.max(height(x), height(y));
  if (isValue(a.source) || isValue(b.source) || Math.min(height(x), height(y)) < 0.48 * h) return false;
  if (y.y0 - x.y1 > h * 1.1 || y.y0 < x.y0 + 0.28 * h || y.x0 >= x.x1 || x.x0 >= y.x1 || y.x0 - x.x0 > 0.17)
    return false;
  if (/^[•▪●]|^\d{1,3}[.)]\s/.test(b.source)) return false;
  if (/[.!?]["'”’)]?$/.test(a.source) && !/(?:\b(?:Mr|Ms|Mrs|Dr|Prof|St|No)|\b[A-Z])\.$/.test(a.source))
    return false;
  if (/^[^a-z]+$/.test(a.source) && /[a-z]/.test(b.source)) return false;
  if (/^[^a-z]+$/.test(a.source + b.source) && !/[,-]$/.test(a.source)) return false;
  return width(x) >= 0.63 * width(y) || /[,;-]$/.test(a.source) || /^[a-z]/.test(b.source);
}
function combine(a, b) {
  return /[a-z]-$/i.test(a) && /^[a-z]/.test(b) ? a.slice(0, -1) + b : a + ' ' + b;
}

// Cluster nearby capitals before looking for column gutters. Headlines span
// multiple columns, while the smaller text below them should stay separate.
export function printBands(lines) {
  if (lines.length < 2) return [lines];
  const heights = lines.map((l) => height(box(l))).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)];
  const candidates = lines.filter(
    (l) =>
      /^[^a-z]*[A-Z]{2}/.test(l.source) &&
      !/[a-z]/.test(l.source) &&
      (height(box(l)) >= median * 1.12 || lines.length <= 12)
  );
  const taken = new Set(),
    headings = [];
  for (const first of candidates) {
    if (taken.has(first)) continue;
    const a = box(first);
    const row = candidates
      .filter((other) => {
        if (taken.has(other)) return false;
        const b = box(other),
          h = height(a);
        return height(b) > 0.45 * h && height(b) < h * 1.9 && Math.abs(b.y1 + b.y0 - a.y1 - a.y0) < h * 1.05;
      })
      .sort((x, y) => box(x).x0 - box(y).x0);
    if (!row.length) continue;
    const r = row.map(box).reduce(union);
    if (width(r) < 0.45 || row.some((l, i) => i && box(l).x0 - box(row[i - 1]).x1 > 0.082)) continue;
    if (row.length === 1 && height(a) < median * 1.25) continue;
    row.forEach((l) => taken.add(l));
    const source = row.map((l) => l.source).join(' ');
    headings.push({
      ...row[0],
      source,
      original: source,
      layout: r,
      bbox: row.map((l) => l.bbox).reduce(union),
      review: row.find((l) => l.review)?.review || '',
      confidence: Math.min(...row.map((l) => l.confidence))
    });
  }
  const bands = [];
  let rest = lines.filter((l) => !taken.has(l));
  for (const heading of headings.sort((a, b) => box(a).y0 - box(b).y0)) {
    const above = (l) => box(l).y1 <= box(heading).y0;
    bands.push(...columnsOf(rest.filter(above)), [heading]);
    rest = rest.filter((l) => !above(l));
  }
  return [...bands, ...columnsOf(rest)].filter((b) => b.length);
}

export function printUnits(lines) {
  // Tesseract's automatic page segmentation already chose the column order.
  // Re-sorting by y across its blocks would interleave neighboring articles.
  const blocks = lines.every((l) => l.group != null) ? textBlocks(lines) : printBands(lines);
  const chunks = [];
  const annotations = [];
  const prose = blocks.some(
    (g) => g.filter((l) => width(box(l)) > 0.18 && /[a-z]{2} [a-z]{2}/i.test(l.source)).length >= 3
  );
  for (const group of blocks) {
    let prev;
    const margin = prose && group.every((l) => width(box(l)) < 0.15 && l.source.length <= 22);
    for (const l of group) {
      const r = box(l);
      if (margin || (group.length >= 6 && width(r) < 0.1 && /^[0-9.,: ]+$/.test(l.source))) {
        annotations.push({
          ...l,
          paragraph: true,
          review: l.review || '여백 또는 별도 항목 · 원본에서 위치를 확인하세요'
        });
        continue;
      }
      const item = chunks.at(-1);
      if (prev && item.source.length + l.source.length < 510 && continues(prev, l)) {
        item.source = combine(item.source, l.source);
        item.original = combine(item.original, l.original || l.source);
        item.scores.push(...(l.scores || []));
        item.bbox = union(item.bbox, l.bbox);
        item.confidence = Math.min(item.confidence, l.confidence);
        item.review ||= l.review;
      } else
        chunks.push({
          ...l,
          original: l.original || l.source,
          scores: [...(l.scores || [])],
          paragraph: true
        });
      prev = l;
    }
  }
  return chunks.concat(annotations).map((l) => proofread(l, 'eng'));
}

// Uncertain text is shown for correction. The heuristic never guesses a
// replacement for a name, a number or a negation.
export function needsReview(lines, fragmented, lang) {
  if (lang !== 'eng' || !lines.length) return false;
  const text = lines.map((l) => l.source).join(' ');
  const letters = (text.match(/[a-z]/gi) || []).length;
  if (fragmented && letters < 3) return true;
  const tokens = text.match(/[a-z0-9]+/gi) || [];
  const suspect = tokens.filter((s) =>
    /[a-z][A-Z][a-z]|[bcdfghjklmnpqrstvwxz]{5}|[a-z]{2}\d|\d[a-z]{2}/.test(s)
  );
  const mean = lines.reduce((a, l) => a + l.confidence, 0) / lines.length;
  return (
    (tokens.length >= 7 && mean < 93 && suspect.length >= Math.max(2, tokens.length * 0.055)) ||
    (mean < 72 && letters > 16 && tokens.length > 5) ||
    (fragmented && mean < 82 && tokens.length >= 4)
  );
}
