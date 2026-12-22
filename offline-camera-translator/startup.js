// Keep a retry path when even the app module or one of its imports cannot load.
const byId = id => document.getElementById(id);
const retry = byId('placeholderCameraButton');
function showLoadError(message) {
  byId('waitTitle').textContent = '앱을 불러오지 못했어요';
  byId('liveStatus').textContent = '앱 로딩 오류';
  byId('liveStatus').dataset.state = 'error';
  byId('waitDetail').textContent = message;
  byId('waitNote').textContent = '처음 사용한다면 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
  byId('waitProgress').hidden = byId('cancelButton').hidden = true;
  retry.hidden = false;
  retry.onclick = () => location.reload();
}
const watchdog = setTimeout(() => showLoadError('앱 파일을 30초 안에 받지 못했어요.'), 30000);
import('./app.js')
  .catch(error => showLoadError(error.message || String(error)))
  .finally(() => clearTimeout(watchdog));
