import { installed, cacheName } from './pack.js';

export function setupPack($, log, onReady) {
  const button = $('packButton'),
    status = $('packStatus');
  let installer;
  const label = (ready) => {
    button.textContent = ready ? '정밀 인식 삭제' : '정밀 인식 설치 · 56.3MB';
    status.textContent = ready ? '영어·한국어 설치됨 · 어려운 사진에 자동 적용' : '';
  };
  const finish = (error) => {
    installer?.terminate();
    installer = null;
    label(!error);
    if (error) {
      status.textContent = error;
      log(error);
    } else onReady();
  };
  installed()
    .then((ready) => {
      if (!installer) label(ready);
    })
    .catch((e) => log(e.message));
  button.onclick = async () => {
    try {
      if (installer) return finish('설치를 중단했어요. 받은 파일은 다음에 이어서 사용해요.');
      if (await installed()) {
        await caches.delete(cacheName);
        label(false);
        return;
      }
      installer = new Worker(new URL('./install.js', import.meta.url), { type: 'module' });
      button.textContent = '설치 중단';
      status.textContent = '기기에 저장 중…';
      installer.onmessage = ({ data }) => {
        if (data.ready || data.error) finish(data.error);
        else status.textContent = '기기에 저장 중 · ' + data.percent + '%';
      };
      installer.onerror = (e) => finish(e.message || '설치 작업을 시작할 수 없어요');
      installer.postMessage('install');
    } catch (e) {
      finish(e.message);
    }
  };
}
