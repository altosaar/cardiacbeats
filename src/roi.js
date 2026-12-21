// Face crops for the two signals, pure; the canvas work is in face-worker.js.
//
//   ME-rPPG: the bounding box of the face mesh, resized to 36×36 by area
//     averaging, RGB in [0, 1] (as ME-rPPG's main.py: crop_face).
//   POS: a skin mask and its mean colour, as BeatFormer's preprocessing
//     (preprocess/landmarks_extraction.py, ROI_extraction with method
//     'tracking', mask=True, larger_box_coef=1.2), made causal: landmarks are
//     median-filtered over the last 5 frames only and the box follows them.
//
// SPDX-License-Identifier: GPL-3.0-only

export const MODEL_SIZE = 36;
export const SIZE = 96;
const BOX_COEF = 1.2;
const MEDIAN_FRAMES = 5;

// MediaPipe face-mesh indices of the mask polygons (from the reference)
export const KEEP = [
  [54, 21, 162, 127, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379,
    365, 397, 288, 361, 323, 454, 356, 389, 251, 284, 332, 297, 338, 10, 109, 67, 103],
  [139, 21, 143, 116, 123, 147, 213, 192, 214, 210, 211, 32, 208, 199, 428, 262, 431, 430, 434, 416,
    433, 376, 352, 345, 372, 368, 251, 284, 332, 297, 338, 10, 109, 67, 103, 54],
  [10, 109, 67, 103, 54, 21, 162, 127, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 151,
    9, 8, 168, 6, 197, 195, 5, 4, 1, 19, 94, 2, 164, 0, 37, 39, 40, 185, 57, 146, 91, 181, 84, 17, 18,
    200, 199, 175],
  [152, 377, 400, 378, 379, 365, 397, 288, 361, 323, 454, 356, 389, 251, 284, 332, 297, 338, 10, 151,
    9, 8, 168, 6, 197, 195, 5, 4, 1, 19, 94, 2, 164, 0, 267, 269, 270, 409, 287, 375, 321, 405, 314,
    17, 18, 200, 199, 175],
];
export const CUT = [
  [76, 184, 74, 73, 72, 11, 302, 303, 304, 408, 306, 307, 320, 404, 315, 16, 85, 180, 90, 96, 62],
  [263, 249, 390, 373, 374, 380, 381, 382, 362, 466, 388, 387, 386, 385, 384, 398],
  [243, 173, 246, 161, 160, 159, 158, 157, 173, 33, 7, 163, 144, 145, 153, 154, 155, 133],
];

// Causal median of the last 5 frames of landmarks, per coordinate, rounded
// to whole pixels as the reference does. points: [[x, y], ...] in pixels
export class LandmarkSmoother {
  constructor() { this.history = []; }
  reset() { this.history = []; }
  push(points) {
    this.history.push(points);
    if (this.history.length > MEDIAN_FRAMES) this.history.shift();
    const n = this.history.length, col = new Float64Array(n);
    const median = (i, c) => {
      for (let k = 0; k < n; k++) col[k] = this.history[k][i][c];
      col.sort();
      return n % 2 ? col[n >> 1] : (col[n / 2 - 1] + col[n / 2]) / 2;
    };
    return points.map((_, i) => [Math.trunc(median(i, 0)), Math.trunc(median(i, 1))]);
  }
}

// cv2.boundingRect of integer points: {x, y, w, h}, w and h inclusive
export function boundingRect(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return {x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1};
}

// The crop box. As in the reference, the box keeps the size of the first
// frame (`first`, from the first frame of the current buffer); its corner
// follows the current landmarks. Returns {x, y, side} in frame pixels.
export function cropBox(points, first, frameW, frameH) {
  const {x, y} = boundingRect(points);
  const {w, h} = first;
  const square = Math.max(w, h);
  let nx = Math.max(0, x + (w >> 1) - (square >> 1));
  let ny = Math.max(0, y + (h >> 1) - (square >> 1));
  nx = Math.trunc(Math.max(0, nx - (BOX_COEF - 1) / 2 * square));
  ny = Math.trunc(Math.max(0, ny - (BOX_COEF - 1) / 2 * square));
  const side = Math.trunc(BOX_COEF * square);
  if (nx + side > frameW) nx = Math.max(0, frameW - side);
  if (ny + side > frameH) ny = Math.max(0, frameH - side);
  return {x: nx, y: ny, side};
}

// POS means of a 96×96 RGBA crop (masked pixels are 0): the mean of each
// channel over the skin (non-zero) pixels, and the skin's share of the crop
export function skinMeans(rgba) {
  const pos = [0, 0, 0];
  let skin = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    if (r + g + b > 0) {
      pos[0] += r; pos[1] += g; pos[2] += b;
      skin++;
    }
  }
  return {pos: skin ? pos.map(v => v / skin) : null, skin: skin / (rgba.length >> 2)};
}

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
