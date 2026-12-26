import { localBackground } from '../page.js';

// Estimate ink and stroke spacing on a thumbnail, not the 12 MP still.
// Page rules have much longer runs than letter strokes.
function sample(input) {
  const scale = Math.min(1, 1000 / Math.max(input.width, input.height));
  const thumb = document.createElement('canvas');
  const w = (thumb.width = Math.max(1, Math.round(input.width * scale))),
    h = (thumb.height = Math.max(1, Math.round(input.height * scale)));
  const ctx = thumb.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(input, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < grey.length; i++)
    grey[i] = (77 * data[i * 4] + 150 * data[i * 4 + 1] + 29 * data[i * 4 + 2]) >> 8;
  const mean = localBackground(grey, w, h);
  const mask = new Uint8Array(w * h),
    pts = [];
  let total = 0,
    trans = 0,
    up = 0,
    light = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x,
        g = grey[i];
      if (g > 145) light++;
      if (mean(x, y) - g < 25) continue;
      mask[i] = 1;
      total++;
      if (!mask[i - 1]) trans++;
      if (!mask[i - w]) up++;
    }
  }
  // Even spatial sampling prevents tiling or line spacing from biasing votes.
  const stride = Math.max(1, Math.ceil(total / 14000));
  let count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && count++ % stride === 0) pts.push(i);
  return { w, h, pts, total, trans, up, light: light / (w * h) };
}
function projection(sample, vertical) {
  const { w, h, pts } = sample;
  const bins = new Uint16Array((w + h) * 2 + 8);
  const x = [],
    y = [];
  for (const p of pts) {
    const a = p % w,
      b = Math.floor(p / w);
    x.push(vertical ? b : a);
    y.push(vertical ? a : b);
  }
  function score(deg) {
    bins.fill(0);
    const slope = Math.tan((deg * Math.PI) / 180);
    let s = 0;
    for (let i = 0; i < x.length; i++) {
      const j = (w + h + y[i] - x[i] * slope + 0.5) | 0;
      s += 2 * bins[j]++ + 1;
    }
    return s;
  }
  let base = score(0),
    best = base,
    angle = 0;
  for (let d = -25; d <= 25; d += 0.5) {
    const v = score(d);
    if (v > best) {
      angle = d;
      best = v;
    }
  }
  const start = angle;
  for (let i = -4; i <= 4; i++) {
    const d = start + i * 0.1;
    const v = score(d);
    if (v > best) {
      angle = d;
      best = v;
    }
  }
  let bands = 0,
    rows = 0;
  score(angle);
  const cutoff = Math.max(5, (pts.length / (vertical ? w : h)) * 1.2);
  for (let i = 1; i < bins.length; i++) {
    if (bins[i] >= cutoff) {
      rows++;
      if (bins[i - 1] < cutoff) bands++;
    }
  }
  return { angle, lift: best / base, peak: (best * (vertical ? w : h)) / pts.length ** 2, bands, rows };
}
export function inspectLayout(input) {
  const s = sample(input);
  if (s.total < 300) return {};
  const r = projection(s, false);
  const v = Math.min(s.trans, s.up) > 30000 || s.h > 3.5 * s.w ? projection(s, true) : null;
  const { total, trans, up, light, w, h } = s;
  return { r, v, total, trans, up, light, w, h };
}

// Strong, sustained bands of ink indicate newspaper columns. A single tall
// word or a textured background should not turn on newspaper segmentation.
export function pagePlan(s, area = false) {
  if (!s.r) return null;
  const { r, v, w, h, trans, up, total, light } = s;
  const paper = light > 0.44 && total > 45000;
  const busy = paper && Math.min(trans, up) > 30000;
  const rotated =
    !!v &&
    ((busy && v.peak > 1.09 * r.peak && v.bands > r.bands) || (area && h > w * 3.5 && r.bands > v.bands * 3));
  const slope = Math.abs(r.angle) >= 1 && r.lift > 1.12 && Math.abs(r.angle) < 24.6;
  const slanted = paper && trans > 18000 && slope && Math.abs(r.angle) >= 8;
  const news = busy && !slanted;
  const columns = paper && light > 0.62 && trans >= 19000 && r.peak > 1.3 && Math.abs(r.angle) > 1.2;
  const block = area && paper && r.peak >= 1.25 && r.lift > 1.14;
  const strip = area && (rotated || w > h * 3.5);
  if (!news && !slanted && !columns && !block && !strip) return null;
  const angle = rotated ? 90 : slanted || block || columns ? r.angle : 0;
  return { angle, news, strip, columns, block, slanted };
}

export function paperView(input, deg, maxSide) {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const W = input.width,
    H = input.height;
  const scale = Math.min(1, maxSide / Math.max(W, H));
  const w = W * scale,
    h = H * scale;
  const image = document.createElement('canvas');
  image.width = Math.round(Math.abs(w * c) + Math.abs(h * s));
  image.height = Math.round(Math.abs(w * s) + Math.abs(h * c));
  const ctx = image.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, image.width, image.height);
  ctx.translate(image.width / 2, image.height / 2);
  ctx.rotate(-a);
  ctx.drawImage(input, -w / 2, -h / 2, w, h);
  function restore(lines) {
    return lines.map((l) => {
      if (!l.bbox) return l;
      const b = l.bbox,
        layout = l.layout || b;
      if (!deg) return { ...l, layout };
      let x0 = 1,
        x1 = 0,
        y0 = 1,
        y1 = 0;
      for (const x of [b.x0, b.x1])
        for (const y of [b.y0, b.y1]) {
          const u = (x - 0.5) * image.width,
            v = (y - 0.5) * image.height;
          const X = Math.min(1, Math.max(0, 0.5 + (u * c - v * s) / w)),
            Y = Math.min(1, Math.max(0, 0.5 + (u * s + v * c) / h));
          x0 = Math.min(x0, X);
          x1 = Math.max(x1, X);
          y0 = Math.min(y0, Y);
          y1 = Math.max(y1, Y);
        }
      return { ...l, layout, lineHeight: ((b.y1 - b.y0) * image.height) / h, bbox: { x0, x1, y0, y1 } };
    });
  }
  return { image, restore, angle: deg };
}
