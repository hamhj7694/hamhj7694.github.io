// A rejected module import is cached for the lifetime of a document. Give
// transient failures one fresh module graph, only before the app has started.
const byId = (id) => document.getElementById(id);
const retry = byId('placeholderCameraButton');
const key = 'camera-translator:v2:startup-retry';
byId('bootRetry').hidden = true;
function showLoadError(message) {
  byId('waitTitle').textContent = '앱을 불러오지 못했어요';
  byId('liveStatus').textContent = '앱 로딩 오류';
  byId('liveStatus').dataset.state = 'error';
  byId('waitDetail').textContent = message;
  byId('waitNote').textContent = '인터넷 연결을 확인하고 Chrome에서 다시 시도해 주세요.';
  byId('waitProgress').hidden = byId('cancelButton').hidden = true;
  retry.hidden = false;
  retry.onclick = () => location.reload();
}
const watchdog = setTimeout(() => {
  byId('waitDetail').textContent = '앱 파일을 받는 중이에요. 연결이 느리면 시간이 걸려요.';
  byId('bootRetry').classList.add('visible');
  byId('bootRetry').hidden = false;
}, 12000);
import('./app.js')
  .then(() => {
    try {
      sessionStorage.removeItem(key);
    } catch {}
  })
  .catch((error) => {
    if (navigator.onLine && error.name === 'TypeError' && /fetch|load|import|module/i.test(error.message)) {
      try {
        if (!sessionStorage.getItem(key)) {
          sessionStorage.setItem(key, '1');
          byId('waitDetail').textContent = '연결이 끊겨 앱을 한 번 더 불러와요.';
          setTimeout(() => location.reload(), 1000);
          return;
        }
      } catch {}
    }
    showLoadError(error.message || String(error));
  })
  .finally(() => {
    byId('bootRetry').hidden = true;
    clearTimeout(watchdog);
  });
