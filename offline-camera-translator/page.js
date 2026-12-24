// Find margins, polarity and skew on a small luminance sample. Return to
// original image coordinates after recognition, including for rotated pages.
const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
function surface(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}
export function estimateSkew(points, w, h) {
  if (points.length < 100) return 0;
  const pad = Math.ceil(w * 0.2) + 2,
    bins = new Uint32Array(h + 2 * pad);
  const step = Math.max(1, Math.ceil(points.length / 15000));
  function score(deg) {
    const slope = Math.tan((deg * Math.PI) / 180);
    bins.fill(0);
    let sum = 0;
    for (let i = 0; i < points.length; i += step) {
      const v = points[i],
        y = Math.floor(v / w),
        x = v - y * w;
      const index = Math.round(y - slope * (x - w * 0.5)) + pad;
      sum += 2 * bins[index]++ + 1;
    }
    return sum;
  }
  const initial = score(0);
  let best = initial,
    angle = 0;
  for (let d = -10; d <= 10; d += 0.5) {
    if (!d) continue;
    const value = score(d);
    if (value > best) {
      best = value;
      angle = d;
    }
  }
  if (!angle || best < initial * 1.19 || Math.abs(angle) >= 10) return 0;
  const coarse = angle;
  for (let j = -4; j <= 4; j++) {
    const d = coarse + j * 0.1,
      v = score(d);
    if (v > best) {
      best = v;
      angle = d;
    }
  }
  return Math.abs(angle) >= 0.4 ? angle : 0;
}

// Shadows can cover the whole upper half of a sheet. Subtract the local
// average only while locating glyphs, leaving the full resolution pixels
// intact for recognition. At most 961 by 961 unsigned integers.
export function localBackground(grey, w, h) {
  const stride = w + 1;
  const sums = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += grey[y * w + x];
      const idx = (y + 1) * stride + x + 1;
      sums[idx] = sums[idx - stride] + row;
    }
  }
  return (x, y) => {
    const left = Math.max(0, x - 10),
      right = Math.min(w, x + 11);
    const top = Math.max(0, y - 10) * stride,
      bottom = Math.min(h, y + 11) * stride;
    const total = sums[bottom + right] - sums[top + right] - sums[bottom + left] + sums[top + left];
    return (total * stride) / ((right - left) * (bottom - top));
  };
}

