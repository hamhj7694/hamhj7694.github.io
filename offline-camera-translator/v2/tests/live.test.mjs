import { strayFragments } from '../live.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  cleanLive,
  groupTitles,
  samePixels,
  newLabels,
  primeLive,
  releaseLiveReader,
  readLiveDetail
} from '../live.js';
import { LocalEngine, signTranslation, translationInput, translatedPair } from '../engines.js';
import { ScanDocument } from '../../document.js';

function row(source, x0 = 0.1, x1 = 0.9, y0 = 0.2, confidence = 97) {
  return { source, confidence, bbox: { x0, x1, y0, y1: y0 + 0.05 } };
}
const scan = (state, line, time = 40) => cleanLive([line], state, time, true, true);
test('identical thumbnails skip work but a change in any color channel resumes it', () => {
  const a = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
  assert.equal(samePixels(a, a.slice()), true);
  for (const i of [0, 1, 2, 4, 5, 6]) {
    const b = a.slice();
    b[i]++;
    assert.equal(samePixels(a, b), false);
  }
  assert.equal(samePixels(a, null), false);
});

test('centered title lines are grouped without joining columns or changed prices', () => {
  assert.equal(
    groupTitles([row('THE'), row('CITY GARDENS', 0.15, 0.85, 0.32)])[0].source,
    'THE CITY GARDENS'
  );
  for (const other of [
    row('PLEASE', 0.7, 0.98, 0.3),
    row('CITY GARDENS', 0.1, 0.9, 0.8),
    row('GATE 12', 0.1, 0.9, 0.3),
    row('CLOSED', 0.1, 0.9, 0.3, 56)
  ]) {
    assert.equal(groupTitles([row('THE'), other]).length, 2);
  }
});
test('two directions of a pan use literal overlap, including partial edge words', () => {
  const a = row('Learn about the history of gard', 0.1, 1);
  const b = row('the history of gardens today', 0, 0.9);
  for (const [first, last] of [
    [a, b],
    [b, a]
  ]) {
    const state = {};
    assert.deepEqual(scan(state, first), []);
    const result = scan(state, last, 1600);
    assert.equal(result[0]?.source, 'Learn about the history of gardens today');
    assert.match(result[0].review, /연결/);
  }
});
test('three clipped views need both ends before publishing', () => {
  const state = {};
  assert.deepEqual(scan(state, row('Read a collection of essays', 0.1, 1)), []);
  assert.deepEqual(scan(state, row('collection of essays on modern architecture', 0, 1), 1100), []);
  assert.equal(
    scan(state, row('on modern architecture today', 0, 0.8), 2100)[0]?.source,
    'Read a collection of essays on modern architecture today'
  );
});
test('do not splice expired rows, other columns, conflicting interiors or protected conditions', () => {
  for (const [left, right, y, t] of [
    ['Explore the old public library', 'the old public library downtown', 0.2, 5500],
    ['Explore the old public library', 'the old public library downtown', 0.5, 400],
    ['Call 123 at the public library', 'at the public library tomorrow', 0.2, 400],
    ['Wait outside the public library', 'outside the public library only', 0.2, 400],
    ['Explore the old public library', 'the new public library today', 0.2, 400],
    ['Explore the old public library', 'public library today', 0.2, 400]
  ]) {
    const state = {};
    scan(state, row(left, 0.1, 1));
    assert.deepEqual(scan(state, row(right, 0, 0.9, y), t), []);
  }
  const state = {};
  scan(state, row('First stop at the nearest station', 0.1, 1));
  scan(state, row('Next stop at the nearest station', 0.1, 1), 300);
  assert.deepEqual(scan(state, row('at the nearest station tomorrow', 0, 0.9), 600), []);
});
test('a revisit does not add a second title and labels tolerate spacing around punctuation', () => {
  const doc = new ScanDocument('eng');
  const first = groupTitles([row('THE'), row('GARDEN', 0.1, 0.9, 0.31)]);
  for (const frame of [first, first, [row('Visit the park.')], first]) doc.ingest(frame);
  assert.deepEqual(
    doc.units().map((l) => l.source),
    ['THE GARDEN', 'Visit the park.']
  );
  const group = [
    row('Area: size of shapes'),
    row('Gate 3'),
    row('No stopping'),
    row('Do not remove this label.')
  ];
  const other = [row('Area : size of shapes'), ...group.slice(1)];
  assert.deepEqual(newLabels(other, [group]), other.slice(1));
});
test('no pack is installed or requested during a basic live read', async () => {
  const ctx = { signal: new AbortController().signal };
  primeLive(ctx, () => {});
  assert.equal(await readLiveDetail(null, ctx, () => {}), null);
  releaseLiveReader(ctx);
  assert.equal(ctx.reader, null);
});
test('offline shell includes the isolated live reader and a visible preference', async () => {
  const file = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
  assert.match(await file('sw.js'), /".\/live.js"/);
  assert.match(await file('index.html'), /id="liveDetail"/);
  assert.doesNotMatch(await file('live.js'), /fetch\(|XMLHttpRequest|sendBeacon/);
});
test('uppercase phrases are cased only for the model, not the source or cache', async () => {
  const engine = new LocalEngine('en-ko', () => {}),
    calls = [];
  engine.translator = {
    run: async (input) => {
      calls.push(input);
      return input.map(() => '테스트');
    }
  };
  const ctx = { signal: new AbortController().signal };
  const texts = ['PLEASE USE THE OTHER ENTRANCE', 'NO PARKING', 'PLEASE USE THE OTHER ENTRANCE', 'Room 305'];
  const result = await engine.translate(texts, ctx);
  assert.deepEqual(result, ['테스트', '주차 금지', '테스트', '테스트']);
  await engine.translate(texts, ctx);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['Please use the other entrance', 'Room 305']);
  assert.ok(engine.cache.has(texts[0]));
  assert.equal(translationInput('NO FOOD OR DRINKS ALLOWED'), 'No food or drinks allowed');
  for (const s of [
    'FDA',
    'Gate OPEN',
    'FLIGHT KX462',
    'READ www.test.test',
    'CALL 911',
    'NO TNC',
    'AB-CD-308',
    'Open Mon–Fri'
  ])
    assert.equal(translationInput(s), s);
  assert.ok(translationInput('NASA VISITOR CENTER').startsWith('NASA '));
});
test('weekday ranges must be complete, not initials inside a longer sign', () => {
  assert.equal(signTranslation('en-ko', 'MON-FRI'), '월~금요일');
  assert.equal(signTranslation('en-ko', 'SAT'), '토요일');
  assert.equal(signTranslation('en-ko', 'SAT EXCEPT HOLIDAYS'), undefined);
});
test('a missing negation or changing amount is flagged without fabricating a correction', () => {
  const neg = translatedPair(row('Do not enter the gate.'), '문으로 들어가세요', 'eng');
  assert.match(neg.review, /부정/);
  assert.equal(neg.target, '문으로 들어가세요');
  assert.match(translatedPair(row('Gate 14'), '13번 게이트', 'eng').review, /숫자/);
  assert.ok(!translatedPair(row('NO ENTRY'), '출입 금지', 'eng').translationCheck);
  assert.ok(!translatedPair(row('Room 22'), '22번 방', 'eng').translationCheck);
  assert.ok(!translatedPair(row('No. 5'), '5번', 'eng').translationCheck);
  assert.ok(!translatedPair(row('NO DRINKS'), '', 'eng').translationCheck);
});
test('reverse pan across three views joins both real ends; no boxes are invented', () => {
  const state = {};
  const left = row('Read a collection of essays', 0.1, 1),
    mid = row('collection of essays on modern architecture', 0, 1),
    right = row('on modern architecture today', 0, 0.8);
  assert.deepEqual(scan(state, right), []);
  assert.deepEqual(scan(state, mid, 1000), []);
  const [result] = scan(state, left, 2000);
  assert.equal(result.source, 'Read a collection of essays on modern architecture today');
  assert.deepEqual(result.bbox, left.bbox);
  assert.deepEqual(newLabels([result], [[row(result.source)]]), []);
});
test('uncertain small labels need a second observation, clean signs do not', () => {
  const state = {};
  const rows = ['Yellow', 'Blue', 'Orange', 'Green', 'White'].map((s, i) =>
    row(s, 0.16, 0.62, 0.1 + i * 0.1, i === 0 ? 93 : 100)
  );
  assert.equal(cleanLive(rows, state, 5, true, true).length, 4);
  assert.equal(cleanLive(rows, state, 1020, true, true).length, 5);
  assert.equal(cleanLive(rows, state, 6200, true, true).length, 4);
  assert.equal(
    cleanLive([row('NO'), row('SWIMMING', 0.18, 0.82, 0.27)], {}, 40, true, true)[0].source,
    'NO SWIMMING'
  );
});

