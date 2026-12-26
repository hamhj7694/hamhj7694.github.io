import test from 'node:test';
import assert from 'node:assert/strict';
import { pagePlan, paperView } from '../paper.js';
import { columnsOf, printUnits, needsReview } from '../print.js';
import { writingFiles, writingModel, files } from '../pack.js';
import { LocalEngine } from '../engines.js';

function row(source, x, y, w = 0.37, h = 0.037, group) {
  return { source, confidence: 95, scores: [], bbox: { x0: x, y0: y, x1: x + w, y1: y + h }, group };
}
const dense = {
  r: { angle: 0, lift: 1, peak: 1.1, bands: 40 },
  v: { peak: 1, bands: 35 },
  trans: 41510,
  up: 37000,
  total: 120000,
  light: 0.72,
  w: 830,
  h: 1000
};
test('dense print, low contrast scenes and large slopes use distinct paths', () => {
  assert.equal(pagePlan({}), null);
  assert.equal(pagePlan({ ...dense, light: 0.18 }), null);
  assert.equal(pagePlan(dense).news, true);
  assert.equal(pagePlan({ ...dense, r: { ...dense.r, angle: -18, lift: 1.28 } }).angle, -18);
  assert.equal(pagePlan({ ...dense, v: { peak: 1.4, bands: 82 } }).angle, 90);
});
test('rotated photo bounds map back to the original visible image', () => {
  const prev = globalThis.document;
  try {
    globalThis.document = {
      createElement: () => ({
        getContext: () => ({ fillRect() {}, translate() {}, rotate() {}, drawImage() {} })
      })
    };
    const p = paperView({ width: 1200, height: 800 }, 90, 600);
    assert.deepEqual([p.image.width, p.image.height], [400, 600]);
    const [l] = p.restore([row('a', 0, 0, 0.25, 0.5)]);
    assert.ok(Math.abs(l.bbox.x0 - 0.5) < 1e-6 && Math.abs(l.bbox.y1 - 0.25) < 1e-6);
    assert.equal(l.layout.x0, 0);
  } finally {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  }
});
test('parallel text columns read vertically and a title crosses the gutter only once', () => {
  const body = [0, 1, 2, 3].flatMap((i) => [
    row('Left ' + i + '.', 0.05, 0.25 + i * 0.05),
    row('Right ' + i + '.', 0.55, 0.25 + i * 0.05)
  ]);
  assert.equal(columnsOf(body).length, 2);
  const result = printUnits([
    row('REPORT', 0.42, 0.03, 0.36, 0.07),
    row('SCIENCE', 0.05, 0.03, 0.35, 0.07),
    ...body
  ]);
  assert.deepEqual(
    result.map((l) => l.source),
    [
      'SCIENCE REPORT',
      'Left 0.',
      'Left 1.',
      'Left 2.',
      'Left 3.',
      'Right 0.',
      'Right 1.',
      'Right 2.',
      'Right 3.'
    ]
  );
});
test('wrap proper names, repair a soft hyphen and retain genuine margin numbers', () => {
  const lines = [
    row('The New', 0.2, 0.2, 0.6, 0.04, 0),
    row('York library stores the docu-', 0.2, 0.25, 0.6, 0.04, 0),
    row('ments in one place.', 0.2, 0.3, 0.5, 0.04, 0),
    row('239', 0.02, 0.1, 0.072, 0.04, 1)
  ];
  const result = printUnits(lines);
  assert.equal(result[0].source, 'The New York library stores the documents in one place.');
  assert.equal(result.at(-1).source, '239');
  assert.ok(result.at(-1).review);
  assert.ok(result[0].bbox.y1 > 0.33);
});
test('never attach separate article blocks or invent a continuation', () => {
  const a = printUnits([
    row('Please keep', 0.1, 0.2, 0.56, 0.04, 1),
    row('our gate open', 0.1, 0.25, 0.55, 0.04, 2)
  ]);
  assert.equal(a.length, 2);
});
test('low-confidence prose gets a review before translation, unlike a clear sign', () => {
  assert.ok(
    needsReview([{ source: 'Strnge wriTng is not legible to you here.', confidence: 52 }], false, 'eng')
  );
  assert.equal(needsReview([row('NO PARKING', 0.2, 0.3)], false, 'eng'), false);
  assert.equal(needsReview([row('서울', 0.2, 0.3)], true, 'kor'), false);
});
test('writing shares only the detector and runtime, never the default weights', () => {
  assert.ok(!files.includes(writingModel));
  assert.equal(writingFiles.filter((f) => f.name.endsWith('_rec.tar')).length, 1);
  assert.deepEqual(
    writingFiles.filter((f) => !files.includes(f)),
    [writingModel]
  );
  assert.equal(
    writingFiles.reduce((n, f) => n + f.size, 0),
    59514515
  );
});
test('a single photo deadline releases its OCR worker with no duplicate job', async () => {
  const e = new LocalEngine('en-ko', () => {});
  let calls = 0,
    stops = 0;
  e.ocr = {
    recognize() {
      calls++;
      return new Promise(() => {});
    },
    terminate() {
      stops++;
    }
  };
  e.ocrPersisted = true;
  await assert.rejects(e.recognize({}, 3, new AbortController().signal, false, 8), /시간 초과/);
  assert.equal(calls, 1);
  assert.equal(stops, 1);
  assert.equal(e.ocr, null);
});
