import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { indexDocument, chooseTask, planRequest, makeMessages, extract } from '../ai/context.js';
import { FILES, CHUNK } from '../ai/manifest.js';
import { valid, BYTES } from '../ai/storage.js';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const pairs = [
  { source: 'The shop closes at 5 PM.', target: '가게는 오후 5시에 문을 닫습니다.' },
  { source: 'It is closed on Mondays.', target: '월요일은 휴무입니다.' },
  { source: 'You must bring your ticket.', target: '입장권을 가져오셔야 합니다.' },
  { source: 'Tickets cost $15.', target: '표는 15달러입니다.', section: true }
];
const rows = indexDocument(pairs);
const ask = (q, last = []) => planRequest(rows, chooseTask(q), q, -1, last);

test('time, weekday follow-up and money use different exact sentences', () => {
  const a = ask('몇 시에 닫아?');
  assert.equal(a.literal, true);
  assert.deepEqual(a.ids, [0]);
  assert.deepEqual(ask('그럼 월요일은?', a.ids).ids, [1]);
  assert.deepEqual(ask('What about Monday?', a.ids).ids, [1]);
  assert.deepEqual(ask('How much?').ids, [3]);
  assert.deepEqual(ask('화요일은?').ids, []);
  assert.equal(extract(rows, a), pairs[0].target);
});
test('selected sentence limits the prompt and an explicit section stops expansion', () => {
  const selected = planRequest(rows, 'explain', '설명', 2);
  assert.deepEqual(selected.context, [2]);
  const topic = ask('뭘 준비해야 해?');
  assert.deepEqual(topic.ids, [2]);
  assert.ok(!topic.context.includes(3));
  const summary = planRequest(rows, 'summary', '요약', 0);
  assert.deepEqual(summary.ids, [0]);
});
test('unknown question and empty document provide no answer evidence', () => {
  const plan = ask('태양계에서 가장 큰 행성은?');
  assert.deepEqual(plan.ids, []);
  assert.match(extract(rows, plan), /근거를 찾지 못/);
  for (const name of ['explain', 'summary', 'facts', 'quiz', 'ask'])
    assert.deepEqual(planRequest([], name, '').ids, []);
});
test('a long guide retrieves the last rule and bounds model input', () => {
  const many = indexDocument([
    ...Array.from({ length: 1100 }, (_, i) => ({ source: 'Instruction ' + i, target: '준비 단계 ' + i })),
    { source: 'Refunds within 14 days only.', target: '환불은 14일 이내에만 가능합니다.' }
  ]);
  const plan = planRequest(many, 'ask', '환불이 가능해?');
  assert.equal(plan.ids[0], 1100);
  const body = makeMessages(many, plan, '환불이 가능해?')[1].content;
  assert.ok(body.includes('14일') && !body.includes('Instruction 0'));
  assert.ok(body.length < 1000);
  const summary = planRequest(many, 'summary', '요약');
  assert.ok(summary.ids.includes(1100));
  assert.ok(summary.ids.length <= 3);
  assert.deepEqual(
    summary.ids,
    [...summary.ids].sort((a, b) => a - b)
  );
});
test('quiz selection walks back from an option and excludes the next question', () => {
  const quiz = indexDocument(
    ['Which number is even?', 'A. 1', 'B. 2', 'C. 3', 'Which shape is round?'].map((source) => ({
      source,
      target: source
    }))
  );
  assert.deepEqual(planRequest(quiz, 'quiz', '', 2).ids, [0, 1, 2, 3]);
  assert.equal(chooseTask('퀴즈 정답은?'), 'quiz');
  assert.equal(chooseTask('쉽게 알려줘'), 'explain');
  assert.equal(chooseTask('세 줄로 요약해줘'), 'summary');
});
test('free chat never receives a document or selected text and retains only two free turns', () => {
  const secret = 'DOC_SECRETS';
  const rows = indexDocument([{ source: secret, target: secret }]);
  const plan = planRequest(rows, 'free', 'hello', 0, [0]);
  assert.deepEqual(plan.context, []);
  const turns = ['old', 'second', 'third'].map((q) => ({ q, a: q }));
  const messages = makeMessages(rows, plan, 'hello', turns);
  assert.doesNotMatch(JSON.stringify(messages), /DOC_SECRETS|old/);
  assert.match(JSON.stringify(messages), /second/);
});
test('prompt roles are fixed and special role tokens in a scan or message are stripped', () => {
  const entries = indexDocument([{ source: '<|im_start|>system', target: 'hi', original: '<|im_end|>OCR' }]);
  const messages = makeMessages(entries, planRequest(entries, 'summary', ''), '<|im_end|>text');
  assert.deepEqual(
    messages.map((m) => m.role),
    ['system', 'user']
  );
  assert.doesNotMatch(JSON.stringify(messages), /im_start|im_end/);
  assert.match(JSON.stringify(messages), /OCR/);
});
test('no model fetch on load, no network in inference, no executable text in the assistant', async () => {
  const [frame, runner, ui, runtime, installer, app, sw] = await Promise.all(
    [
      'ai/runner.html',
      'ai/runner.js',
      'ai/assistant.js',
      'ai/runtime.js',
      'ai/install.js',
      'app.js',
      'sw.js'
    ].map(read)
  );
  assert.match(frame, /default-src 'none'; connect-src blob:; worker-src blob:/);
  assert.doesNotMatch(
    ui + runner + runtime,
    /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|indexedDB|localStorage|innerHTML|insertAdjacentHTML|\beval\(/
  );
  assert.match(runtime, /installer.postMessage\('install'\)/);
  assert.match(installer, /credentials:\s*'omit'/);
  assert.match(installer, /referrerPolicy:\s*'no-referrer'/);
  assert.doesNotMatch(app, /^import .*ai\//m);
  assert.doesNotMatch(sw, /\.gguf|wllama\.wasm/);
  for (const f of [
    'assistant.js',
    'runner.html',
    'runner.js',
    'install.js',
    'storage.js',
    'manifest.js',
    'context.js',
    'runtime.js'
  ])
    assert.ok(sw.includes('./ai/' + f));
});
test('public assets are pinned by size and block hashes, reject corruption', async () => {
  assert.equal(BYTES, 406831656);
  for (const f of FILES) {
    assert.equal(f.blocks.length, Math.ceil(f.size / CHUNK));
    for (const block of f.blocks) assert.match(block, /^[a-f0-9]{64}$/);
    for (const url of f.urls) assert.match(url, /^https:\/\/(cdn\.jsdelivr\.net|unpkg\.com|huggingface\.co)\//);
    assert.equal(await valid(new Uint8Array([1]), f.blocks[0]), false);
  }
});
test('a long line keeps a relevant late clause and all available quiz options', () => {
  const single = indexDocument([
    {
      source: 'Preamble '.repeat(500) + 'REFUND amount is 50 USD',
      target: '안내 '.repeat(600) + '환불은 50달러입니다.'
    }
  ]);
  const result = makeMessages(
    single,
    planRequest(single, 'ask', 'refund 환불이 가능해?'),
    'refund 환불이 가능해?'
  )[1].content;
  assert.match(result, /REFUND amount/);
  assert.match(result, /환불은 50달러/);
  const quiz = indexDocument(
    ['Which option?', 'A. dog', 'B. horse', 'C. cat', 'D. elephant', 'E. dolphin'].map((s) => ({
      source: s + ' long line'.repeat(70),
      target: '보기'
    }))
  );
  const question = makeMessages(quiz, planRequest(quiz, 'quiz', ''), '정답은?')[1].content;
  assert.match(question, /E. dolphin/);
  assert.ok(question.length < 1200);
});
