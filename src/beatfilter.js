// A Kalman filter over beat numbers, for beat times that arrive late and
// out of order (the model's window peaks are 0.5–3 s old, POS's 0.2 s).
//
// State at beat n: its time t, the period T to the next beat and the
// period's change per beat A. From one beat to the next t ← t + T,
// T ← T + A, plus timing jitter (hrvMs), period noise (driftMs) and slope
// noise (slopeMs); A decays by slopeDecay per beat (a damped trend), so a
// long extrapolation stays bounded. With A in the state a steady climb in heart rate is
// followed without lag; without it, the filter's kicks were 26 ms late on
// a noiseless 65→88 BPM ramp.
//
// Each beat time measured, with its own sd, updates the state. Whenever a
// measurement arrives the filter runs again over the last 12 s of
// measurements, in time order, so a late one counts exactly as if it had
// come on time, and a source can replace its past measurements with better
// ones (the model's window re-times every beat in it once a second). The
// previous architecture's beat clock (beatclock.js, commit ceb6271)
// instead updated its current state from a past beat, which over-weights
// the rate when beats are 1 s old: on the simulated heart of test/sim.js
// its kicks were 29 ± 51 ms late from inputs unbiased to 0 ± 24 ms.
//
// Ticks are committed at most lookaheadMs ahead, once each, by a kick clock
// that follows the filter (advance()). Once there is a rate they never stop:
// without measurements the filter coasts and its sd grows, as the main
// page's beat clock does. Pure module; times in ms.
//
// SPDX-License-Identifier: GPL-3.0-only

export const DEFAULTS = Object.freeze({
  hrvMs: 15,              // beat timing jitter not explained by the period
  driftMs: 4,             // period noise, per beat
  slopeMs: 1,             // noise of the period's change, per beat
  slopeSdMs: 5,           // initial sd of the period's change per beat
  slopeDecay: 0.98,       // A ← 0.98 A per beat (0.9 cost 15 ms of lag on the sim's ramp)
  bpmRange: [40, 200],    // the period is kept inside this …
  priorRange: 0.3,        // … and within ±30 % of the spectral rate, once there is one
  maxGapBeats: 30,        // a longer gap starts the filter over at the next beat
  phaseGain: 0.7,         // share of the kick clock's phase error corrected per kick
  historyMs: 12000,       // measurements kept
  mergeFraction: 0.3,     // measurements this close (× period) are one beat
  huberSigma: 2,          // a beat further off than this is down-weighted (Huber)
  lookaheadMs: 400,
  minLeadMs: 20,
});

// 3×3 matrices as row-major arrays of 9
const mul = (a, b) => Array.from({length: 9}, (_, i) =>
  a[3 * (i / 3 | 0)] * b[i % 3] + a[3 * (i / 3 | 0) + 1] * b[3 + i % 3] + a[3 * (i / 3 | 0) + 2] * b[6 + i % 3]);
const transpose = a => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];

