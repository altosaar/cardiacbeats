// Smoothness-priors detrending, a pure function on typed arrays,
// deterministic in every browser.
//
// SPDX-License-Identifier: GPL-3.0-only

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
