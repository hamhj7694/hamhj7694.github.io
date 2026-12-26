import { signTranslation } from '../engines.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { latestQueue, motionRatio, shouldRead, preferStill } from '../flow.js';
import { asLines, chooseLines, fillPageGaps } from '../precision.js';
import { files, total, verify } from '../pack.js';
import {
  rejectPatternNoise,
  videoCrop,
  movingLines,
  sceneText,
  combineSigns,
  novelLabels
} from '../vision.js';
import { ScanDocument } from '../../document.js';

const root = new URL('../', import.meta.url);
const source = (path) => readFile(new URL(path, root), 'utf8');
const row = (source, confidence = 90) => ({ source, confidence, scores: [] });

test('the active translation and latest pending revision survive', async () => {
  const calls = [];
  const gate = Promise.withResolvers();
  const submit = latestQueue(async (x) => {
    calls.push(x);
    if (x === 1) await gate.promise;
  }, assert.fail);
  const first = submit(1);
  await submit(2);
  await submit(3);
  gate.resolve();
  await first;
  assert.deepEqual(calls, [1, 3]);
});
test('motion defers work and static input is throttled', () => {
  const state = { moving: true, waiting: true, last: 0 };
  assert.equal(shouldRead(state, false, 500), false);
  state.moving = false;
  assert.equal(shouldRead(state, false, 520), true);
  assert.equal(shouldRead(state, false, 1100), false);
  assert.equal(shouldRead(state, true, 1100), true);
  assert.equal(motionRatio([0, 51, 0, 0], [0, 254, 0, 0]), 1);
});
test('portrait view preserves crop and zoom', () => {
  const crop = videoCrop(
    { videoWidth: 1920, videoHeight: 1080, readyState: 4, dataset: { cropZoom: 2 } },
    { clientWidth: 360, clientHeight: 720 }
  );
  assert.deepEqual(crop, { x: 825, y: 270, width: 270, height: 540 });
});
test('a blurred larger still must not displace a sharp preview', () => {
  const frame = { width: 720, height: 1280 },
    still = { width: 1440, height: 2560 };
  assert.equal(preferStill(frame, still, 8, 2), false);
  assert.equal(preferStill(frame, still, 8, 8), true);
});
test('mixed background strokes are distinct from confident digits', () => {
  const mixed = { low: 50, high: 205 };
  assert.deepEqual(rejectPatternNoise([row('11110', 45), row('000', 46)], mixed), []);
  assert.equal(rejectPatternNoise([row('11110', 92)], mixed).length, 1);
  assert.equal(rejectPatternNoise([row('11110', 45)], { low: 180, high: 220 }).length, 1);
  assert.equal(rejectPatternNoise([row('A-11110', 49)], mixed).length, 1);
});
test('detector boxes are normalized and low-scoring decorations removed', () => {
  const item = {
    text: 'Gate 7',
    score: 0.96,
    poly: [
      [12, 10],
      [36, 10],
      [36, 40],
      [12, 40]
    ]
  };
  const lines = asLines([item, { ...item, text: 'III', score: 0.26 }], { width: 48, height: 100 });
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].bbox, { x0: 0.25, x1: 0.75, y0: 0.1, y1: 0.4 });
});
test('amount and negation conflicts require manual review', () => {
  for (const text of ['Do not pay $19.90', 'Do pay $15.90']) {
    const lines = chooseLines([row('Do not pay $15.90')], [row(text)], true);
    assert.match(lines[0].review, /숫자·조건/);
  }
  assert.equal(
    chooseLines([row('No refunds after 24 hours.')], [row('Yes')], false)[0].source,
    'No refunds after 24 hours.'
  );
});
test('two distinct passages survive a revisit, prices remain distinct', () => {
  const doc = new ScanDocument('eng');
  const a = [row('Tickets cost $15.'), row('Keep this receipt.')],
    b = [row('Tickets cost $16.'), row('Exit here.')];
  for (const frame of [a, a, b, a, a]) doc.ingest(frame);
  assert.deepEqual(
    doc.units().map((i) => i.source),
    [...a, ...b].map((i) => i.source)
  );
});
test('only known, complete assets pass integrity checks', async () => {
  assert.equal(total, 56258195);
  for (const f of files) {
    assert.match(f.sha, /^[0-9a-f]{64}$/);
    assert.ok(['paddle-model-ecology.bj.bcebos.com', 'cdn.jsdelivr.net'].includes(new URL(f.url).hostname));
    await assert.rejects(verify(f, new Uint8Array([1])), /크기/);
  }
  const bytes = new Uint8Array([42]);
  const f = { size: 1, sha: createHash('sha256').update(bytes).digest('hex') };
  await verify(f, bytes);
  await assert.rejects(verify(f, new Uint8Array([43])), /무결성/);
});
test('offline shell covers entry points and leaves v13 and models alone', async () => {
  const sw = await source('sw.js');
  const list = JSON.parse(sw.match(/const APP_SHELL = (\[[\s\S]+?\]);/)[1]);
  for (const f of list) await access(new URL(f, root));
  for (const f of [
    'ocr-worker.js',
    'translation-worker.js',
    'bergamot-translator-worker.js',
    'ai/runner.html',
    'reader.html',
    'reader.js',
    'precision.js'
  ])
    assert.ok(list.includes('./' + f), f);
  assert.match(sw, /\^oct-camera-v2-r/);
  assert.doesNotMatch(sw, /offline-camera-translator-v13/);
  const html = await source('index.html');
  const hash = createHash('sha256')
    .update(html.match(/<script type="module">([\s\S]+?)<\/script>/)[1])
    .digest('base64');
  assert.ok(html.includes('sha256-' + hash));
  assert.match(html, /connect-src 'self';/);
  assert.match(await source('reader.html'), /connect-src blob:;/);
  assert.doesNotMatch(await source('reader.js'), /fetch\(/);
  assert.match(await source('install.js'), /data !== 'install'/);
});

test('fewer complete lines can cover out-of-order fragments without hiding an unrelated strong line', () => {
  const fragments = ['returns.', 'The desk', 'accepts', 'until', '5 PM.', 'Open', 'weekdays'].map((t) =>
    row(t, 68)
  );
  const whole = [row('The desk accepts returns.', 97), row('Open weekdays until 5 PM.', 97)];
  assert.equal(chooseLines(fragments, whole, false), whole);
  fragments.push(row('No cash', 96));
  assert.equal(chooseLines(fragments, whole, false), fragments);
});

test('slow panning periodically starts OCR but fast transitions do not', () => {
  const state = { moving: true, movement: 0.07, waiting: true, last: 0 };
  assert.equal(shouldRead(state, false, 320), false);
  assert.equal(shouldRead(state, false, 1100), true);
  assert.equal(shouldRead(state, true, 1300), false);
  state.movement = 0.75;
  assert.equal(shouldRead(state, true, 4000), false);
});
test('moving views retain readable words but reject weak or clipped fragments', () => {
  const title = row('Image processing');
  const edge = { ...row('cropped'), bbox: { x0: 0, x1: 0.5, y0: 0.4, y1: 0.5 } };
  assert.deepEqual(
    movingLines([
      row('ox'),
      row('noise', 48),
      title,
      edge,
      { ...row('weak title'), scores: [{ confidence: 12 }] }
    ]),
    [title]
  );
  assert.deepEqual(
    movingLines([row('출입 금지')]).map((l) => l.source),
    ['출입 금지']
  );
});
test('a repeated live label stays unique without removing quantities or full clauses', () => {
  const labels = [row('Extraction'), row('Gate 12'), row('Read this whole paragraph.')];
  const group = [...labels, row('Gate 13'), row('extraction')];
  assert.deepEqual(novelLabels(group, [labels]), [labels[1], labels[2], group[3]]);
});
test('many background fragments cannot outrank a short clear sign', () => {
  const leaves = Array.from({ length: 48 }, () => row('xd', 35));
  const sign = [row('TOW-AWAY', 99), row('ZONE', 94)];
  assert.equal(chooseLines(leaves, sign, false), sign);
  assert.deepEqual(sceneText(leaves), []);
  const condition = row('NO REFUNDS', 96);
  const first = [...leaves, condition];
  assert.equal(chooseLines(first, sign, false), first);
  assert.deepEqual(sceneText(first), [condition]);
});
test('stacked sign words need both horizontal and vertical proximity', () => {
  const a = { ...row('NO'), bbox: { x0: 0.1, x1: 0.25, y0: 0.1, y1: 0.16 } };
  const b = { ...row('PARKING'), bbox: { x0: 0.05, x1: 0.33, y0: 0.17, y1: 0.23 } };
  const c = { ...row('PARKING'), bbox: { x0: 0.63, x1: 0.93, y0: 0.17, y1: 0.23 } };
  const pair = combineSigns([a, c, b]);
  assert.equal(pair[0].source, 'NO PARKING');
  assert.deepEqual(pair[0].bbox, { x0: 0.05, x1: 0.33, y0: 0.1, y1: 0.23 });
  assert.deepEqual(combineSigns([a, c]), [a, c]);
  assert.equal(combineSigns([a, { ...b, confidence: 40 }]).length, 2);
  assert.equal(combineSigns([a, { ...b, bbox: { ...b.bbox, y0: 0.7, y1: 0.76 } }]).length, 2);
  assert.equal(combineSigns([a, { ...b, source: 'SMOKE' }]).length, 2);
});
test('a dense page can recover an omitted band without duplicating text already covered', () => {
  const line = (source, y) => ({ ...row(source, 93), bbox: { x0: 0.1, x1: 0.8, y0: y, y1: y + 0.025 } });
  const dense = Array.from({ length: 18 }, (_, i) => line('Text in the margin', i * 0.04 + 0.12));
  const result = fillPageGaps(
    [
      line('First complete line', 0.02),
      line('Duplicate span', 0.12),
      { ...line('Uncertain text', 0.04), confidence: 27 }
    ],
    dense
  );
  assert.equal(result.length, 19);
  assert.equal(result[0].source, 'First complete line');
  assert.ok(result[0].review);
});

test('stacked conditions retain all words and stay in their own column', () => {
  const group = ['DURING', 'STREET', 'CLEANING'].map((s, i) => ({
    ...row(s),
    bbox: { x0: 0.1, x1: 0.44, y0: i * 0.1, y1: i * 0.1 + 0.09 }
  }));
  assert.deepEqual(
    combineSigns(group).map((l) => l.source),
    ['DURING STREET CLEANING']
  );
  group[2].bbox.x0 = 0.6;
  group[2].bbox.x1 = 0.95;
  assert.deepEqual(
    combineSigns(group).map((l) => l.source),
    ['DURING STREET', 'CLEANING']
  );
});

test('the center of an angled word can be below another despite intersecting boxes', () => {
  const lines = ['AFTER', 'OFFICE', 'HOURS'].map((s, i) => ({
    ...row(s),
    bbox: { x0: 0.2, x1: 0.5, y0: 0.2 + i * 0.08, y1: 0.42 + i * 0.08 }
  }));
  assert.equal(combineSigns(lines)[0].source, 'AFTER OFFICE HOURS');
  lines[1].bbox = lines[0].bbox;
  assert.equal(combineSigns(lines)[0].source, 'AFTER');
});

test('standalone sign conditions translate locally and longer qualifications stay intact', () => {
  assert.equal(signTranslation('en-ko', 'DURING SNOW REMOVAL'), '제설 작업 중');
  assert.equal(signTranslation('en-ko', 'No TNC Parking or Waiting'), 'TNC 주차 및 대기 금지');
  assert.equal(signTranslation('en-ko', 'NO BUS STOPPING'), 'BUS 정차 금지');
  assert.equal(signTranslation('en-ko', 'NO PARKING OR WAITING'), '주차 및 대기 금지');
  assert.equal(signTranslation('en-ko', 'DURING SNOW REMOVAL ONLY AFTER 6 PM'), undefined);
  assert.equal(signTranslation('en-ko', 'No TNC Parking except Sunday'), undefined);
  assert.equal(signTranslation('en-ko', 'NO FREE PARKING'), undefined);
  assert.equal(signTranslation('ko-en', '제설 작업 중'), 'DURING SNOW REMOVAL');
});