export function createBeatFilter(options = {}) {
  const opt = {...DEFAULTS, ...options};
  const Q = [opt.hrvMs ** 2, 0, 0, 0, opt.driftMs ** 2, 0, 0, 0, opt.slopeMs ** 2];
  const F = [1, 1, 0, 0, 1, 1, 0, 0, opt.slopeDecay], FT = transpose(F);
  const [tMin, tMax] = [60000 / opt.bpmRange[1], 60000 / opt.bpmRange[0]];
  const clampT = T => Math.min(tMax, prior ? prior.T * (1 + opt.priorRange) : Infinity,
    Math.max(tMin, prior ? prior.T * (1 - opt.priorRange) : 0, T));
  let meas = [];                     // {t, sd, src}
  let prior = null;                  // period prior from the spectral rate {T, sd}
  let est = null;                    // {x: [t, T, A], P, tMeas} at the latest beat
  let tLastTick = -Infinity, nUsed = 0, nOutliers = 0;

  // One beat ahead: x ← F x, P ← F P Fᵀ + Q
  const step = ([t, T, A], P) => [[t + T, clampT(T + A), opt.slopeDecay * A], mul(mul(F, P), FT).map((v, i) => v + Q[i])];

  function addBeat(t, sd, src) {
    meas.push({t, sd, src});
    solve();
  }

  // All of a source's measurements from `from` on, replaced by `beats` [{t, sd}]
  function replaceBeats(src, from, beats) {
    meas = meas.filter(m => m.src !== src || m.t < from).concat(beats.map(b => ({...b, src})));
    solve();
  }

  function setRate(bpm, sdBpm) {
    const T = 60000 / bpm;
    prior = {T, sd: T * sdBpm / bpm};
    solve();
  }

  // Before any rate: the median interval between measurements (40–200 BPM)
  function medianInterval() {
    const d = meas.slice(1).map((m, i) => m.t - meas[i].t).filter(v => v >= 300 && v <= 1500).sort((a, b) => a - b);
    return d.length >= 2 ? d[d.length >> 1] : null;
  }

  function solve() {
    if (!meas.length) return;
    meas.sort((a, b) => a.t - b.t);
    const newest = meas.at(-1).t;
    meas = meas.filter(m => m.t >= newest - opt.historyMs);
    // Without a spectral rate, the measurements' own median interval comes
    // before the last estimate: when a failed window takes back a source's
    // spurious beats, a period halved by them would otherwise stick (on the
    // simulated heart with weak windows, kicks at twice the heart rate)
    const guess = prior?.T ?? medianInterval() ?? est?.x[1];
    if (!guess) return;

    // Measurements of the same beat, merged by inverse variance
    const beats = [];
    for (const m of meas) {
      const b = beats.at(-1);
      if (b && m.t - b.first < opt.mergeFraction * guess) {
        const w0 = 1 / b.sd ** 2, w1 = 1 / m.sd ** 2;
        b.t = (b.t * w0 + m.t * w1) / (w0 + w1);
        b.sd = Math.sqrt(1 / (w0 + w1));
      } else {
        beats.push({t: m.t, sd: m.sd, first: m.t});
      }
    }

    // Forward from the oldest beat; the period starts at the prior
    // The starting period comes from the oldest beats themselves (median of
    // their first intervals), not the spectral rate, which averages 10 s
    // and lags a changing heart rate; the prior is the fallback
    const iv = beats.slice(1, 7).map((b, i) => b.t - beats[i].t).filter(d => d > 0.6 * guess && d < 1.6 * guess)
      .sort((p, q) => p - q);
    const fromBeats = iv.length >= 2 ? iv[iv.length >> 1] : null;
    const start = (b, T) => [[b.t, clampT(T), 0],
      [b.sd ** 2, 0, 0, 0, (fromBeats ? 0.1 * T : prior?.sd ?? 0.2 * T) ** 2, 0, 0, 0, opt.slopeSdMs ** 2]];
    let [x, P] = start(beats[0], fromBeats ?? guess);
    let used = 1, outliers = 0;
    for (const b of beats.slice(1)) {
      // Predict to the beat nearest the measurement: the current one (a
      // second measurement of it, or a spurious peak), or a later one (a
      // missed beat is skipped)
      let [xp, Pp] = [x, P], k = 0;
      while (b.t - xp[0] > xp[1] / 2 && k++ < opt.maxGapBeats) [xp, Pp] = step(xp, Pp);
      if (k >= opt.maxGapBeats) {
        [x, P] = start(b, x[1]);
        continue;
      }
      const y = b.t - xp[0];
      let S = Pp[0] + b.sd ** 2;
      // Huber: beyond huberSigma, the measurement's variance grows with its
      // innovation, so its pull stays bounded and no beat is all or nothing
      // (a hard gate made reruns flip between hypotheses)
      const z = Math.abs(y) / Math.sqrt(S);
      if (z > opt.huberSigma) {
        S *= z / opt.huberSigma;
        outliers++;
      } else {
        used++;
      }
      // Update with H = [1, 0, 0]: K = P Hᵀ / S, P ← P − K H P
      const K = [Pp[0] / S, Pp[3] / S, Pp[6] / S];
      x = xp.map((v, i) => v + K[i] * y);
      x[1] = clampT(x[1]);
      P = Pp.map((v, i) => v - K[i / 3 | 0] * Pp[i % 3]);
    }
    est = {x, P, tMeas: newest};
    nUsed = used;
    nOutliers = outliers;
  }

  // Beat k periods after the latest one: time and sd
  function predict(k) {
    let [x, P] = [est.x, est.P];
    for (let i = 0; i < k; i++) [x, P] = step(x, P);
    return {t: x[0], sd: Math.sqrt(P[0]), T: x[1]};
  }

  // Once per display frame: the ticks to schedule now. The kicks are a
  // clock of their own, as the old beat clock's: each comes one period after the
  // last, moved phaseGain of the way to the filter's beat nearest it (at
  // most a quarter period), so a jump in the estimate is followed over a
  // few beats and never skips or doubles a kick. While coasting, the
  // estimate is first carried forward to the last beat before now
  function advance(now) {
    if (!est) return [];
    for (let [x, P] = step(est.x, est.P); x[0] <= now; [x, P] = step(x, P)) est = {...est, x, P};
    const T = est.x[1], soonest = now + opt.minLeadMs;
    const beatNear = t => {
      let k = 1, p = predict(1);
      while (p.t < t - p.T / 2) p = predict(++k);
      return p;
    };
    let p, t;
    // One period after the last kick, at the period predicted there
    const free = tLastTick + (tLastTick > est.x[0] ? beatNear(tLastTick).T : T);
    if (free >= soonest) {
      p = beatNear(free);
      const quarter = T / 4, err = Math.max(-quarter, Math.min(quarter, p.t - free));
      t = free + opt.phaseGain * err;
    } else {
      // First kick, or the clock fell behind (a stalled tab): start on the next beat
      p = beatNear(soonest);
      t = p.t;
    }
    if (t - now > opt.lookaheadMs) return [];
    tLastTick = t;
    return [{tTick: t, tPlay: t, sdMs: p.sd, bpm: 60000 / T}];
  }

  function state(now) {
    if (!est) return {haveRate: false};
    const k = Math.max(0, Math.round((now - est.x[0]) / est.x[1]));
    const p = k ? predict(k) : {sd: Math.sqrt(est.P[0]), T: est.x[1]};
    return {
      haveRate: true,
      bpm: 60000 / p.T,
      sigmaBpm: 60000 / p.T ** 2 * Math.sqrt(est.P[4]),
      sigmaPhaseMs: p.sd,
      status: now - est.tMeas > 2 * est.x[1] ? 'coasting' : 'tracking',
      beatsUsed: nUsed,
      beatsOutliers: nOutliers,
    };
  }

  return {addBeat, replaceBeats, setRate, advance, state, options: opt};
}