export function pageView(input) {
  const full = { image: input, restore: (lines) => lines, angle: 0, cropped: false };
  const W = input.width,
    H = input.height;
  const scale = Math.min(1, 960 / Math.max(W, H));
  const sample = surface(W * scale, H * scale),
    w = sample.width,
    h = sample.height;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(input, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const grey = new Uint8Array(w * h),
    hist = new Uint32Array(256);
  for (let i = 0; i < grey.length; i++) {
    const j = i * 4;
    const v = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    hist[v]++;
    grey[i] = v;
  }
  const percentile = (n) => {
    let count = 0;
    for (let i = 0; i < 256; i++) if ((count += hist[i]) >= n * grey.length) return i;
    return 255;
  };
  const middle = percentile(0.5),
    low = percentile(0.002),
    high = percentile(0.998);
  const inverse = middle < 104 && high - middle > middle - low;
  const range = inverse ? high - middle : middle - low;
  if (range < 18) return full;
  let minX = w,
    minY = h,
    maxX = 0,
    maxY = 0;
  const uneven = percentile(0.9) - percentile(0.1) > 14;
  const backgroundAt = uneven ? localBackground(grey, w, h) : null;
  const threshold = uneven ? clamp(range * 0.2, 12, 25) : Math.max(14, range * 0.24);
  const points = [];
  for (let i = 0; i < grey.length; i++) {
    const v = grey[i];
    const y = Math.floor(i / w),
      x = i - y * w;
    const tone = backgroundAt ? backgroundAt(x, y) : middle;
    if ((inverse ? v - tone : tone - v) < threshold) continue;
    minX = Math.min(x, minX);
    maxX = Math.max(x, maxX);
    minY = Math.min(y, minY);
    maxY = Math.max(y, maxY);
    points.push(i);
    if (points.length > grey.length * 0.23) return full;
  }
  if (points.length < 40) return full;
  const deg = maxX - minX > w * 0.27 ? estimateSkew(points, w, h) : 0;
  const angle = (deg * Math.PI) / 180;
  const dx = Math.max(12, 0.04 * w),
    dy = Math.max(14, 0.032 * h);
  let x0 = clamp(Math.floor(((minX - dx) * W) / w), 0, W),
    x1 = clamp(Math.ceil(((maxX + dx) * W) / w), 0, W);
  let y0 = clamp(Math.floor(((minY - dy) * H) / h), 0, H),
    y1 = clamp(Math.ceil(((maxY + dy) * H) / h), 0, H);
  // Do not zoom in on a stray mark on an otherwise blank page.
  const cropped = (x1 - x0) * (y1 - y0) < 0.78 * W * H && (maxX - minX > w * 0.14 || maxY - minY > h * 0.14);
  if (!cropped) {
    x0 = y0 = 0;
    x1 = W;
    y1 = H;
  }
  if (!cropped && !inverse && !angle) return full;
  const cx = (x0 + x1) / 2,
    cy = (y0 + y1) / 2,
    c = Math.cos(angle),
    s = Math.sin(angle);
  const width = x1 - x0,
    height = y1 - y0;
  const image = surface(c * width + Math.abs(s) * height, c * height + Math.abs(s) * width);
  const out = image.getContext('2d');
  // Continue the page tone through the triangles around a rotated sheet.
  // White corners on gray paper otherwise look like dark edge characters.
  const background = inverse ? 255 - middle : middle;
  out.fillStyle = 'rgb(' + [background, background, background].join(',') + ')';
  out.fillRect(0, 0, image.width, image.height);
  out.translate(image.width / 2, image.height / 2);
  out.rotate(-angle);
  if (inverse) out.filter = 'invert(1)';
  out.drawImage(input, x0, y0, width, height, -width / 2, -height / 2, width, height);
  const restore = (lines) =>
    lines.map((line) => {
      if (!line.bbox) return line;
      const b = line.bbox;
      let x0 = 1,
        x1 = 0,
        y0 = 1,
        y1 = 0;
      for (const x of [b.x0, b.x1])
        for (const y of [b.y0, b.y1]) {
          const u = (x - 0.5) * image.width,
            v = (y - 0.5) * image.height;
          const X = clamp((u * c - v * s + cx) / W, 0, 1),
            Y = clamp((u * s + v * c + cy) / H, 0, 1);
          x0 = Math.min(x0, X);
          x1 = Math.max(x1, X);
          y0 = Math.min(y0, Y);
          y1 = Math.max(y1, Y);
        }
      return { ...line, layout: b, lineHeight: ((b.y1 - b.y0) * image.height) / H, bbox: { x0, y0, x1, y1 } };
    });
  // Count horizontal ink bands in the corrected plane. Uniform blocks
  // preserve punctuation better in Tesseract's block mode than sparse mode.
  const bands = new Uint16Array(h + 2 * w),
    slope = Math.tan(angle);
  for (const p of points) {
    const y = Math.floor(p / w);
    bands[Math.round(y - slope * (p - y * w - w / 2)) + w]++;
  }
  let rows = 0,
    last = -10;
  for (let i = 0; i < bands.length; i++) {
    if (bands[i] < Math.max(3, (maxX - minX) * 0.035)) continue;
    if (i - last > 2) rows++;
    last = i;
  }
  return {
    image,
    restore,
    angle: deg,
    cropped,
    block: cropped && rows >= 3 && rows < 50 && width > height * 0.95
  };
}

// Subtract the local background to help with faint print and uneven lighting.
// Only run on a retry. A rolling sum avoids a second full-resolution RGBA image.
export function enhance(canvas) {
  const w = canvas.width,
    h = canvas.height;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = g.getImageData(0, 0, w, h),
    p = pixels.data;
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < grey.length; i++)
    grey[i] = (p[i * 4] * 77 + p[i * 4 + 1] * 150 + p[i * 4 + 2] * 29) >> 8;
  const sums = new Int32Array(w),
    r = 14;
  for (let y = 0; y < h; y++) {
    for (let yy = y === 0 ? 0 : y + r; yy <= y + r && yy < h; yy++)
      for (let x = 0; x < w; x++) sums[x] += grey[yy * w + x];
    if (y > r) for (let x = 0; x < w; x++) sums[x] -= grey[(y - r - 1) * w + x];
    let sum = 0;
    const rows = Math.min(y + r + 1, h) - Math.max(y - r, 0);
    for (let x = 0; x < w; x++) {
      for (let xx = x === 0 ? 0 : x + r; xx <= x + r && xx < w; xx++) sum += sums[xx];
      if (x > r) sum -= sums[x - r - 1];
      const mean = sum / (rows * (Math.min(w, x + r + 1) - Math.max(0, x - r)));
      const i = y * w + x,
        value = grey[i];
      p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = 249 - (mean - value) * 4.3;
    }
  }
  g.putImageData(pixels, 0, 0);
  return canvas;
}
