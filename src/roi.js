// ME-rPPG's face crop, pure; the canvas work is in face-worker.js: the
// bounding box of the face mesh, resized to 36×36 by area averaging, RGB
// in [0, 1] (as ME-rPPG's main.py: crop_face).
//
// SPDX-License-Identifier: GPL-3.0-only

export const MODEL_SIZE = 36;

// Python's round(): halves to even
const roundHalfEven = v => {
  const f = Math.floor(v), d = v - f;
  return d > 0.5 || (d === 0.5 && f % 2) ? f + 1 : f;
};

// ME-rPPG's face box: the bounding box of the landmarks (normalized, points
// at 0 or less left out, as main.py does), rounded, inside the frame.
// Returns {x, y, w, h} in frame pixels, or null if it is empty.
export function faceBox(landmarks, frameW, frameH) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const {x, y} of landmarks) {
    if (x > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
    if (y > 0) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const left = Math.max(0, roundHalfEven(x0 * frameW)), right = Math.min(frameW, roundHalfEven(x1 * frameW));
  const top = Math.max(0, roundHalfEven(y0 * frameH)), bottom = Math.min(frameH, roundHalfEven(y1 * frameH));
  return right > left && bottom > top ? {x: left, y: top, w: right - left, h: bottom - top} : null;
}

// Area weights of cv2.resize(INTER_AREA) along one axis, shrinking n source
// pixels to m: for each output pixel, [[source index, weight], ...]. Each
// output covers n / m source pixels; partial pixels count by their overlap
// (cv2 drops overlaps of 1e-3 or less). Enlarging (n < m) uses the same
// overlap rule, which differs from cv2's bilinear there.
function areaWeights(n, m) {
  const scale = n / m, out = [];
  for (let d = 0; d < m; d++) {
    const a = d * scale, b = Math.min(n, a + scale), ws = [];
    for (let i = Math.floor(a); i < Math.ceil(b); i++) {
      const overlap = Math.min(i + 1, b) - Math.max(i, a);
      if (overlap > 1e-3) ws.push([i, overlap / Math.min(scale, n - a)]);
    }
    out.push(ws);
  }
  return out;
}

// An RGBA image (w × h, 0–255) to size × size RGB in [0, 1] by area
// averaging: cv2.resize(img.astype(float32) / 255, (size, size),
// interpolation=cv2.INTER_AREA), HWC order
export function areaResize(rgba, w, h, size = MODEL_SIZE) {
  const wx = areaWeights(w, size), wy = areaWeights(h, size);
  const rows = new Float64Array(h * size * 3);     // horizontal pass
  for (let y = 0; y < h; y++) {
    for (let d = 0; d < size; d++) {
      let r = 0, g = 0, b = 0;
      for (const [i, k] of wx[d]) {
        const p = 4 * (y * w + i);
        r += k * rgba[p]; g += k * rgba[p + 1]; b += k * rgba[p + 2];
      }
      const o = 3 * (y * size + d);
      rows[o] = r; rows[o + 1] = g; rows[o + 2] = b;
    }
  }
  const out = new Float32Array(size * size * 3);
  for (let d = 0; d < size; d++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (const [i, k] of wy[d]) {
        const o = 3 * (i * size + x);
        r += k * rows[o]; g += k * rows[o + 1]; b += k * rows[o + 2];
      }
      const o = 3 * (d * size + x);
      out[o] = r / 255; out[o + 1] = g / 255; out[o + 2] = b / 255;
    }
  }
  return out;
}
