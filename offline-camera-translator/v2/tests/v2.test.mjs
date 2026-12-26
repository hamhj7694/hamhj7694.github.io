import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { latestQueue, motionRatio, shouldRead, preferStill } from '../flow.js';
import { asLines, chooseLines } from '../precision.js';
import { files, total, verify } from '../pack.js';
import { rejectPatternNoise, videoCrop } from '../vision.js';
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
