// rPPG signal processing: pure functions on typed arrays, no allocation
// outside the call, deterministic in every browser.
//
// estimate(t, rgb, rescan, {compat, method}) runs the whole chain on one window:
//   compat: the v0.1.0 estimator (biased fps, rescan jumps subtracted,
//           λ = fps, 3 box filters, DFT argmax, one-bin resolution),
//           reproducing its goldens without OpenCV
//   default: unbiased sample rate, no box filters (they tilt the noise
//           toward the low band), Hann window, a coarse spectrum refined
//           to ≤ 0.5 BPM steps around its peak, log-parabolic peak
//           interpolation, and an SNR

export const LOW_BPM = 42;
export const HIGH_BPM = 240;
const SNR_MIN_HALF_WIDTH_BPM = 6;

// Signal pieces shared by both modes (v0.1.0 heartbeat.js semantics)

// Remove the step at each rescan sample: subtract the original
// sample-to-sample jump from every later sample
export function denoise(x, rescan) {
  let offset = 0, previous = x[0];
  for (let i = 1; i < x.length; i++) {
    const original = x[i];
    if (rescan[i]) offset += original - previous;
    previous = original;
    x[i] -= offset;
  }
  return x;
}

// z-score with the population standard deviation
export function standardize(x) {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (x[i] - mean) ** 2;
  const sd = Math.sqrt(v / n) || 1;
  for (let i = 0; i < n; i++) x[i] = (x[i] - mean) / sd;
  return x;
}

// Smoothness-priors detrending (Tarvainen et al. 2002):
// x ← x − (I + λ²DᵀD)⁻¹x, with D the second-difference operator. The
// system is symmetric pentadiagonal, solved by banded Cholesky in O(n).
export function detrend(x, lambda) {
  const n = x.length, l2 = lambda * lambda;
  const {a0, a1, a2, d, e, f, z} = detrendScratch(n);
  // Bands of A = I + λ²DᵀD: a0 main diagonal, a1 and a2 the first and
  // second superdiagonals
  a0.fill(1);
  a1.fill(0);
  a2.fill(0);
  const c = [1, -2, 1];
  for (let k = 0; k < n - 2; k++) {
    for (let p = 0; p < 3; p++) {
      a0[k + p] += l2 * c[p] * c[p];
      if (p < 2) a1[k + p] += l2 * c[p] * c[p + 1];
      if (p < 1) a2[k + p] += l2 * c[p] * c[p + 2];
    }
  }
  // A = L Lᵀ with L lower triangular, bandwidth 2: d diagonal, e and f the
  // first and second subdiagonals
  for (let i = 0; i < n; i++) {
    f[i] = i >= 2 ? a2[i - 2] / d[i - 2] : 0;
    e[i] = i >= 1 ? (a1[i - 1] - (i >= 2 ? f[i] * e[i - 1] : 0)) / d[i - 1] : 0;
    d[i] = Math.sqrt(a0[i] - e[i] * e[i] - f[i] * f[i]);
  }
  // Solve L y = x, then Lᵀ z = y; the trend is z
  for (let i = 0; i < n; i++) {
    z[i] = (x[i] - (i >= 1 ? e[i] * z[i - 1] : 0) - (i >= 2 ? f[i] * z[i - 2] : 0)) / d[i];
  }
  for (let i = n - 1; i >= 0; i--) {
    z[i] = (z[i] - (i + 1 < n ? e[i + 1] * z[i + 1] : 0) - (i + 2 < n ? f[i + 2] * z[i + 2] : 0)) / d[i];
  }
  for (let i = 0; i < n; i++) x[i] -= z[i];
  return x;
}

// Work arrays for detrend, per window length (a few lengths occur)
const detrendScratches = new Map();

function detrendScratch(n) {
  let s = detrendScratches.get(n);
  if (!s) detrendScratches.set(n, s = Object.fromEntries(['a0', 'a1', 'a2', 'd', 'e', 'f', 'z'].map(k => [k, new Float64Array(n)])));
  return s;
}

