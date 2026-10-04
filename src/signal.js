// HR, SNR and beat peaks of a 10 s pulse window, as BeatFormer's evaluation
// (scripts/evaluate.py, signal_hr): Tarvainen detrend (λ = 100), 1st-order
// Butterworth band-pass 0.66–2.5 Hz run forwards and backwards (scipy
// filtfilt), then the peak of a 2048-bin chirp-z spectrum over the band.
// Detrend and POS are in dsp.js. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {detrend, posWindow} from './dsp.js';

export const FS = 30;
export const F_LO = 0.66;
export const F_HI = 2.5;
const LAMBDA = 100;
const CZT_BINS = 2048;
// butter(1, [0.66, 2.5] / 15, 'bandpass')
const B = [0.16325338007325926, 0, -0.16325338007325926];
const A = [1, -1.6125410388478991, 0.6734932398534815];
const PADLEN = 9;                 // scipy's default, 3 · max(len(a), len(b))
// SNR (spec §4.8): power near the HR and its first harmonic against the
// rest of 0.66–4 Hz, in a 4096-point periodogram of the detrended signal
const SNR_HI = 4;
const SNR_NFFT = 4096;

export const detrended = x => detrend(Float64Array.from(x), LAMBDA);

// Direct-form-II-transposed IIR of order 2 with initial state zi
function lfilter(x, zi) {
  const y = new Float64Array(x.length);
  let [z0, z1] = zi;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], out = B[0] * v + z0;
    z0 = B[1] * v - A[1] * out + z1;
    z1 = B[2] * v - A[2] * out;
    y[i] = out;
  }
  return y;
}

// scipy.signal.lfilter_zi: the steady state for a unit step
const ZI = (() => {
  const [m00, m01, m10, m11] = [1 + A[1], -1, A[2], 1];
  const [r0, r1] = [B[1] - A[1] * B[0], B[2] - A[2] * B[0]];
  const det = m00 * m11 - m01 * m10;
  return [(r0 * m11 - m01 * r1) / det, (m00 * r1 - m10 * r0) / det];
})();

// scipy.signal.filtfilt(B, A, x) with its defaults (odd extension, padlen 9)
export function bandpass(x) {
  const n = x.length, ext = new Float64Array(n + 2 * PADLEN);
  for (let i = 0; i < PADLEN; i++) {
    ext[i] = 2 * x[0] - x[PADLEN - i];
    ext[n + PADLEN + i] = 2 * x[n - 1] - x[n - 2 - i];
  }
  ext.set(x, PADLEN);
  const fwd = lfilter(ext, ZI.map(z => z * ext[0]));
  fwd.reverse();
  const back = lfilter(fwd, ZI.map(z => z * fwd[0]));
  back.reverse();
  return back.slice(PADLEN, PADLEN + n);
}

// |Σ x[n] e^{−2πi f n / fs}|² at each frequency in freqs (Hz)
function power(x, freqs) {
  const out = new Float64Array(freqs.length);
  freqs.forEach((f, k) => {
    const w = -2 * Math.PI * f / FS, cw = Math.cos(w), sw = Math.sin(w);
    let re = 0, im = 0, c = 1, s = 0;
    for (let i = 0; i < x.length; i++) {
      re += x[i] * c; im += x[i] * s;
      [c, s] = [c * cw - s * sw, c * sw + s * cw];
    }
    out[k] = re * re + im * im;
  });
  return out;
}

const CZT_FREQS = Array.from({length: CZT_BINS}, (_, k) => F_LO + (F_HI - F_LO) * k / (CZT_BINS - 1));
const SNR_FREQS = [];
for (let k = Math.ceil(F_LO * SNR_NFFT / FS); k * FS / SNR_NFFT <= SNR_HI; k++) SNR_FREQS.push(k * FS / SNR_NFFT);

function demean(x) {
  let m = 0;
  for (const v of x) m += v;
  m /= x.length;
  return x.map(v => v - m);
}

// HR in BPM at the chirp-z peak of the mean-removed filtered signal
export function czHr(filtered) {
  const p = power(demean(filtered), CZT_FREQS);
  let best = 0;
  for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k;
  return 60 * CZT_FREQS[best];
}

export function snrDb(det, bpm) {
  const p = power(demean(det), SNR_FREQS), f0 = bpm / 60;
  let sig = 0, noise = 0;
  SNR_FREQS.forEach((f, k) => {
    if (Math.abs(f - f0) <= 0.1 || Math.abs(f - 2 * f0) <= 0.2) sig += p[k];
    else noise += p[k];
  });
  return 10 * Math.log10(sig / Math.max(noise, 1e-30));
}

// Everything the page needs from one window of a pulse signal
export function analyse(x) {
  const det = detrended(x);
  const filtered = bandpass(det);
  const bpm = czHr(filtered);
  return {bpm, snrDb: snrDb(det, bpm), filtered};
}

// POS over the window (overlap-add, 1.6 s), from the skin means
export function posSignal(rgb) {
  const [r, g, b] = [0, 1, 2].map(c => rgb.map(v => v[c]));
  return posWindow(r, g, b, FS);
}

// Local maxima of a filtered window at least 0.6 period apart, each timed
// by a parabola through it and its neighbours. t0: time of sample 0 (ms).
// Returns times in ms, oldest first.
export function peaks(filtered, t0, bpm) {
  const minGap = 0.6 * FS * 60 / bpm, out = [];
  let last = -Infinity;
  for (let i = 1; i < filtered.length - 1; i++) {
    const [a, b, c] = [filtered[i - 1], filtered[i], filtered[i + 1]];
    if (!(b > a && b >= c && b > 0)) continue;
    const d = a - 2 * b + c, frac = d ? 0.5 * (a - c) / d : 0;
    const at = i + frac;
    if (at - last < minGap) {
      // Keep the higher of two crests too close together
      if (out.length && b > out.at(-1).height) { out.pop(); } else continue;
    }
    out.push({at, height: b});
    last = at;
  }
  return out.map(p => t0 + p.at * 1000 / FS);
}
