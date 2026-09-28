// Streaming beat detection on the pulse signal, one sample at a time:
// a 2nd-order Butterworth band-pass (0.7-4 Hz) and adaptive-threshold
// peak picking with one-sample confirmation. Each beat is timed by the
// phase of a cosine at the current rate fitted to the last period of the
// filtered signal (a crest is too flat to time from three noisy samples),
// minus the filter's phase at that rate. The next beat is predicted from a
// straight line through the last five beats.
//
//   const beats = new BeatDetector();
//   const beat = beats.push(tMs, value, rescan);  // null or a beat
//   beats.setRate(bpm);                           // spectral rate, for the phase correction

const LOW_HZ = 0.7;
const HIGH_HZ = 4;
const REFRACTORY_MS = 250;
const REFRACTORY_IBI = 0.6;
const ENVELOPE_DECAY_S = 2;
const THRESHOLD = 0.3;
const IBI_TOLERANCE = 0.3;
const PREDICT_BEATS = 5;
const HISTORY_MS = 2000;
const RETUNE = 0.02;

export class BeatDetector {
  constructor() {
    this.fs = null;
    this.rateHz = null;
    this.beats = [];
    this.ibis = [];
    this.bpmIbi = null;
    this.reset();
  }

  // Start over: after a face loss, or when the signal jumps
  reset() {
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
    this.offset = 0;
    this.last = null;
    this.env = 0;
    this.hist = [];
    this.tPrev = null;
    this.beats = [];
    this.ibis = [];
    this.bpmIbi = null;
  }

  // Spectral rate in BPM; the phase correction uses it when set
  setRate(bpm) {
    this.rateHz = bpm / 60;
  }

  // Band-pass biquad (bilinear transform, prewarped at the centre):
  // H(s) = (B s) / (s² + B s + ω0²), ω0 = √(lo·hi), B = hi − lo
  design(fs) {
    this.fs = fs;
    const w0 = 2 * Math.PI * Math.sqrt(LOW_HZ * HIGH_HZ) / fs;
    const q = Math.sqrt(LOW_HZ * HIGH_HZ) / (HIGH_HZ - LOW_HZ);
    const alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha;
    this.b = [alpha / a0, 0, -alpha / a0];
    this.a = [-2 * Math.cos(w0) / a0, (1 - alpha) / a0];
  }

  // Phase of the filter at f Hz, in radians: arg H(e^jω), H = Σb z⁻ᵏ / Σa z⁻ᵏ
  phase(f) {
    const w = 2 * Math.PI * f / this.fs;
    const arg = ([c0, c1, c2]) => Math.atan2(-(c1 * Math.sin(w) + c2 * Math.sin(2 * w)), c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w));
    return arg(this.b) - arg([1, ...this.a]);
  }

  push(t, value, rescan = false) {
    if (this.tPrev !== null) {
      const fs = 1000 / (t - this.tPrev);
      // Smoothed sample rate; redesign when it drifts
      this.fsEst = this.fsEst ? 0.95 * this.fsEst + 0.05 * fs : fs;
      if (!this.fs || Math.abs(this.fsEst - this.fs) > RETUNE * this.fs) this.design(this.fsEst);
    }
    // Start the filter at the first value; remove jumps at rescans
    if (this.last === null) this.offset = value;
    else if (rescan) this.offset += value - this.last;
    this.last = value;
    this.tPrev = t;
    if (!this.fs) return null;

    const x = value - this.offset;
    const y = this.b[0] * x + this.b[1] * this.x1 + this.b[2] * this.x2 - this.a[0] * this.y1 - this.a[1] * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    this.env = Math.max(Math.abs(y), this.env * Math.exp(-1 / (ENVELOPE_DECAY_S * this.fs)));
    this.hist.push([t, y]);
    while (this.hist[0][0] < t - HISTORY_MS) this.hist.shift();
    const n = this.hist.length;
    if (n < 3) return null;

    // Peak at the previous sample, confirmed by this one
    const [[, ya], [tb, yb], [, yc]] = this.hist.slice(-3);
    if (!(yb > ya && yb >= yc && yb > THRESHOLD * this.env)) return null;
    const f = this.rateHz ?? (this.bpmIbi ? this.bpmIbi / 60 : Math.sqrt(LOW_HZ * HIGH_HZ));
    // The filter shifts the crest by −phase/ω; undo that
    const tPeak = this.crest(tb, f) + this.phase(f) / (2 * Math.PI * f) * 1000;
    // At least 250 ms, and 0.6 of the expected interval, since the last beat
    const prev = this.beats.at(-1);
    if (prev !== undefined && tPeak - prev < Math.max(REFRACTORY_MS, REFRACTORY_IBI * 1000 / f)) return null;
    return this.accept(tPeak, yb / this.env);
  }

  // Crest nearest tb of a cosine at f Hz fitted (with an offset) to the
  // last period of the filtered signal
  crest(tb, f) {
    const w = 2 * Math.PI * f / 1000, period = 1000 / f;
    const pts = this.hist.filter(([t]) => t >= this.hist.at(-1)[0] - period);
    // Normal equations for y ≈ a cos(w(t−tb)) + b sin(w(t−tb)) + c
    const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
    for (const [t, y] of pts) {
      const row = [Math.cos(w * (t - tb)), Math.sin(w * (t - tb)), 1];
      for (let i = 0; i < 3; i++) {
        v[i] += row[i] * y;
        for (let j = 0; j < 3; j++) m[i][j] += row[i] * row[j];
      }
    }
    const [a, b] = solve3(m, v);
    const shift = Math.atan2(b, a) / w;
    return Math.abs(shift) < period / 4 ? tb + shift : tb;
  }

  accept(tPeak, height) {
    const prev = this.beats.at(-1);
    const predicted = this.predict();
    this.beats.push(tPeak);
    if (this.beats.length > PREDICT_BEATS) this.beats.shift();
    let ibiMs = null;
    if (prev !== undefined) {
      ibiMs = tPeak - prev;
      this.ibis.push(ibiMs);
      if (this.ibis.length > 5) this.ibis.shift();
      // Mean of the last two IBIs within ±30 % of the recent median
      const sorted = [...this.ibis].sort((a, b) => a - b), median = sorted[sorted.length >> 1];
      const good = this.ibis.filter(i => Math.abs(i - median) <= IBI_TOLERANCE * median).slice(-2);
      if (this.ibis.length >= 2 && good.length) this.bpmIbi = 60000 / (good.reduce((a, b) => a + b, 0) / good.length);
    }
    const regular = ibiMs && this.bpmIbi ? Math.max(0, 1 - Math.abs(ibiMs - 60000 / this.bpmIbi) / (60000 / this.bpmIbi)) : 0;
    return {
      tPeak, ibiMs,
      bpmInstant: ibiMs ? 60000 / ibiMs : null,
      confidence: Math.min(1, height) * regular,
      tPredicted: predicted,
      tNextPredicted: this.predict(),
    };
  }

  // Next beat from a least-squares line through the last five beat times
  predict() {
    const n = this.beats.length;
    if (n < 3) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    this.beats.forEach((t, k) => { sx += k; sy += t; sxx += k * k; sxy += k * t; });
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    const intercept = (sy - slope * sx) / n;
    return intercept + slope * n;
  }
}

// Solve a 3x3 linear system by Cramer's rule
function solve3(m, v) {
  const det = a => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
    a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m) || 1e-300;
  return [0, 1, 2].map(k => det(m.map((row, i) => row.map((x, j) => j === k ? v[i] : x))) / d);
}
