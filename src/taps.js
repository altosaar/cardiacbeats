// Taps on each pulse you feel, two ways. TapScore compares each with the
// nearest kick and only measures. Calibration, fed by pinches, moves the
// kicks: a constant offset from the beat filter's beats, the median of a
// run of pinches. Pure module; times are performance.now() ms.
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

// The kicks' offset from the filter's beats, set by pinching on each pulse
// felt: the kick marks a point of the pulse wave at the face, which the
// camera stamps late, so the pulse at the neck is a constant away (the
// README's carotid test). A run is pinches under RUN_GAP_MS apart. From
// RUN_MIN pinches on, each one sets the offset to the median of the run's
// last RUN_MAX, as long as they agree (robust sd within MAX_SD_MS: the
// median of 8 is then good to about 35 ms); pinches that scatter more say
// nothing about a constant, and leave it alone.
const RUN_MIN = 8, RUN_MAX = 16;
const RUN_GAP_MS = 2000;
const MAX_SD_MS = 80;
export const MAX_OFFSET_MS = 300;

const median = a => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export class Calibration {
  constructor(offset = 0) {
    this.offset = Math.min(MAX_OFFSET_MS, Math.max(-MAX_OFFSET_MS, Number(offset) || 0));
    this.beats = [];             // the filter's beat times, before the offset
    this.run = [];               // pinch − beat, the last RUN_MAX of this run
    this.n = 0;                  // pinches in this run
    this.last = -Infinity;
  }

  beat(t) {
    this.beats.push(t);
    if (this.beats.length > 64) this.beats.shift();
  }

  // What the next pinch, at about t, will count as in its run (if a kick is near it)
  count(t) {
    return (t - this.last > RUN_GAP_MS ? 0 : this.n) + 1;
  }

  // A pinch at t. Returns {n, of, set}: the pinches in this run, how many
  // it takes, and whether this one set the offset (from `of` pinches on,
  // not set means they are too uneven). Without a kick near it, a pinch
  // counts for nothing: n is 0
  pinch(t) {
    if (t - this.last > RUN_GAP_MS) [this.run, this.n] = [[], 0];
    this.last = t;
    const b = this.beats, i = b.reduce((best, u, j) => Math.abs(u - t) < Math.abs(b[best] - t) ? j : best, 0);
    const gap = b[i + 1] - b[i] || b[i] - b[i - 1];
    if (!(Math.abs(t - b[i]) <= gap / 2)) return {n: 0, of: RUN_MIN, set: false};
    this.run.push(t - b[i]);
    if (this.run.length > RUN_MAX) this.run.shift();
    const out = {n: ++this.n, of: RUN_MIN, set: false};
    if (this.run.length < RUN_MIN) return out;
    const m = median(this.run);
    if (1.4826 * median(this.run.map(d => Math.abs(d - m))) > MAX_SD_MS) return out;
    this.offset = Math.min(MAX_OFFSET_MS, Math.max(-MAX_OFFSET_MS, m));
    return {...out, set: true};
  }
}
