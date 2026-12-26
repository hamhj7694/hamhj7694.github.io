import { stored, BYTES } from '../../ai/storage.js';

// Each open dialog owns its runtime. Destroying the frame interrupts native
// generation, including prefill when no tokens have yet been emitted.
export function createRuntime(visionPack) {
  let frame, port, installer, expire, active;
  function release() {
    clearTimeout(expire);
    port?.close();
    port = null;
    frame?.remove();
    frame = null;
  }
  function stop() {
    active?.abort();
    active = null;
    installer?.terminate();
    installer = null;
    release();
  }
  async function install(progress) {
    stop();
    active = new AbortController();
    const { signal } = active;
    try {
      installer = new Worker(new URL('../../ai/install.js', import.meta.url), { type: 'module' });
      await listen(
        installer,
        signal,
        (data) => {
          if (data.bytes != null) progress(data.bytes / (visionPack?.bytes ?? BYTES));
          return data.done;
        },
        '설치가 지연되고 있어요. 연결을 확인하고 다시 시도해 주세요.',
        () => (visionPack ? installer.postMessage('install-vision') : installer.postMessage('install'))
      );
    } finally {
      if (!signal.aborted) {
        installer?.terminate();
        installer = null;
      }
    }
  }
  async function answer(messages, report, delta) {
    clearTimeout(expire);
    active = new AbortController();
    const { signal } = active;
    try {
      if (!port) {
        const files = await stored(
          signal,
          true,
          (p) => report('설치 파일 확인 중 · ' + Math.round(p * 100) + '%'),
          visionPack
        );
        signal.throwIfAborted();
        if (!files) throw new Error('모델 파일을 확인할 수 없어요. 다시 설치해 주세요.');
        report('기기에서 AI를 여는 중…');
        const channel = new MessageChannel();
        port = channel.port1;
        frame = document.createElement('iframe');
        frame.hidden = true;
        frame.title = '기기 내 AI 실행';
        frame.referrerPolicy = 'no-referrer';
        frame.src = new URL('./runner.html', import.meta.url);
        await listen(
          port,
          signal,
          (data) => data.ready,
          'AI 준비 시간이 초과됐어요. 저장 공간과 메모리를 확인해 주세요.',
          () => {
            frame.onload = () => {
              if (signal.aborted) return;
              frame.onload = null;
              frame.contentWindow.postMessage('start-local-ai', location.origin, [channel.port2]);
              port.postMessage({ files });
            };
            document.body.append(frame);
          }
        );
      }
      signal.throwIfAborted();
      report(visionPack ? '사진을 읽고 번역 중' : '이 기기에서 답변을 쓰고 있어요…');
      const result = await listen(
        port,
        signal,
        (data) => {
          if (data.delta) delta(data.delta);
          return data.done;
        },
        '응답 시간이 초과됐어요. 더 짧은 문장으로 시도해 주세요.',
        () => port.postMessage({ messages }),
        visionPack ? 480000 : 90000
      );
      expire = setTimeout(release, 90000);
      return result;
    } catch (e) {
      if (!signal.aborted) release();
      throw e;
    }
  }
  return { stop, install, answer };
}
function listen(target, signal, receive, timeoutMessage, start, idleMs = 90000) {
  return new Promise((resolve, reject) => {
    let timer;
    const timeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(null, new Error(timeoutMessage)), idleMs);
    };
    function abort() {
      finish(null, signal.reason);
    }
    function finish(data, error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      target.onmessage = target.onerror = target.onmessageerror = null;
      if (error) reject(error);
      else resolve(data);
    }
    target.onmessage = ({ data }) => {
      if (data.error) return finish(null, new Error(data.error));
      if (receive(data)) finish(data);
      else timeout();
    };
    target.onmessageerror = target.onerror = () =>
      finish(null, new Error('기기 내 AI 모듈을 시작할 수 없어요.'));
    signal.addEventListener('abort', abort, { once: true });
    timeout();
    try {
      start();
    } catch (e) {
      finish(null, e);
    }
  });
}
