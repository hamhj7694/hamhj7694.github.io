import { focusScore, preferStill } from './flow.js';
import { bounded, errorText } from './engines.js';
import { visibleVideoCanvas, canvasToBlob, imageToCanvas, videoCrop } from './vision.js';

export async function requestCamera(devices, ctx, log) {
  if (!devices?.getUserMedia)
    throw new Error('카메라를 열 수 없어요. 기본 카메라 또는 사진을 선택해 주세요.');
  const { signal } = ctx;
  const base = { facingMode: { ideal: 'environment' } };
  for (const video of [{ ...base, width: { ideal: 2560 }, height: { ideal: 1440 } }, base]) {
    signal.throwIfAborted();
    const pending = devices.getUserMedia({ video, audio: false });
    try {
      return await bounded(pending, 45000, '카메라 권한 확인', signal);
    } catch (error) {
      pending.then(
        (late) => late.getTracks().forEach((t) => t.stop()),
        () => {}
      );
      signal.throwIfAborted();
      if (video === base || !['NotReadableError', 'AbortError', 'OverconstrainedError'].includes(error.name))
        throw error;
      log('카메라 기본 설정으로 재연결 · ' + errorText(error));
      ctx.report('기본 해상도로 카메라 다시 연결 중…');
      await bounded(new Promise((resolve) => setTimeout(resolve, 450)), 2000, '카메라 재연결', signal);
    }
  }
}

// The still sensor can have a different aspect ratio than the preview. First
// constrain it to the video field, then repeat the user-visible crop and zoom.
export function sensorRegion(video, frame) {
  const { videoWidth: w, videoHeight: h } = video;
  const crop = videoCrop(video, frame);
  return (W, H) => {
    const scale = Math.min(W / w, H / h);
    const width = scale * crop.width,
      height = scale * crop.height;
    return { x: (W - width) / 2, y: (H - height) / 2, width, height };
  };
}

export async function captureStill(video, frame, track, signal, log) {
  // Snapshot the visible pixels synchronously, before the lens refocuses.
  let canvas = visibleVideoCanvas(video, frame);
  if (globalThis.ImageCapture && track?.readyState === 'live') {
    try {
      const crop = sensorRegion(video, frame);
      const photo = await bounded(new ImageCapture(track).takePhoto(), 5500, '고해상도 촬영', signal);
      const still = await bounded(imageToCanvas(photo, 3200, crop), 13000, '촬영 사진 열기', signal);
      const before = focusScore(canvas),
        after = focusScore(still);
      log('선명도 · 미리보기 ' + before.toFixed(2) + ' / 사진 ' + after.toFixed(2));
      if (preferStill(canvas, still, before, after)) {
        canvas = still;
        log('고해상도 촬영 · ' + still.width + '×' + still.height);
      } else log('미리보기 해상도 유지 · ' + canvas.width + '×' + canvas.height);
    } catch (e) {
      signal.throwIfAborted();
      log('영상 프레임 사용 · ' + errorText(e));
    }
  } else log('영상 프레임 촬영 · ' + canvas.width + '×' + canvas.height);
  signal.throwIfAborted();
  return bounded(canvasToBlob(canvas), 10000, '사진 처리', signal);
}

export function areaPicker(byId, onCrop, onError) {
  const dialog = byId('cropDialog'),
    bounds = byId('cropBounds'),
    box = byId('cropBox'),
    img = byId('cropImage');
  let origin, rect, source, rotated;
  byId('turnCrop').onclick = async () => {
    const file = source;
    byId('turnCrop').disabled = byId('applyCrop').disabled = true;
    try {
      const image = await imageToCanvas(file);
      const result = document.createElement('canvas');
      result.width = image.height;
      result.height = image.width;
      const c = result.getContext('2d');
      c.translate(0, result.height);
      c.rotate(-Math.PI / 2);
      c.drawImage(image, 0, 0);
      const blob = await canvasToBlob(result);
      if (!dialog.open || file !== source) return;
      if (rotated) URL.revokeObjectURL(rotated);
      source = blob;
      rotated = URL.createObjectURL(blob);
      img.src = rotated;
      draw({ x: 0, y: 0 }, { x: 1, y: 1 });
    } catch (e) {
      if (dialog.open && file === source) {
        dialog.close();
        onError(e);
      }
    } finally {
      byId('turnCrop').disabled = false;
    }
  };
  const limit = (n) => Math.max(0, Math.min(1, n));
  function point(event) {
    const r = bounds.getBoundingClientRect();
    return { x: limit((event.clientX - r.left) / r.width), y: limit((event.clientY - r.top) / r.height) };
  }
  function draw(start, end) {
    rect = {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(start.x - end.x),
      h: Math.abs(start.y - end.y)
    };
    Object.assign(box.style, {
      left: rect.x * 100 + '%',
      top: rect.y * 100 + '%',
      width: rect.w * 100 + '%',
      height: rect.h * 100 + '%'
    });
    byId('applyCrop').disabled = rect.w < 0.035 || rect.h < 0.015;
  }
  bounds.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    bounds.setPointerCapture(e.pointerId);
    origin = point(e);
    draw(origin, origin);
  };
  bounds.onpointermove = (e) => {
    if (origin && e.isPrimary) draw(origin, point(e));
  };
  bounds.onlostpointercapture = () => {
    origin = null;
  };
  byId('closeCrop').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (rotated) URL.revokeObjectURL(rotated);
    rotated = null;
    img.removeAttribute('src');
    source = null;
  };
  byId('applyCrop').onclick = async () => {
    const { x, y, w, h } = rect,
      file = source;
    byId('turnCrop').disabled = byId('applyCrop').disabled = true;
    try {
      const crop = await imageToCanvas(file, 3000, (W, H) => ({
        x: x * W,
        y: y * H,
        width: w * W,
        height: h * H
      }));
      const blob = await canvasToBlob(crop);
      if (dialog.open && file === source) {
        dialog.close();
        onCrop(blob);
      }
    } catch (e) {
      if (dialog.open && file === source) {
        dialog.close();
        onError(e);
      }
    }
  };
  return (url, blob) => {
    byId('turnCrop').disabled = false;
    source = blob;
    img.src = url;
    draw({ x: 0.06, y: 0.23 }, { x: 0.94, y: 0.77 });
    dialog.showModal();
  };
}
