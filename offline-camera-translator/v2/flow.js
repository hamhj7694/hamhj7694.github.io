import { videoCrop } from './vision.js';

// Compare at identical resolution so pixel count cannot outweigh motion blur.
export function focusScore(image) {
  const thumb = document.createElement('canvas');
  const scale = Math.min(1, 800 / Math.max(image.width, image.height));
  const w = (thumb.width = Math.round(image.width * scale)),
    h = (thumb.height = Math.round(image.height * scale));
  const brush = thumb.getContext('2d', { willReadFrequently: true });
  brush.drawImage(image, 0, 0, w, h);
  const p = brush.getImageData(0, 0, w, h).data;
  let total = 0;
  for (let y = 1; y < h - 1; y += 2)
    for (let x = 1; x < w - 1; x += 2) {
      const i = 4 * (x + y * w) + 1;
      total += Math.abs(4 * p[i] - p[i - 4] - p[i + 4] - p[i - 4 * w] - p[i + 4 * w]);
    }
  return (4 * total) / (w * h);
}

export function preferStill(frame, still, before, after) {
  const ratio = (still.width * still.height) / (frame.width * frame.height);
  return ratio >= 0.85 && after >= 0.65 * before && (ratio > 1.05 || after > 1.25 * before);
}

export function motionRatio(a, b) {
  if (!a || !b) return 0;
  let changed = 0;
  for (let i = 1; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 26) changed++;
  return (4 * changed) / a.length;
}

// Run independently of recognition. Retain just a thumbnail and revision,
// never a backlog of video frames. Ignore small handheld movements.
export function observe(video, frame, ctx) {
  const { x, y, width, height } = videoCrop(video, frame);
  const state = (ctx.motion ??= { revision: 0, waiting: true, last: 0 });
  if (!state.brush) {
    const sample = document.createElement('canvas');
    sample.width = 128;
    sample.height = 192;
    state.brush = sample.getContext('2d', { willReadFrequently: true });
  }
  state.brush.drawImage(video, x, y, width, height, 0, 0, 128, 192);
  const thumb = state.brush.getImageData(0, 0, 128, 192).data;
  const movement = motionRatio(thumb, state.prev);
  // A few lines of changed text can occupy under 5% of the image.
  // Invalidate the preview on a small jump, require a larger change to
  // discard an in-flight read (otherwise handheld jitter starves OCR).
  state.hide = movement > 0.007;
  if (movement > 0.045 || motionRatio(thumb, state.anchor) > 0.075) {
    state.revision++;
    state.anchor = thumb;
    state.waiting = true;
  }
  state.anchor ??= thumb;
  state.prev = thumb;
  if (state.hide && performance.now() - state.last > 500) state.waiting = true;
  state.movement = movement;
  state.moving = movement > 0.045;
  return state;
}

export function shouldRead(state, confirm, now) {
  // A slow pan may never produce a still sample. Limit moving reads to
  // one per second and skip abrupt scene changes. Keep no frame queue.
  if (state.moving && (!(state.movement < 0.38) || now - state.last < 1050)) return false;
  if (!state.waiting && now - state.last < (confirm ? 450 : 3200)) return false;
  state.last = now;
  state.waiting = false;
  return true;
}

// A single consumer coalesces work that arrives while the translator runs.
export function latestQueue(run, onError) {
  let busy = false,
    next;
  return async (value) => {
    next = value;
    if (busy) return;
    busy = true;
    try {
      while (next) {
        const current = next;
        next = null;
        try {
          await run(current);
        } catch (e) {
          onError(e, current);
        }
      }
    } finally {
      busy = false;
    }
  };
}
