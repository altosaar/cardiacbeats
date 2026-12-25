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
// pixels to m: output pixel d sums w[k] × source pixel idx[k] over k from
// from[d] to from[d + 1]. Each output covers n / m source pixels; partial
// pixels count by their overlap (cv2 drops overlaps of 1e-3 or less).
// Enlarging (n < m) uses the same overlap rule, which differs from cv2's
// bilinear there.
function areaWeights(n, m) {
  const scale = n / m, from = new Int32Array(m + 1), idx = [], w = [];
  for (let d = 0; d < m; d++) {
    const a = d * scale, b = Math.min(n, a + scale);
    for (let i = Math.floor(a); i < Math.ceil(b); i++) {
      const overlap = Math.min(i + 1, b) - Math.max(i, a);
      if (overlap > 1e-3) { idx.push(i); w.push(overlap / Math.min(scale, n - a)); }
    }
    from[d + 1] = idx.length;
  }
  return {from, idx: Int32Array.from(idx), w: Float64Array.from(w)};
}

// An RGBA image (w × h, 0–255) to size × size RGB in [0, 1] by area
// averaging: cv2.resize(img.astype(float32) / 255, (size, size),
// interpolation=cv2.INTER_AREA), HWC order
export function areaResize(rgba, w, h, size = MODEL_SIZE) {
  const wx = areaWeights(w, size), wy = areaWeights(h, size);
  const rows = new Float64Array(h * size * 3);     // horizontal pass
  for (let y = 0, o = 0; y < h; y++) {
    for (let d = 0; d < size; d++, o += 3) {
      let r = 0, g = 0, b = 0;
      for (let k = wx.from[d]; k < wx.from[d + 1]; k++) {
        const p = 4 * (y * w + wx.idx[k]), c = wx.w[k];
        r += c * rgba[p]; g += c * rgba[p + 1]; b += c * rgba[p + 2];
      }
      rows[o] = r; rows[o + 1] = g; rows[o + 2] = b;
    }
  }
  const out = new Float32Array(size * size * 3);
  for (let d = 0, o = 0; d < size; d++) {
    for (let x = 0; x < size; x++, o += 3) {
      let r = 0, g = 0, b = 0;
      for (let k = wy.from[d]; k < wy.from[d + 1]; k++) {
        const p = 3 * (wy.idx[k] * size + x), c = wy.w[k];
        r += c * rows[p]; g += c * rows[p + 1]; b += c * rows[p + 2];
      }
      out[o] = r / 255; out[o + 1] = g / 255; out[o + 2] = b / 255;
    }
  }
  return out;
}

// The face box held steady, for the pulse map and the box drawn on the
// video: the landmarks' box jitters by a pixel or two from frame to frame,
// which ME-rPPG was trained with but which makes a picture jump. A One Euro
// filter (Casiez et al. 2012) on the box's centre and size: a low-pass
// whose cut-off rises with speed, so a still face is held still and a
// moving one is followed without lag. The cut-off is MIN_CUTOFF_HZ at
// rest, plus BETA Hz per frame width a second.
const MIN_CUTOFF_HZ = 0.4, BETA = 8, SPEED_CUTOFF_HZ = 1;

export class BoxFilter {
  constructor() { this.reset(); }

  reset() {
    this.tPrev = null;
    this.v = null;                // centre x, centre y, w, h
    this.speed = [0, 0, 0, 0];
  }

  // The box {x, y, w, h} of the frame at t (ms), in a frame frameW wide.
  // Returns the steady box (not rounded). Starts over after gapMs
  push(t, box, frameW, gapMs = 200) {
    const raw = [box.x + box.w / 2, box.y + box.h / 2, box.w, box.h];
    if (this.tPrev === null || t - this.tPrev > gapMs) {
      this.reset();
      this.v = raw;
    } else if (t > this.tPrev) {
      const dt = (t - this.tPrev) / 1000, gain = hz => { const r = 2 * Math.PI * hz * dt; return r / (r + 1); };
      raw.forEach((x, i) => {
        this.speed[i] += gain(SPEED_CUTOFF_HZ) * ((x - this.v[i]) / dt - this.speed[i]);
        this.v[i] += gain(MIN_CUTOFF_HZ + BETA * Math.abs(this.speed[i]) / frameW) * (x - this.v[i]);
      });
    }
    this.tPrev = t;
    const [cx, cy, w, h] = this.v;
    return {x: cx - w / 2, y: cy - h / 2, w, h};
  }
}

// The face's outline in MediaPipe's mesh, in order around it
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149,
  150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

// Which cells of a box's size × size crop are on the face: 1 where the
// cell's centre is inside the face's outline, else 0. landmarks are
// normalized to the w × h frame; box {x, y, w, h} is in frame pixels
export function faceMask(landmarks, box, w, h, size = MODEL_SIZE, mask = new Uint8Array(size * size)) {
  const xs = FACE_OVAL.map(i => (landmarks[i].x * w - box.x) / box.w * size), ys = FACE_OVAL.map(i => (landmarks[i].y * h - box.y) / box.h * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const x = c + 0.5, y = r + 0.5;
      let inside = 0;
      // Even-odd rule: the edges a ray to the right crosses
      for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
        if ((ys[i] > y) !== (ys[j] > y) && x < xs[i] + (y - ys[i]) * (xs[j] - xs[i]) / (ys[j] - ys[i])) inside ^= 1;
      }
      mask[r * size + c] = inside;
    }
  }
  return mask;
}
