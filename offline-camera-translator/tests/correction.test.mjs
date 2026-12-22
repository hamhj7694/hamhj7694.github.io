import { suspectReading } from '../vision.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ScanDocument, photoUnits } from '../document.js';
import { proofread, compatible } from '../correction.js';
import { assets, urlsFor, verified } from '../assets.js';
import { LocalEngine } from '../engines.js';

const line = (source, confidence = 93) => ({ source, confidence });
const correct = (s, n) => proofread(line(s, n));

test('only an unambiguous English visual confusion with context is corrected', () => {
  for (const [raw, expected] of [
    ['The cornpany is open today.', 'The company is open today.'],
    ['Please check the inforrnation.', 'Please check the information.'],
    ['Please read the docurnent.', 'Please read the document.'],
    ['The statlon is closed.', 'The station is closed.'],
    ['The vvindow is open.', 'The window is open.']
  ]) {
    const result = correct(raw);
    assert.equal(result.source, expected);
    assert.equal(result.original, raw);
    assert.equal(result.correction, '영어 철자 교정');
    assert.equal(correct(result.source).correction, '');
  }
});

test('decline context-free guesses, strong single-letter readings and valid look-alikes', () => {
  for (const s of [
    'cornpany',
    'The statlon.',
    'This is a modern modem.',
    'The form is from home.',
    'The model is new.'
  ])
    assert.equal(correct(s).source, s);
  assert.match(correct('The statlon.').review, /철자/);
  assert.equal(correct('The statlon.', 74).source, 'The station.');
});

test('preserve digits, dates, currencies, negation, names, URLs, IDs and emails', () => {
  for (const s of [
    'Item no. A2B-9.',
    'Mr. Cornpany is here.',
    'The Cornpany is open.',
    'The cornpany.io is ready.',
    'Write to cornpany@example.com.',
    'Use https://cornpany.com.',
    'Pay $1O0 on 10/12/2026.',
    'Do n0t leave.',
    'The Novernber date is final.',
    'The price is €59.99.'
  ])
    assert.equal(correct(s, 64).source, s);
  assert.match(correct('Do n0t pay $1O0.').review, /부정 표현/);
  assert.match(correct('Do not pay $100.').review, /금액/);
  assert.match(correct('The Novernber date is final.').review, /철자/);
});

test('Korean reading flags do not rewrite a sentence', () => {
  const source = '오후 3시 이후 출입 금지';
  const r = proofread({ ...line(source), scores: [{ text: '금지', confidence: 31 }] }, 'kor');
  assert.equal(r.source, source);
  assert.match(r.review, /한글/);
});

test('row voting repairs a close reading only after agreement, retains first OCR', () => {
  const d = new ScanDocument('eng');
  const first = 'Visit our statlon.',
    other = 'Visit our station.';
  d.ingest([line(first, 95)]);
  d.ingest([line(other, 94)]);
  assert.equal(d.units()[0].source, first);
  d.ingest([line(other, 94)]);
  const [unit] = d.units();
  assert.equal(unit.source, other);
  assert.equal(unit.original, first);
  assert.equal(unit.correction, '다시 읽어 교정');
  d.ingest([line(first, 65)]);
  assert.equal(d.units()[0].source, other);
  assert.equal(d.units().length, 1);
});
test('a monetary sign, date, code, negation or known word change is not a correction', () => {
  for (const [a, b] of [
    ['$60', '€60'],
    ['35%', '35'],
    ['A24', 'B24'],
    ['May', 'March'],
    ['East', 'West'],
    ['09/11', '09/12'],
    ['before', 'after'],
    ['without', 'with'],
    ['is not', 'is'],
    ['안 됩니다', '됩니다']
  ])
    assert.equal(
      compatible('Tickets are available ' + a + ' today.', 'Tickets are available ' + b + ' today.'),
      false,
      a
    );
});
test('reappearing corrected fragments across unrelated texts keep order and no duplicate', () => {
  const d = new ScanDocument('eng');
  d.ingest([line('Please check the'), line('inforrnation at the station.')]);
  d.ingest([line('A bus is coming.')]);
  d.ingest([]);
  d.ingest([line('Please check the'), line('information at the station.')]);
  const [a, b] = d.units();
  assert.equal(a.original, 'Please check the inforrnation at the station.');
  assert.equal(a.source, 'Please check the information at the station.');
  assert.equal(b.source, 'A bus is coming.');
  assert.equal(d.units().length, 2);
});

