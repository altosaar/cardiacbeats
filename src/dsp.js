// rPPG signal processing: pure functions on typed arrays, deterministic in
// every browser. Smoothness-priors detrending, and POS (Wang et al. 2017)
// over a window and as a streaming sample.
//
// SPDX-License-Identifier: GPL-3.0-only

// POS: s1 = G − B, s2 = G + B − 2R
const PAIR = (R, G, B) => [G - B, G + B - 2 * R];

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

// POS over a window: in windows of l
// samples, normalize each channel by its mean, project to two signals and
// combine them with α = σ(s1)/σ(s2); overlap-add the zero-mean result
export function posWindow(r, g, b, fs) {
  const n = r.length, l = Math.max(2, Math.round(1.6 * fs)), h = new Float64Array(n);
  const s1 = new Float64Array(l), s2 = new Float64Array(l);
  for (let m = 0; m + l <= n; m++) {
    let mr = 0, mg = 0, mb = 0;
    for (let i = m; i < m + l; i++) { mr += r[i]; mg += g[i]; mb += b[i]; }
    mr /= l; mg /= l; mb /= l;
    for (let i = 0; i < l; i++) [s1[i], s2[i]] = PAIR(r[m + i] / mr, g[m + i] / mg, b[m + i] / mb);
    const alpha = sd(s1) / (sd(s2) || 1);
    let mean = 0;
    for (let i = 0; i < l; i++) mean += s1[i] + alpha * s2[i];
    mean /= l;
    for (let i = 0; i < l; i++) h[m + i] += s1[i] + alpha * s2[i] - mean;
  }
  return h;
}

// The newest sample of POS for the streaming beat detector: projected over
// the last 1.6 s (a causal version of the overlap-add)
export function posLatest(rgb, fs) {
  const n = rgb.length;
  const l = Math.min(n, Math.max(2, Math.round(1.6 * fs)));
  const mean = [0, 0, 0];
  for (let i = n - l; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += rgb[i][c] / l;
  const s1 = new Float64Array(l), s2 = new Float64Array(l);
  for (let i = 0; i < l; i++) {
    const v = rgb[n - l + i];
    [s1[i], s2[i]] = PAIR(v[0] / mean[0], v[1] / mean[1], v[2] / mean[2]);
  }
  return s1[l - 1] + sd(s1) / (sd(s2) || 1) * s2[l - 1];
}

function sd(x) {
  let m = 0, v = 0;
  for (const a of x) m += a;
  m /= x.length;
  for (const a of x) v += (a - m) ** 2;
  return Math.sqrt(v / x.length);
}