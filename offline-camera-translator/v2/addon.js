import { installed, cacheName, files, writingFiles } from './pack.js';

export function setupPack($, log, onReady) {
  const packs = [
    { button: $('packButton'), status: $('packStatus'), name: '정밀 인식', list: files },
    { button: $('writingPack'), status: $('writingStatus'), name: '영어 필기', list: writingFiles }
  ];
  let worker,
    active = null;
  async function labels() {
    const cache = await caches.open(cacheName);
    const saved = new Set((await cache.keys()).map((k) => k.url));
    if (active) return;
    for (const pack of packs) {
      const missing = pack.list.filter((f) => !saved.has(f.url)).reduce((s, f) => s + f.size, 0);
      if (pack === packs[0]) $('liveDetailLabel').hidden = !!missing;
      pack.button.textContent =
        pack.name + (missing ? ' 설치 · ' + (missing / 1000000).toFixed(1) + 'MB' : ' 삭제');
      pack.status.textContent = missing
        ? ''
        : pack === packs[0]
          ? '영어·한국어 설치됨 · 느리면 아래 설정을 꺼 주세요'
          : '설치됨 · 필기 선택 시에만 사용';
    }
  }
  async function finish(pack, error, ready = false) {
    worker?.terminate();
    worker = null;
    active = null;
    for (const p of packs) p.button.disabled = false;
    await labels().catch((e) => log(e.message));
    if (error) {
      pack.status.textContent = error;
      log(error);
    } else if (ready) onReady(pack === packs[1]);
  }
  labels().catch((e) => log(e.message));
  for (const pack of packs) {
    const { button, status, list } = pack,
      writing = pack === packs[1];
    button.onclick = async () => {
      if (worker && active === pack)
        return finish(pack, '설치를 중단했어요. 받은 파일은 다음에 이어서 사용해요.');
      if (active) return;
      active = pack;
      for (const p of packs) p.button.disabled = true;
      try {
        if (await installed(writing)) {
          const cache = await caches.open(cacheName);
          const retain = (await installed(!writing)) ? packs[writing ? 0 : 1].list : [];
          for (const f of list) if (!retain.includes(f)) await cache.delete(f.url);
          return finish(pack);
        }
        worker = new Worker(new URL('./install.js', import.meta.url), { type: 'module' });
        button.disabled = false;
        button.textContent = '설치 중단';
        status.textContent = '기기에 저장 중…';
        worker.onmessage = ({ data }) => {
          if (active !== pack) return;
          if (data.ready || data.error) finish(pack, data.error, data.ready);
          else status.textContent = '기기에 저장 중 · ' + data.percent + '%';
        };
        worker.onerror = (e) => finish(pack, e.message || '설치 작업을 시작할 수 없어요');
        worker.postMessage(writing ? 'writing' : 'install');
      } catch (e) {
        finish(pack, e.message);
      }
    };
  }
}