test('photo and live share correction and keep per-sentence evidence', () => {
  const raw = 'The cornpany is open.';
  const [photo] = photoUnits([line(raw)], 'eng');
  assert.equal(photo.original, raw);
  assert.equal(photo.source, 'The company is open.');
  const doc = new ScanDocument('eng');
  doc.ingest([line(raw + ' Please check the docurnent.')]);
  const [, b] = doc.units();
  assert.equal(b.source, 'Please check the document.');
  assert.equal(b.original, 'Please check the docurnent.');
});
test('only fixed model URLs can be requested, reject wrong size and digest', async () => {
  for (const v of ['1', 'https://example.com', 'hello', -1, NaN, assets.length, {}])
    assert.throws(() => urlsFor(v));
  assert.equal(new Set(assets.map((x) => x.path)).size, assets.length);
  for (let i = 0; i < assets.length; i++) {
    assert.ok(urlsFor(i).every((s) => /^https:\/\/(?:unpkg\.com|cdn\.jsdelivr\.net)\/[^?&#]+$/.test(s)));
    assert.match(assets[i].digest, /^[a-f0-9]{64}$/);
    assert.equal(await verified(i, new Uint8Array(10)), false);
  }
  assert.equal(await verified(0, new Uint8Array(assets[0].size)), false);
});
test('a scan with an unavailable model fails locally without starting a downloader', async () => {
  const engine = new LocalEngine('en-ko', () => {});
  await assert.rejects(
    engine.prepareTranslation({ signal: new AbortController().signal, report() {} }),
    /저장한 모델/
  );
});
test('translation cache submits only new, corrected sentences', async () => {
  const engine = new LocalEngine('en-ko', () => {});
  const runs = [];
  engine.translator = {
    run: async (lines) => {
      runs.push(lines);
      return lines.map(() => '번역');
    }
  };
  const ctx = { signal: new AbortController().signal };
  const s = correct('Please read the docurnent.').source;
  await engine.translate([s, s], ctx);
  await engine.translate([s, 'New page.'], ctx);
  assert.deepEqual(runs, [['Please read the document.'], ['New page.']]);
});
test('no automatic history writes or external sharing in the reader', async () => {
  const load = (f) => readFile(new URL('../' + f, import.meta.url), 'utf8');
  const page = await load('index.html');
  assert.match(page, /connect-src 'self';/);
  assert.match(page, /form-action 'none';/);
  const app = await load('app.js');
  assert.doesNotMatch(
    app.slice(app.indexOf('async function liveScan'), app.indexOf('async function captureOverlayImage')),
    /saveHistory|fetch\(/
  );
  assert.doesNotMatch(await load('exports.js'), /navigator\.share|fetch\(/);
});

test('a wrong alphabet and a few repeated fragments cannot confirm each other', () => {
  const ko = '네리 10<665 1 비6 입390106.\n이기메이) 400 51×\n090 6[6「10「1ㅠ66.';
  const en = 'Rs LMI ESL\nEME2 UE\nI= d\nOo of\nLC}.';
  assert.equal(suspectReading(ko, [line('이기메이) 400 51×', 41)], 'kor'), true);
  assert.equal(suspectReading(en, [line('I= d', 37), line('Oo of', 54)], 'eng'), true);
  const broken = 'Q\n2 2\n—o Lt\nM7t Z&LIC\nEME2 UE\nI= d\nOoo oo\nLIC}.';
  assert.equal(
    suspectReading(broken, [line('—o Lt', 38), line('EME2 UE', 27), line('I= d', 42), line('Ooo oo', 26)], 'eng'),
    true
  );
  assert.equal(suspectReading('EXIT', [line('EXIT', 43)], 'eng'), false);
  assert.equal(suspectReading('5월 23일', [line('5월 23일', 42)], 'kor'), false);
  assert.equal(suspectReading('Pay $100.', [line('Pay $100.', 41)], 'eng'), false);
  assert.equal(suspectReading('A = 25', [line('A = 25', 90)], 'eng'), false);
  assert.equal(suspectReading('', [], 'eng'), false);
});
