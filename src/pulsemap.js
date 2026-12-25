// The pulse map: where on the face the colour changes with the pulse, as
// a picture of what an rPPG method works from. It is POS (Wang et al.
// 2017) on every cell of ME-rPPG's 36×36 crop; ME-rPPG's own computation
// is not shown, and the map takes no part in the beat timing.
//
// Per cell and frame:
//   - each colour over its own running mean, minus 1 (POS's temporal
//     normalization);
//   - POS's two projections, s1 = G − B and s2 = G + B − 2R, each
//     band-passed (the difference of two running means, about 0.6–3 Hz);
//   - the cell's pulse p = s1 + α s2, with α = sd(S1) / sd(S2) of the
//     whole face's means S1 and S2, as POS has it.
// The face's pulse P is the mean of p over the cells. A cell's weight is
// its regression on P over the last seconds, cov(p, P) / var(P): 1 on
// average, more where the skin pulses most, 0 where nothing does (eyes,
// hair, background). Cells off the face (roi.js faceMask) draw nothing:
// the light on a wall flickers with the room's, and with the camera's
// exposure. The tint goes towards the weight times the pulse's
// level now, so the skin that carries the pulse reddens on each beat. POS's
// signal falls as blood fills the skin (blood absorbs green most), so the
// level is highest at P's troughs.
//
// Against flicker, three things a mixing desk would do to a meter:
//   - space: each weight is averaged with its neighbours (3×3), since skin
//     pulses in patches and a cell's noise is its own;
//   - a soft floor: weights under WEIGHT_FLOOR draw nothing, and the tint
//     rises smoothly from there (smoothstep), so faint noise stays grey;
//   - time: the tint rises quickly (RISE_S) and falls slowly (FALL_S),
//     like a peak meter, so a beat shows within two frames and fades out
//     over the rest of it.
//
// A moving head changes every cell far more than the pulse does: the map
// means something on a still face only. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {MAX_GAP_MS} from './window.js';
import {MODEL_SIZE} from './roi.js';

const MEAN_S = 1.6;              // POS's window
const FAST_S = 0.05, SLOW_S = 0.25;
const MAP_S = 3;                 // the weights' memory
const WEIGHT_FLOOR = 0.25;       // weights under this draw nothing
const FULL_WEIGHT = 2;           // a cell pulsing this many times the face's average is fully red
const RISE_S = 0.06, FALL_S = 0.2;
const DT_MAX_S = 0.1;

export class PulseMap {
  constructor(size = MODEL_SIZE) {
    this.size = size;
    this.n = size * size;
    this.mean = new Float32Array(3 * this.n);
    // Per cell: the fast and slow running means of s1 and of s2
    this.filters = new Float32Array(4 * this.n);
    this.p1 = new Float32Array(this.n);
    this.p2 = new Float32Array(this.n);
    this.cov = new Float32Array(this.n);
    this.weights = new Float32Array(this.n);
    this.rows = new Float32Array(this.n);     // the weights averaged along each row
    this.tint = new Float32Array(this.n);
    this.reset();
  }

  reset() {
    this.tPrev = null;
    this.filters.fill(0);
    this.cov.fill(0);
    this.weights.fill(0);
    this.tint.fill(0);
    this.v1 = this.v2 = this.power = 0;
    this.level = 0;
  }

  // One frame: capture time t (ms), its crop (size·size·3 RGB in
  // [0, 1], HWC) and which cells are on the face (1 or 0 each; all, if
  // left out). Returns the tint per cell, 0..1 (the same array each time)
  push(t, crop, mask = null) {
    const {size, n, mean, filters, p1, p2, cov, weights, rows, tint} = this;
    if (this.tPrev === null || t - this.tPrev > MAX_GAP_MS) {
      this.reset();
      mean.set(crop);
      this.tPrev = t;
      return tint;
    }
    const dt = Math.min(DT_MAX_S, (t - this.tPrev) / 1000);
    this.tPrev = t;
    const k = tau => 1 - Math.exp(-dt / tau);
    const kMean = k(MEAN_S), kFast = k(FAST_S), kSlow = k(SLOW_S), kMap = k(MAP_S), kRise = k(RISE_S), kFall = k(FALL_S);
    let S1 = 0, S2 = 0;
    for (let c = 0; c < n; c++) {
      const i = 3 * c, f = 4 * c;
      for (let j = i; j < i + 3; j++) mean[j] += kMean * (crop[j] - mean[j]);
      const r = crop[i] / (mean[i] || 1) - 1, g = crop[i + 1] / (mean[i + 1] || 1) - 1, b = crop[i + 2] / (mean[i + 2] || 1) - 1;
      const s1 = g - b, s2 = g + b - 2 * r;
      filters[f] += kFast * (s1 - filters[f]);
      filters[f + 1] += kSlow * (s1 - filters[f + 1]);
      filters[f + 2] += kFast * (s2 - filters[f + 2]);
      filters[f + 3] += kSlow * (s2 - filters[f + 3]);
      S1 += p1[c] = filters[f] - filters[f + 1];
      S2 += p2[c] = filters[f + 2] - filters[f + 3];
    }
    S1 /= n;
    S2 /= n;
    this.v1 += kMap * (S1 * S1 - this.v1);
    this.v2 += kMap * (S2 * S2 - this.v2);
    const alpha = this.v2 > 0 ? Math.sqrt(this.v1 / this.v2) : 0;
    const P = S1 + alpha * S2;
    this.power += kMap * (P * P - this.power);
    // A sinusoid's level runs from 0 at its crest to 1 at its trough
    this.level = this.power > 0 ? Math.min(1, Math.max(0, 0.5 - 0.5 * P / Math.sqrt(2 * this.power))) : 0;
    for (let c = 0; c < n; c++) {
      cov[c] += kMap * ((p1[c] + alpha * p2[c]) * P - cov[c]);
      weights[c] = this.power > 0 ? cov[c] / this.power : 0;
    }
    // 3×3 mean of the weights, a row pass then a column pass (edges
    // average what there is), then the tint
    const mean3 = (a, c, step, at) => at === 0 ? (a[c] + a[c + step]) / 2 : at === size - 1 ? (a[c - step] + a[c]) / 2
      : (a[c - step] + a[c] + a[c + step]) / 3;
    for (let c = 0; c < n; c++) rows[c] = mean3(weights, c, 1, c % size);
    for (let c = 0; c < n; c++) {
      const u = Math.min(1, Math.max(0, (mean3(rows, c, size, c / size | 0) - WEIGHT_FLOOR) / (FULL_WEIGHT - WEIGHT_FLOOR)));
      const target = mask && !mask[c] ? 0 : u * u * (3 - 2 * u) * this.level;
      tint[c] += (target > tint[c] ? kRise : kFall) * (target - tint[c]);
    }
    return tint;
  }
}

// The crop in grey, reddened by the tint: RGBA bytes for a size × size
// canvas (4 per cell)
export function renderPulseMap(crop, tint, rgba = new Uint8ClampedArray(4 * tint.length)) {
  for (let c = 0; c < tint.length; c++) {
    const grey = 255 * (0.3 * crop[3 * c] + 0.59 * crop[3 * c + 1] + 0.11 * crop[3 * c + 2]), a = tint[c];
    rgba[4 * c] = grey + a * (255 - grey);
    rgba[4 * c + 1] = rgba[4 * c + 2] = grey * (1 - a);
    rgba[4 * c + 3] = 255;
  }
  return rgba;
}
