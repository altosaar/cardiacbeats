// Tap scoring for the carotid test: tap on each pulse you feel and compare
// it with the nearest kick. It only measures; nothing here moves the clock,
// so a bias stays visible. Pure module; times are performance.now() ms.
//
// SPDX-License-Identifier: GPL-3.0-only

const KEEP = 30;                 // offsets in the statistics
const RATE_TAPS = 8;             // taps in the tap rate
const MAX_IBI_MS = 2000;

export class TapScore {
  constructor() { this.reset(); }

  reset() {
    this.ticks = [];             // kick times (tPlay)
    this.taps = [];
    this.offsets = [];
  }

  tick(tPlay) {
    this.ticks.push(tPlay);
    if (this.ticks.length > 64) this.ticks.shift();
  }

  // Tap at t: offset to the nearest kick within half a beat (positive:
  // the tap came after the kick). Returns the offset or null.
  tap(t) {
    this.taps.push(t);
    if (this.taps.length > 64) this.taps.shift();
    let best = null;
    for (let i = 0; i < this.ticks.length; i++) {
      if (best === null || Math.abs(this.ticks[i] - t) < Math.abs(this.ticks[best] - t)) best = i;
    }
    if (best === null) return null;
    const gap = this.ticks[best + 1] - this.ticks[best] || this.ticks[best] - this.ticks[best - 1];
    const offset = t - this.ticks[best];
    if (!(Math.abs(offset) <= gap / 2)) return null;
    this.offsets.push(offset);
    if (this.offsets.length > KEEP) this.offsets.shift();
    return offset;
  }

  stats() {
    const n = this.offsets.length;
    const mean = n ? this.offsets.reduce((a, b) => a + b, 0) / n : NaN;
    const sd = n > 1 ? Math.sqrt(this.offsets.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : NaN;
    const ibis = this.taps.slice(-RATE_TAPS).map((t, i, a) => t - a[i - 1]).slice(1).filter(d => d > 250 && d < MAX_IBI_MS);
    const sorted = ibis.sort((a, b) => a - b);
    const bpm = sorted.length >= 3 ? 60000 / sorted[sorted.length >> 1] : NaN;
    return {n, mean, sd, bpm};
  }
}