// `passes` box filters of `k` samples, as cv.blur with a k x 1 kernel:
// window [i - floor(k/2), i - floor(k/2) + k - 1], reflect-101 borders
export function movingAverage(x, passes, k) {
  const n = x.length, src = new Float64Array(n), a = Math.floor(k / 2);
  const at = j => j < 0 ? src[-j] : j >= n ? src[2 * n - 2 - j] : src[j];
  for (let p = 0; p < passes; p++) {
    src.set(x);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = i - a; j < i - a + k; j++) s += at(j);
      x[i] = s / k;
    }
  }
  return x;
}

// Pulse signals from RGB (A11)

// Plain green channel
function green(r, g) {
  return Float64Array.from(g);
}

// Sliding-window projection shared by POS and CHROM: in windows of l
// samples, normalize each channel by its mean, project to two signals and
// combine them with α = σ(s1)/σ(s2); overlap-add the zero-mean result
function project(r, g, b, fs, pair) {
  const n = r.length, l = Math.max(2, Math.round(1.6 * fs)), h = new Float64Array(n);
  const s1 = new Float64Array(l), s2 = new Float64Array(l);
  for (let m = 0; m + l <= n; m++) {
    let mr = 0, mg = 0, mb = 0;
    for (let i = m; i < m + l; i++) { mr += r[i]; mg += g[i]; mb += b[i]; }
    mr /= l; mg /= l; mb /= l;
    for (let i = 0; i < l; i++) [s1[i], s2[i]] = pair(r[m + i] / mr, g[m + i] / mg, b[m + i] / mb);
    const alpha = sd(s1) / (sd(s2) || 1);
    let mean = 0;
    for (let i = 0; i < l; i++) mean += s1[i] + alpha * s2[i];
    mean /= l;
    for (let i = 0; i < l; i++) h[m + i] += s1[i] + alpha * s2[i] - mean;
  }
  return h;
}

function sd(x) {
  let m = 0, v = 0;
  for (const a of x) m += a;
  m /= x.length;
  for (const a of x) v += (a - m) ** 2;
  return Math.sqrt(v / x.length);
}

// POS (Wang et al. 2017): s1 = G − B, s2 = G + B − 2R
const pos = (r, g, b, fs) => project(r, g, b, fs, (R, G, B) => [G - B, G + B - 2 * R]);

// CHROM (de Haan and Jeanne 2013): x = 3R − 2G, y = 1.5R + G − 1.5B, s = x − αy,
// negated so that, like the others, it peaks when green does
const chrom = (r, g, b, fs) => project(r, g, b, fs, (R, G, B) => [2 * G - 3 * R, 1.5 * R + G - 1.5 * B]);

export const METHODS = {green, pos, chrom};

const PAIRS = {
  pos: (R, G, B) => [G - B, G + B - 2 * R],
  chrom: (R, G, B) => [2 * G - 3 * R, 1.5 * R + G - 1.5 * B],
};

