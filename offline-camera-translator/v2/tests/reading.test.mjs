import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { ScanDocument } from '../../document.js';
import { adjustLiveSize, cleanLive, collapseClips, releaseLiveReader } from '../live.js';
import { clearScene, finishScene } from '../precision.js';
import { preferScene, checkSceneRows } from '../vision.js';

const full = 'Students investigate the properties of magnetic fields using a laboratory instrument';
const clip = 'Students investigate the properties of magne using a laboratory instru';
const row = (source, confidence = 95) => ({
  source,
  confidence,
  bbox: { x0: 0.1, y0: 0.3, x1: 0.6, y1: 0.4 }
});
const passage = (...sources) => sources.map((s, id) => ({ id, source: s, section: id > 0 }));
const contents = (items) => items.map((x) => x.source);

test('two boundaries of a clipped title can match an intact title in either visit order', () => {
  for (const data of [passage(full, clip), passage(clip, full)]) {
    const kept = collapseClips(data);
    assert.deepEqual(contents(kept), [full]);
    assert.equal(kept[0].clip, clip);
    assert.equal(kept[0].section, false);
    assert.equal(data.length, 2);
  }
});
test('do not collapse ambiguous, edited or same-section lines', () => {
  const items = passage(full, clip);
  assert.equal(collapseClips(items, new Map([[1, ['edited']]])), items);
  assert.equal(collapseClips(passage(full, clip, full)).length, 3);
  items[1].section = false;
  assert.equal(collapseClips(items), items);
});
test('never treat changed quantities, restrictions or an intact other ending as a cut', () => {
  for (const extra of ['no ', 'only ', 'not ', '25 ', 'less ', 'after ', 'without ', 'Monday ']) {
    const items = passage(extra + full, extra + clip);
    assert.equal(collapseClips(items), items);
  }
  const items = passage(full, full.replace('instrument', 'device'), full.replace('fields', 'flux'));
  assert.equal(collapseClips(items), items);
});
test('a hidden section start is carried to its first remaining sentence', () => {
  const items = passage(full, clip);
  items.push({ source: 'Next paragraph.' });
  assert.equal(collapseClips(items)[1].section, true);
});
test('one slow startup does not downgrade every subsequent camera frame', () => {
  const ctx = {};
  assert.equal(adjustLiveSize(ctx, 7200), undefined);
  assert.equal(adjustLiveSize(ctx, 2850), undefined);
  assert.ok(!ctx.compact);
  releaseLiveReader(ctx);
  assert.equal(adjustLiveSize(ctx, 5100), undefined);
  assert.equal(adjustLiveSize(ctx, 3100), 'reduce');
});
test('camera backs off before retiring a slow worker and recovers only with sustained headroom', () => {
  const ctx = { sampledLiveReader: true };
  assert.equal(adjustLiveSize(ctx, 4100), 'reduce');
  assert.equal(ctx.compact, true);
  assert.equal(adjustLiveSize(ctx, 3500), undefined);
  assert.equal(adjustLiveSize(ctx, 3100), undefined);
  for (const ms of [450, 480, 1200, 910, 960]) assert.equal(adjustLiveSize(ctx, ms), undefined);
  assert.equal(adjustLiveSize(ctx, 750), 'restore');
  assert.equal(ctx.compact, false);
  assert.equal(adjustLiveSize(ctx, 3400), 'reduce');
  adjustLiveSize(ctx, 3900);
  assert.equal(adjustLiveSize(ctx, 3750), 'fallback');
});
test('automatic fast path excludes paper, crops, missing pack and explicit precision passes', () => {
  const scene = { light: 0.28, total: 40000, w: 1000, h: 680 };
  const ctx = { hasDetail: true };
  assert.equal(preferScene(scene, ctx), true);
  for (const options of [{ area: true }, { hasDetail: false }, { fullDetail: true }])
    assert.equal(preferScene(scene, { ...ctx, ...options }), false);
  assert.equal(preferScene({ ...scene, light: 0.72 }, ctx), false);
  assert.equal(preferScene({}, ctx), false);
});
test('require two strong words, legible boxes and distinct evidence before skipping the full reread', () => {
  const rows = [row('NO'), row('PARKING'), row('ZONE')];
  assert.equal(clearScene(rows), true);
  assert.equal(clearScene([row('NO'), row('PARKING')]), false);
  assert.equal(clearScene([...rows, row('fee', 63)]), false);
  assert.equal(clearScene(Array(15).fill(row('sentence'))), false);
  assert.equal(clearScene([...rows, { ...row('tiny'), bbox: { y0: 0, y1: 0.009 } }]), false);
});
test('two strong labels do not trigger extra reads and numbers still require checking', async () => {
  const lines = [row('Visitor'), row('Parking'), row('25 USD')];
  const ctx = { signal: new AbortController().signal };
  assert.equal(await finishScene({}, {}, lines, ctx), lines);
  assert.match(lines[2].review, /숫자/);
  assert.equal(lines[0].review, undefined);
});
test('checking a weak crop cannot replace the original digits or swallow cancellation', async () => {
  const original = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
  try {
    const c = new AbortController(),
      ctx = { signal: c.signal, report() {} };
    const input = { width: 1600, height: 1300 };
    const line = row('18 USD', 81);
    const result = await checkSceneRows({ recognize: async () => ({ text: '16 USD' }) }, input, [line], ctx);
    assert.equal(result, 1);
    assert.equal(line.source, '18 USD');
    assert.match(line.review, /판독/);
    await assert.rejects(
      checkSceneRows(
        {
          recognize: async () => {
            c.abort();
            return {};
          }
        },
        input,
        [line],
        ctx
      ),
      /abort/i
    );
  } finally {
    globalThis.document = original;
  }
});
test('cache activation drops numeric and dotted predecessors only, preserving packs and adjacent applications', async () => {
  const events = {},
    removed = [];
  const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  const names = [
    'oct-camera-v2-r6',
    'oct-camera-v2-r6.1',
    'oct-camera-v2-r7',
    'oct-camera-v2-r7.1',
    'oct-photo-paddle-042-r1',
    'other-app'
  ];
  vm.runInNewContext(source, {
    self: {
      location: { href: 'https://example.test/v2/sw.js' },
      addEventListener: (type, f) => (events[type] = f),
      clients: { claim() {} }
    },
    caches: { keys: async () => names, delete: async (n) => removed.push(n) },
    URL
  });
  await new Promise((resolve) => events.activate({ waitUntil: resolve }));
  assert.deepEqual(removed, names.slice(0, 3));
});

test('a narrow margin and a matching lower line preserve title order without accepting cut text', () => {
  const intro = {
    ...row('Searching for connections between', 99),
    bbox: { x0: 0.009, x1: 0.7, y0: 0.2, y1: 0.23 }
  };
  const next = {
    ...row('different languages and people', 99),
    bbox: { x0: 0.08, x1: 0.65, y0: 0.231, y1: 0.26 }
  };
  const clean = (a, b) => cleanLive([a, b], {}, 40, true, true);
  const doc = new ScanDocument('eng');
  doc.ingest(clean(intro, next));
  assert.deepEqual(contents(doc.units()), [intro.source + ' ' + next.source]);
  assert.equal(clean({ ...intro, bbox: { ...intro.bbox, x0: 0 } }, next).length, 1);
  assert.equal(clean(intro, { ...next, bbox: { ...next.bbox, x0: 0.73, x1: 0.95 } }).length, 1);
  assert.equal(clean(intro, { ...next, source: 'only staff may use this door' }).length, 1);
});
