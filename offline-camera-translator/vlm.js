import { createRuntime } from './ai/runtime.js';
import { visionPack } from './ai/vision-manifest.js';
import { stored, removeModel } from './ai/storage.js';
import { canvasToBlob, imageToCanvas } from './vision.js';

const $ = (id) => document.getElementById(id);
const runtime = createRuntime(visionPack);
const state = (message) => {
  $('state').textContent = message;
};
let english = true,
  job,
  installed = false;
const picture = $('picture');
const answer = $('answer');
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});

function controls() {
  $('install').hidden = $('instructions').hidden = installed;
  $('install').disabled = Boolean(job);
  $('photo').hidden = !installed;
  $('photo').inert = Boolean(job);
  $('translate').disabled = picture.hidden || Boolean(job);
  $('remove').disabled = Boolean(job);
  $('stop').hidden = !job;
}
function clearAnswer() {
  answer.hidden = true;
  answer.textContent = '';
}
function stop() {
  clearInterval(job?.timer);
  job = null;
  runtime.stop();
  controls();
  state('중단했어요. 설치가 중단된 경우 다시 누르면 이어받아요.');
}
async function run(task) {
  if (job) return;
  const active = (job = {});
  controls();
  clearAnswer();
  try {
    await task(active);
  } catch (e) {
    if (active === job) {
      state('실행 실패 · ' + e.message);
      if (/설치|파일/.test(e.message)) installed = false;
    }
  } finally {
    clearInterval(active.timer);
    if (active === job) {
      job = null;
      controls();
    }
  }
}
$('stop').onclick = stop;
window.addEventListener('pagehide', () => {
  stop();
  clearAnswer();
  picture.width = 1;
  picture.hidden = true;
});
$('install').onclick = () =>
  run(async (active) => {
    state('모델 설치 시작…');
    await runtime.install((p) => state('모델 설치 중 · ' + Math.floor(p * 100) + '%'));
    if (job !== active) return;
    installed = true;
    state('설치 완료 · 사진을 선택해 주세요.');
  });
$('remove').onclick = () =>
  run(async (active) => {
    runtime.stop();
    $('stop').hidden = true;
    await removeModel(visionPack.scope);
    if (active !== job) return;
    installed = false;
    picture.width = 1;
    picture.hidden = true;
    state('실험용 모델을 삭제했어요.');
  });
$('language').onclick = () => {
  english = !english;
  $('language').textContent = english ? '영어 → 한국어' : '한국어 → 영어';
  clearAnswer();
  state(picture.hidden ? '사진을 선택해 주세요.' : '번역을 시작할 수 있어요.');
};
for (const input of [$('camera'), $('upload')]) {
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    run(async (active) => {
      picture.hidden = true;
      const small = await imageToCanvas(file, 448);
      if (job !== active) return;
      picture.width = small.width;
      picture.height = small.height;
      picture.getContext('2d').drawImage(small, 0, 0);
      picture.hidden = false;
      state('원문이 선명하게 보이는지 확인해 주세요.');
    });
  };
}
$('translate').onclick = () =>
  run(async (active) => {
    const data = await (await canvasToBlob(picture)).arrayBuffer();
    if (job !== active) return;
    const target = english ? 'Korean' : 'English';
    const text =
      'Translate all the text in this image into ' +
      target +
      '. Keep every number exactly. Output only the ' +
      target +
      ' translation.';
    const start = performance.now();
    let message = '';
    const elapsed = () => Math.floor((performance.now() - start) / 1000) + '초';
    const draw = () => state(message + ' · ' + elapsed());
    active.timer = setInterval(draw, 1000);
    const result = await runtime.answer(
      [
        {
          role: 'user',
          content: [
            { type: 'image', data },
            { type: 'text', text }
          ]
        }
      ],
      (m) => {
        message = m;
        draw();
      },
      (delta) => {
        answer.hidden = false;
        answer.textContent += delta;
      }
    );
    if (active !== job) return;
    state(
      !answer.textContent.trim()
        ? '글자가 크게 보이도록 다시 촬영해 주세요.'
        : (result.limited ? '출력 길이 제한 · 일부만 번역했어요' : '직접 번역 완료') + ' · ' + elapsed()
    );
  });
run(async (active) => {
  $('stop').hidden = true;
  if (!navigator.storage?.getDirectory) {
    state('이 브라우저에서 모델을 저장할 수 없어요. 최신 Chrome에서 열어 주세요.');
    $('install').inert = $('remove').inert = true;
    return;
  }
  const files = await stored(null, false, undefined, visionPack);
  if (active !== job) return;
  installed = Boolean(files);
  state(installed ? '모델 준비 완료 · 사진을 선택해 주세요.' : '모델 설치가 필요해요.');
});