// The newest sample of the method's pulse signal, for the beat detector:
// green as is; POS or CHROM projected over the last 1.6 s (a causal
// version of their overlap-add)
export function latestPulse(rgb, fs, method) {
  const n = rgb.length;
  if (method === 'green' || !PAIRS[method]) return rgb[n - 1][1];
  const l = Math.min(n, Math.max(2, Math.round(1.6 * fs)));
  const mean = [0, 0, 0];
  for (let i = n - l; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += rgb[i][c] / l;
  const s1 = new Float64Array(l), s2 = new Float64Array(l);
  for (let i = 0; i < l; i++) {
    const v = rgb[n - l + i];
    [s1[i], s2[i]] = PAIRS[method](v[0] / mean[0], v[1] / mean[1], v[2] / mean[2]);
  }
  return s1[l - 1] + sd(s1) / (sd(s2) || 1) * s2[l - 1];
}

// Spectrum

const fftTables = new Map();

// In-place iterative radix-2 FFT; re and im have a power-of-two length
export function fft(re, im) {
  const n = re.length;
  let tables = fftTables.get(n);
  if (!tables) {
    const rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0, bits = Math.log2(n); i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos(-2 * Math.PI * i / n);
      sin[i] = Math.sin(-2 * Math.PI * i / n);
    }
    fftTables.set(n, tables = {rev, cos, sin});
  }
  const {rev, cos, sin} = tables;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k, b = a + half;
        const wr = cos[k * step], wi = sin[k * step];
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

// The whole estimator on one window. t in ms, rgb an array of [r, g, b]
// (or a Float64Array of interleaved r, g, b), rescan a boolean per sample.
export function estimate(t, rgb, rescan, {compat = false, method = 'green'} = {}) {
  const n = t.length;
  const span = t[n - 1] - t[0];
  // v0.1.0 divides n, not n - 1 intervals, by the span
  const fs = (compat ? n : n - 1) / span * 1000;
  const r = new Float64Array(n), g = new Float64Array(n), b = new Float64Array(n);
  const flat = ArrayBuffer.isView(rgb);
  for (let i = 0; i < n; i++) {
    r[i] = flat ? rgb[3 * i] : rgb[i][0];
    g[i] = flat ? rgb[3 * i + 1] : rgb[i][1];
    b[i] = flat ? rgb[3 * i + 2] : rgb[i][2];
  }
  denoise(r, rescan);
  denoise(g, rescan);
  denoise(b, rescan);
  const x = (compat ? green : METHODS[method])(r, g, b, fs);
  standardize(x);
  detrend(x, fs);
  // The goldens compare the detrended signal before the box filters
  const detrended = compat ? Float64Array.from(x) : x;
  if (compat) movingAverage(x, 3, Math.max(Math.floor(fs / 6), 2));
  const result = compat ? peakCompat(x, fs) : peakWindowed(x, fs, span / 1000);
  return {...result, fs, windowS: span / 1000, detrended, wave: x};
}

// v0.1.0: DFT magnitude over the band bins, first maximum wins
function peakCompat(x, fs) {
  const n = x.length;
  const low = Math.floor(n * LOW_BPM / 60 / fs), high = Math.ceil(n * HIGH_BPM / 60 / fs);
  const bpm = [], power = [];
  let best = -1, bestMag = -Infinity;
  for (let k = low; k <= high; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      re += x[i] * Math.cos(2 * Math.PI * k * i / n);
      im -= x[i] * Math.sin(2 * Math.PI * k * i / n);
    }
    const mag = Math.hypot(re, im);
    if (mag > bestMag) { bestMag = mag; best = k; }
    bpm.push(k * fs / n * 60);
    power.push(mag * mag);
  }
  const binBpm = fs / n * 60;
  return {bpm: best * binBpm, binBpm, snrDb: snr(bpm, power, best - low, binBpm), spectrum: {bpm, power, peakBpm: best * binBpm}};
}

// Per-size scratch for the real FFT: the half-size complex buffers and
// the twiddles e^(−2πik/size) that unpack them
const realFftScratch = new Map();

function scratchFor(size) {
  let s = realFftScratch.get(size);
  if (!s) {
    const half = size / 2, twr = new Float64Array(half), twi = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      twr[k] = Math.cos(-2 * Math.PI * k / size);
      twi[k] = Math.sin(-2 * Math.PI * k / size);
    }
    realFftScratch.set(size, s = {re: new Float64Array(half), im: new Float64Array(half), twr, twi});
  }
  return s;
}

const REFINE_STEPS = 8;     // fine grid: an eighth of a coarse bin
const REFINE_BINS = 2;      // searched on each side of the coarse maximum
const hannWindows = new Map();

function hann(n) {
  let w = hannWindows.get(n);
  if (!w) hannWindows.set(n, w = Float64Array.from({length: n}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))));
  return w;
}