test('noisy tiny fragments do not win over well formed signs and lists', () => {
  const lines = ['WET', 'RM', 'TS', 'Vei', '00'].map((s) => row(s, 0.2, 0.7, 0.2, 72));
  assert.equal(strayFragments(lines), true);
  for (const candidate of [
    ['2', '3', '7', '8'],
    ['NO', 'FOOD', 'OR', 'DRINKS'],
    ['AB', 'CD', 'EF', 'GH'],
    ['LL', 'FO', 'NO', 'Tip']
  ]) {
    assert.equal(strayFragments(candidate.map((s) => row(s, 0.1, 0.3, 0.2, 73))), false);
  }
});

test('a high OCR score alone cannot validate mixed fragments and a stray number', () => {
  assert.equal(strayFragments(['CAD', 'LR', 'TP', 'Roo', '10'].map((s) => row(s, 0.2, 0.6, 0.3, 97))), true);
  assert.equal(strayFragments(['NO', 'LEFT', 'TURN', '10'].map((s) => row(s, 0.2, 0.6, 0.3, 97))), false);
});

test('moving poster revisits keep a long label once, while price headings remain anchors', () => {
  const label = row('From wild flowers to summer gardens');
  const old = [[label, row('Tickets'), row('$20')]];
  assert.deepEqual(
    newLabels([label, row('Other exhibits')], old).map((l) => l.source),
    ['Other exhibits']
  );
  assert.deepEqual(
    newLabels([row('Tickets'), row('$25')], old).map((l) => l.source),
    ['Tickets', '$25']
  );
});

test('panning over the same indexed title twice keeps one copy and leaves new conditions alone', () => {
  const headers = ['A7 lab - Institute for Science', 'XYZ-8', '2.4.1 Signal Quality'];
  for (const s of headers) {
    const sections = [[row(s)]];
    const fresh = row('New exhibit');
    assert.deepEqual(newLabels([row(s), fresh], sections), [fresh]);
    for (const next of ['USD 18', 'No refunds', 'Only on Tuesday', '$40']) {
      const rows = [row(s), row(next)];
      assert.deepEqual(newLabels(rows, sections), rows);
    }
  }
  for (const s of ['B2', 'Gate 3', 'P3 no parking', '1.2.2026 Admission', '2.3.4 Open after 9', '88']) {
    assert.deepEqual(newLabels([row(s)], [[row(s)]]), [row(s)]);
  }
  assert.deepEqual(newLabels([row('XYZ-9')], [[row('XYZ-8')]]), [row('XYZ-9')]);
});
