import test from 'node:test';
import assert from 'node:assert/strict';
import { ScanDocument, photoUnits } from '../document.js';

function frame(strings, score = 95) {
  return strings.map((source, i) => ({
    source,
    confidence: score,
    bbox: { x0: 0.07, x1: 0.8, y0: 0.1 + i * 0.035, y1: 0.12 + i * 0.035 }
  }));
}
function scan(...frames) {
  const d = new ScanDocument('eng');
  for (const f of frames) d.ingest(frame(f));
  return d;
}
const original = d => d.units().map(t => t.source);
const museum = [
  'Visitors must show',
  'their tickets at the entrance.',
  'Children under six',
  'can enter for free.',
  'Please keep your ticket',
  'until you leave the museum.'
];
const complete = [
  'Visitors must show their tickets at the entrance.',
  'Children under six can enter for free.',
  'Please keep your ticket until you leave the museum.'
];
test('middle, down, up; no duplicate on a reverse pass or a blank', () => {
  const d = scan(museum.slice(1, 4), museum.slice(2), museum.slice(0, 4));
  assert.deepEqual(original(d), complete);
  const rev = d.revision;
  for (let i = 0; i < 8; i++) {
    d.ingest([]);
    d.ingest(frame(museum.slice(2)).reverse());
    d.ingest(frame(museum.slice(0, 3)));
  }
  assert.equal(d.revision, rev);
});
test('unrelated detour then return to any earlier line or block', () => {
  const stack = [...museum];
  const d = scan(stack, ['The station closes tonight.'], ['The library is open.']);
  for (const f of [[stack[2]], stack, [complete[0]], ['The library is open.']]) d.ingest(frame(f));
  assert.deepEqual(original(d), [...complete, 'The station closes tonight.', 'The library is open.']);
  assert.equal(d.sections.length, 3);
});
test('unconnected passages stay separate until a bridging view', () => {
  const d = scan(museum.slice(4), museum.slice(0, 3));
  assert.equal(d.sections.length, 2);
  d.ingest(frame(museum.slice(1, 5)));
  assert.deepEqual(original(d), complete);
  assert.equal(d.sections.length, 1);
});
test('a missed interior line can be filled later; partial rescans never erase it', () => {
  const d = scan([museum[0], museum[2], museum[3]], museum.slice(0, 4), [museum[0], museum[2], museum[3]]);
  assert.deepEqual(original(d), complete.slice(0, 2));
});
test('real repeated text and identical headings in distinct contexts', () => {
  const list = ['Stop.', 'Check your ticket.', 'Stop.', 'Open the door.'];
  assert.deepEqual(original(scan(list, list.slice(2), ['Stop.'], list)), list);
  const a = ['Reception is open.', 'Please wait here.', 'Bring a ticket.'];
  const b = ['The clinic is closed.', 'Please wait here.', 'Call the desk.'];
  assert.deepEqual(original(scan(a, b, ['Please wait here.'], a)), [...a, ...b]);
});
test('different numeric values or negation do not collapse', () => {
  const rows = [
    'Entry costs $15.',
    'Entry costs $16.',
    'This pass is valid on all trains.',
    'This pass is not valid on all trains.'
  ];
  assert.deepEqual(original(scan(...rows.map(x => [x]))), rows);
});
test('an OCR typo can be replaced by a higher confidence reread', () => {
  const d = new ScanDocument('eng');
  d.ingest(frame(['The statlon will be closed.'], 67));
  d.ingest(frame(['The station will be closed.'], 96));
  d.ingest(frame(['The statlon will be closed.'], 70));
  assert.deepEqual(original(d), ['The station will be closed.']);
});
test('low confidence OCR noise requires confirmation', () => {
  const d = new ScanDocument('eng');
  const lines = frame(['Keep the door closed.'], 42);
  d.ingest(lines);
  assert.equal(d.units().length, 0);
  d.ingest(lines);
  assert.equal(d.units().length, 1);
});
test('line joins respect hyphenation, punctuation, distinct titles, paragraph gaps', () => {
  const d = scan(['An inter-', 'national museum. Dr. Kim is here.', 'Opening Hours', 'Ticket Prices']);
  assert.deepEqual(original(d), [
    'An international museum.',
    'Dr. Kim is here.',
    'Opening Hours',
    'Ticket Prices'
  ]);
  const f = frame(['First fragment', 'another sign']);
  f[1].bbox.y0 = 0.42;
  f[1].bbox.y1 = 0.45;
  assert.equal(photoUnits(f, 'eng').length, 2);
});
test('two partial views of a printed line can join at a unique phrase', () => {
  const d = scan(['Please keep your ticket until'], ['your ticket until you leave the museum.']);
  assert.deepEqual(original(d), [complete[2]]);
});
test('Korean spacing changes and sentence boundaries', () => {
  const d = new ScanDocument('kor');
  d.ingest(frame(['도서관을 나갈 때까지', '입장권을 보관하세요.', '다음에 또 만나요.']));
  d.ingest(frame(['입장권을 보관하세요.', '다음에 또 만나요.']));
  d.ingest(frame(['다음에  또만나요.']));
  assert.deepEqual(original(d), ['도서관을 나갈 때까지 입장권을 보관하세요.', '다음에 또 만나요.']);
});
test('photo units cover both source rows without merging independent captions', () => {
  const p = photoUnits(frame(museum), 'eng');
  assert.deepEqual(
    p.map(x => x.source),
    complete
  );
  assert.ok(p[0].bbox.y1 > 0.15);
  const signs = ['Welcome to Seoul', 'Please close the door', 'Thank you'];
  assert.deepEqual(
    photoUnits(frame(signs), 'eng').map(x => x.source),
    signs
  );
});
test('longer than the translation cache; revisit an early sentence and a middle passage', () => {
  const lines = Array.from({ length: 430 }, (_, i) => 'The train will stop at platform ' + (i + 1) + '.');
  const d = new ScanDocument('eng');
  for (let i = 0; i < lines.length; i += 8) d.ingest(frame(lines.slice(i, i + 12)));
  for (const i of [0, 398, 102, 25, 208, 1, 0]) d.ingest(frame(lines.slice(i, i + 8)));
  assert.deepEqual(original(d), lines);
});
test('two non-overlapping columns retain reading order', () => {
  const left = frame(['We stopped', 'at the bridge.', 'The path was long.']);
  const right = frame(['Then we waited', 'for the last train.', 'We arrived at noon.']);
  left.forEach(l => (l.bbox.x1 = 0.43));
  right.forEach(l => {
    l.bbox.x0 = 0.54;
    l.bbox.x1 = 0.98;
  });
  const d = new ScanDocument('eng');
  d.ingest([...right, ...left]);
  assert.deepEqual(original(d), [
    'We stopped at the bridge.',
    'The path was long.',
    'Then we waited for the last train.',
    'We arrived at noon.'
  ]);
});
test('returning with different wrapping cannot add the same paragraph', () => {
  const a = ['We visited the park.', 'The children stayed', 'until sunset.'];
  const b = ['We visited the park.', 'The children stayed until sunset.'];
  assert.deepEqual(original(scan(a, b, a, b)), b);
});
test('pan across two pages with a single shared boundary and revisit it', () => {
  const a = ['One step.', 'Next stop.'],
    b = ['Next stop.', 'Last step.'];
  assert.deepEqual(original(scan(a, b, b, a)), ['One step.', 'Next stop.', 'Last step.']);
});
test('a clipped first row followed by known lines must not duplicate the passage', () => {
  const a = [
    'First stop.',
    'This is the library entrance.',
    'The next stop is far away.',
    'Please check your map.'
  ];
  const b = ['library entrance.', ...a.slice(2), 'Thank you for visiting.'];
  assert.deepEqual(original(scan(a, b)), [...a, b.at(-1)]);
});
test('currency, percentages, deadlines and platform labels must stay distinct', () => {
  for (const pair of [
    ['The fare is $25.', 'The fare is €25.'],
    ['Check the price of the item at 35%.', 'Check the price of the item at 35.'],
    ['The price is $1.99.', 'The price is $199.'],
    ['Please go to platform A.', 'Please go to platform B.']
  ]) {
    assert.deepEqual(original(scan([pair[0]], [pair[1]])), pair);
  }
});
test('stop identical sentence in a different document from leaking between sessions', () => {
  assert.deepEqual(original(scan(museum)), complete);
  assert.deepEqual(original(scan([complete[1]])), [complete[1]]);
});
