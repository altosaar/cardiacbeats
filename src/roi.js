// Face crop, skin mask and per-frame means, as BeatFormer's preprocessing
// (preprocess/landmarks_extraction.py, ROI_extraction with method
// 'tracking', mask=True, larger_box_coef=1.2), made causal: landmarks are
// median-filtered over the last 5 frames only and the box follows them.
// Pure module; the canvas work is in face-worker.js.
//
// SPDX-License-Identifier: GPL-3.0-only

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

// Per-frame means of a 96×96 RGBA crop (masked pixels are 0):
//   model: min-max over all pixels and channels to 0..255 (floor), then the
//          mean of each channel over all pixels (spec §4.3, bit-exact in float64)
//   pos:   mean of each channel over the non-zero (skin) pixels (§4.6)
export function frameMeans(rgba) {
  const n = rgba.length >> 2;
  let mn = 255, mx = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = rgba[i + c];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
  }
  const range = mx - mn || 1;
  const model = [0, 0, 0], pos = [0, 0, 0];
  let skin = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    model[0] += Math.floor((r - mn) * 255 / range);
    model[1] += Math.floor((g - mn) * 255 / range);
    model[2] += Math.floor((b - mn) * 255 / range);
    if (r + g + b > 0) {
      pos[0] += r; pos[1] += g; pos[2] += b;
      skin++;
    }
  }
  return {
    model: model.map(v => v / n),
    pos: skin ? pos.map(v => v / skin) : null,
    skin: skin / n,
  };
}
