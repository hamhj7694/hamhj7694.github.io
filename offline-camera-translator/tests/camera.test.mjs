import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, access } from 'node:fs/promises';
import { normalize, suspectReading, videoCrop } from '../vision.js';
import { photoPrompt, photoResult } from '../ai/vision-response.js';
import { useKoreanDraft } from '../ai/context.js';
import { coversStrongLines } from '../vision.js';
import { estimateSkew, localBackground } from '../page.js';
import { requestCamera, sensorRegion } from '../camera.js';
import { LocalEngine } from '../engines.js';
import { ScanDocument, photoUnits } from '../document.js';
import { proofread } from '../correction.js';
import { visionPack } from '../ai/vision-manifest.js';
import { CHUNK } from '../ai/manifest.js';
import { SCOPE } from '../ai/storage.js';

const read = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');
const canvas = { width: 400, height: 650 };
const values = ['104805', '2026-12-23', '$128.50'];
const row = (text, i) => ({
  text,
  confidence: 95,
  bbox: { x0: 12, x1: 225, y0: 45 * i + 5, y1: 45 * i + 31 }
});
const linesFor = (texts) => normalize({ blocks: [{ paragraphs: [{ lines: texts.map(row) }] }] }, canvas);
const ctx = () => ({ signal: new AbortController().signal, report() {} });
test('standalone amounts survive OCR, photo grouping, repeated live scans and translation verbatim', async () => {
  const lines = linesFor(values);
  assert.equal(suspectReading(values.join('\n'), lines, 'eng'), false);
  const d = new ScanDocument('eng');
  d.ingest(lines);
  d.ingest(lines);
  const model = new LocalEngine('en-ko', () => {});
  for (const grouped of [d.units(), photoUnits(lines, 'eng')]) {
    const text = grouped.map((l) => l.source);
    assert.deepEqual(text, values);
    assert.deepEqual(await model.translate(text, ctx()), values);
  }
  assert.deepEqual(
    linesFor(['*', '----', '...']).map((r) => r.source),
    []
  );
});
test('short signs only bypass the model on a full match', async () => {
  const engine = new LocalEngine('en-ko', () => {});
  const inputs = [];
  engine.translator = {
    async run(lines) {
      inputs.push(...lines);
      return ['문장'];
    }
  };
  assert.deepEqual(await engine.translate(['EXIT', 'EXIT 42', '$45.00'], ctx()), ['출구', '문장', '$45.00']);
  assert.deepEqual(inputs, ['EXIT 42']);
});
test('joined subject and verb require a known complement, retaining the OCR source', () => {
  const source = 'Thereare no more tickets.';
  const fixed = proofread({ source }, 'eng');
  assert.equal(fixed.source, 'There are no more tickets.');
  assert.equal(fixed.original, source);
  for (const s of ['ITIS is a company.', 'Itis Systems Ltd.', 'Use Itis here.', 'Itis-365', 'Theater']) {
    assert.equal(proofread({ source: s }, 'eng').source, s);
  }
});
test('estimate page skew in either direction and keep flat sheets still', () => {
  for (const theta of [-7, 0, 5]) {
    const points = [];
    for (let y = 60; y <= 320; y += 40)
      for (let x = 40; x <= 440; x++) {
        const v = Math.round(y + (x - 240) * Math.tan((theta * Math.PI) / 180));
        points.push(v * 500 + x);
      }
    assert.ok(Math.abs(estimateSkew(points, 500, 400) - theta) < 0.3);
  }
  assert.equal(estimateSkew([], 300, 300), 0);
});
test('sort by rectified lines, preserving overlapping photo coordinates for display', () => {
  const [first, second] = linesFor(['First line.', 'Second line.']);
  first.layout = first.bbox;
  second.layout = second.bbox;
  first.bbox = { x0: 0.3, x1: 0.8, y0: 0.1, y1: 0.32 };
  second.bbox = { x0: 0.1, x1: 0.8, y0: 0.16, y1: 0.38 };
  const result = photoUnits([second, first], 'eng');
  assert.deepEqual(
    result.map((p) => p.source),
    ['First line.', 'Second line.']
  );
  assert.deepEqual(result[0].bbox, first.bbox);
});
test('cropped, zoomed portrait preview maps to a different aspect still sensor', () => {
  const video = { videoWidth: 1920, videoHeight: 1080, readyState: 2, dataset: { cropZoom: '2' } };
  const frame = { clientWidth: 360, clientHeight: 720 };
  assert.deepEqual(videoCrop(video, frame), { x: 825, y: 270, width: 270, height: 540 });
  assert.deepEqual(sensorRegion(video, frame)(3840, 2880), { x: 1650, y: 900, width: 540, height: 1080 });
});
test('retry unsupported camera constraints once, never retry a denied permission', async () => {
  const calls = [];
  const stream = {};
  const fake = {
    async getUserMedia(options) {
      calls.push(options);
      if (options.video.width) throw new DOMException('width', 'OverconstrainedError');
      return stream;
    }
  };
  assert.equal(await requestCamera(fake, ctx(), () => {}), stream);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].audio, false);
  let prompts = 0;
  await assert.rejects(
    requestCamera(
      {
        async getUserMedia() {
          prompts++;
          throw new DOMException('denied', 'NotAllowedError');
        }
      },
      ctx(),
      () => {}
    ),
    { name: 'NotAllowedError' }
  );
  assert.equal(prompts, 1);
});
test('a late camera stream is stopped on cancellation', async () => {
  const controller = new AbortController();
  let resolve,
    stopped = false;
  const call = requestCamera(
    {
      getUserMedia: () =>
        new Promise((r) => {
          resolve = r;
        })
    },
    controller,
    () => {}
  );
  controller.abort();
  await assert.rejects(call, { name: 'AbortError' });
  resolve({
    getTracks: () => [
      {
        stop: () => {
          stopped = true;
        }
      }
    ]
  });
  await Promise.resolve();
  assert.ok(stopped);
});
test('bootstrap hash is exact and the complete local shell can be cached', async () => {
  const [page, sw] = await Promise.all([read('index.html'), read('sw.js')]);
  const script = page.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  assert.ok(page.includes("'sha256-" + createHash('sha256').update(script).digest('base64') + "'"));
  const paths = [
    ...sw
      .split('const APP_SHELL = [')[1]
      .split('];')[0]
      .matchAll(/'\.\/([^']*)'/g)
  ].map((m) => m[1]);
  for (const name of ['camera.js', 'page.js', 'vlm.html', 'vlm.js', 'ai/vision-manifest.js'])
    assert.ok(paths.includes(name));
  for (const file of paths) await access(new URL('../' + file, import.meta.url));
});
test('VLM is opt-in, separately stored and has no network fallback', async () => {
  assert.notEqual(visionPack.scope, SCOPE);
  assert.equal(visionPack.files.length, 3);
  assert.equal(visionPack.bytes, 747630536);
  for (const f of visionPack.files) {
    assert.equal(f.blocks.length, Math.ceil(f.size / CHUNK));
    for (const block of f.blocks) assert.match(block, /^[0-9a-f]{64}$/);
  }
  assert.match(await read('vlm.html'), /connect-src 'self';/);
  const lab = await read('vlm.js');
  assert.doesNotMatch(lab, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|innerHTML/);
  assert.match(lab, /\$\('install'\)\.onclick/);
  assert.doesNotMatch(await read('app.js'), /visionPack|install-vision/);
});
test('a dead OCR worker can recover once from verified local files', async () => {
  const engine = new LocalEngine('en-ko', () => {});
  let closed = false,
    restarted = 0;
  engine.ocrPersisted = true;
  engine.ocr = {
    recognize: async () => {
      throw new Error('worker lost');
    },
    terminate: () => {
      closed = true;
    }
  };
  engine.prepareOcr = async ({ install }) => {
    assert.equal(install, false);
    restarted++;
    engine.ocr = { recognize: async () => ({ data: { text: 'EXIT' } }) };
  };
  const result = await engine.recognize({}, 6, ctx().signal);
  assert.equal(result.text, 'EXIT');
  assert.ok(closed);
  assert.equal(restarted, 1);
});
test('a dark margin on a page is not evidence of dark text', () => {
  const w = 64,
    h = 32;
  const pixels = Uint8Array.from({ length: w * h }, (_, i) => 120 + (i % w) * 2);
  pixels[15 * w + 13] = 37;
  const mean = localBackground(pixels, w, h);
  assert.ok(Math.abs(mean(13, 15) - 146) < 1);
  assert.ok(Math.abs(mean(46, 15) - 212) < 1);
  assert.ok(Math.abs(mean(0, 0) - pixels[0]) < 12);
  assert.ok(mean(13, 15) - pixels[15 * w + 13] > 90);
});
test('a confident sparse retry must not remove a line from the previous pass', () => {
  const first = linesFor(['The payment deadline is today.', '$1.25', 'Keep your receipt.']);
  assert.equal(
    coversStrongLines(first, linesFor(['The payment deadline is today.', '$125', 'Keep your receipt.'])),
    false
  );
  assert.equal(
    coversStrongLines(first, linesFor(['The payment deadline is', 'today.', '$1.25', 'Keep your receipt.'])),
    true
  );
  assert.equal(coversStrongLines(first, linesFor(['The payment deadline is today.', '$1.25'])), false);
});
test('a quoted Korean word by itself does not determine the desired language of a reply', () => {
  assert.equal(useKoreanDraft('Reply with the English word for 도서관.'), false);
  assert.equal(useKoreanDraft('도서관을 영어로 뭐라고 불러요?'), false);
  assert.equal(useKoreanDraft('도서관은 왜 필요할까요?'), true);
});
test('a direct visual translation must expose omissions, truncation and mismatched amounts', () => {
  assert.match(photoPrompt(true), /English.*Korean/);
  assert.match(photoPrompt(false), /Korean.*English/);
  assert.match(photoResult('Total $4.50\n합계 $450', true, false).status, /숫자가/);
  assert.equal(photoResult('The price is $18.', true, false).sourceOnly, true);
  assert.match(photoResult('개방합니다.', true, false).status, /구분하지/);
  assert.match(photoResult('영업 중\nOpen', false, true).status, /잘렸어요/);
  const sample = photoResult('```\nNo entry\n```\n\n```\n한국어\n출입 금지\n```', true, false);
  assert.equal(sample.text, '인식한 원문\nNo entry\n\n번역\n출입 금지');
});

test('switching modes while a frame is encoding leaves no late worker message', async () => {
  const engine = new LocalEngine('en-ko', () => {});
  let finish;
  let sent = 0, closed = 0;
  const canvas = { toBlob(done) { finish = done; } };
  engine.ocr = {
    recognize: async () => { sent++; return {data:{}}; },
    terminate() { closed++; }
  };
  const controller = new AbortController();
  const pending = engine.recognize(canvas, 6, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  finish(new Blob(['delayed frame']));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(sent,0);
  assert.equal(closed,0);
  const later = engine.recognize(canvas, 6, ctx().signal);
  finish(new Blob(['next frame']));
  await later;
  assert.equal(sent,1);
});
