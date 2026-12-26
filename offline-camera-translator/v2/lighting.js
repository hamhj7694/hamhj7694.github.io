// Estimate illumination from local background percentiles.
// No image, answer or expected class is stored. Thresholds are provisional.
// Keep the original canvas; do not overwrite the frame that the reader can inspect.
export function inspectPaper(src) {
  const thumb = document.createElement('canvas');
  thumb.width = 120;
  thumb.height = 160;
  const c = thumb.getContext('2d', { willReadFrequently: true });
  c.drawImage(src, 0, 0, 120, 160);
  const pixel = c.getImageData(0, 0, 120, 160).data;
  const paper = [];
  for (let y = 0; y < 160; y += 10)
    for (let x = 0; x < 120; x += 10) {
      const lum = [];
      for (let j = 0; j < 10; j++)
        for (let i = 0; i < 10; i++) {
          const k = 4 * ((y + j) * 120 + x + i);
          lum.push((pixel[k] * 77 + pixel[k + 1] * 150 + pixel[k + 2] * 29) >> 8);
        }
      lum.sort((a, b) => a - b);
      paper.push(lum[84]);
    }
  paper.sort((a, b) => a - b);
  const p = (q) => paper[Math.floor(q * paper.length)];
  const low = p(0.1),
    mid = p(0.5),
    high = p(0.9);
  // Avoid applying the filter to dark signs or a strongly mixed background.
  const normalize = mid >= 138 && high >= 170 && low >= 72 && high - low >= 55;
  return { normalize, low, mid, high };
}
export function shadowCandidate(source, enhance) {
  const stats = inspectPaper(source);
  if (!stats.normalize) return { image: source, stats };
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  copy.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0);
  return { image: enhance(copy), stats };
}