// Power of the windowed signal at `bpm` (Goertzel)
function powerAt(xw, fs, bpm) {
  const c = 2 * Math.cos(2 * Math.PI * bpm / 60 / fs);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < xw.length; i++) {
    const s0 = xw[i] + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

// Hann window; a coarse spectrum from a real FFT twice the window's length
// (argmax, SNR and display); then the power on a grid an eighth of a
// coarse bin apart around the coarse maximum, and parabolic interpolation
// of the log power there. The real input is packed into a half-size
// complex FFT (even samples real, odd imaginary).
function peakWindowed(x, fs, windowS) {
  const n = x.length, w = hann(n), xw = new Float64Array(n);
  for (let i = 0; i < n; i++) xw[i] = x[i] * w[i];
  let size = 1;
  while (size < 2 * n) size *= 2;
  const half = size / 2, {re, im, twr, twi} = scratchFor(size);
  re.fill(0);
  im.fill(0);
  for (let i = 0; i < n; i++) {
    if (i & 1) im[i >> 1] = xw[i];
    else re[i >> 1] = xw[i];
  }
  fft(re, im);
  const coarseBpm = fs / size * 60;
  const low = Math.ceil(LOW_BPM / coarseBpm), high = Math.floor(HIGH_BPM / coarseBpm);
  const bpm = new Float32Array(high - low + 1), power = new Float32Array(high - low + 1);
  let best = low;
  for (let k = low; k <= high; k++) {
    // X[k] = E[k] + e^(−2πik/size)·O[k], with E and O the spectra of the
    // even and odd samples: E = (Z[k] + Z*[half−k]) / 2, O = (Z[k] − Z*[half−k]) / 2i
    const j = half - k;
    const er = (re[k] + re[j]) / 2, ei = (im[k] - im[j]) / 2;
    const or = (im[k] + im[j]) / 2, oi = (re[j] - re[k]) / 2;
    const xr = er + or * twr[k] - oi * twi[k], xi = ei + or * twi[k] + oi * twr[k];
    bpm[k - low] = k * coarseBpm;
    power[k - low] = xr * xr + xi * xi;
    if (power[k - low] > power[best - low]) best = k;
  }
  // Refine on the fine grid, inside the band
  const step = coarseBpm / REFINE_STEPS;
  const fine = [];
  for (let j = -REFINE_BINS * REFINE_STEPS; j <= REFINE_BINS * REFINE_STEPS; j++) {
    const f = best * coarseBpm + j * step;
    if (f >= LOW_BPM && f <= HIGH_BPM) fine.push([f, powerAt(xw, fs, f)]);
  }
  let top = 0;
  for (let j = 1; j < fine.length; j++) if (fine[j][1] > fine[top][1]) top = j;
  let peak = fine[top][0];
  if (top > 0 && top < fine.length - 1) {
    const [a, b, c] = [fine[top - 1][1], fine[top][1], fine[top + 1][1]].map(p => Math.log(p + 1e-300));
    const denom = a - 2 * b + c;
    if (denom < 0) peak += 0.5 * (a - c) / denom * step;
  }
  // The Hann main lobe spans ±2 bins of the unpadded window
  return {bpm: peak, binBpm: step, snrDb: snr(bpm, power, best - low, 2 * 60 / windowS), spectrum: {bpm, power, peakBpm: peak}};
}

// Power near the peak over the power in the rest of the band. "Near" is the
// peak's main lobe (halfWidth BPM) but at least ±6 BPM (de Haan 2013).
function snr(bpm, power, peak, halfWidth) {
  const width = Math.max(halfWidth, SNR_MIN_HALF_WIDTH_BPM);
  let inside = 0, outside = 0;
  for (let i = 0; i < power.length; i++) {
    if (Math.abs(bpm[i] - bpm[peak]) <= width) inside += power[i];
    else outside += power[i];
  }
  return 10 * Math.log10(inside / (outside || 1e-300));
}
