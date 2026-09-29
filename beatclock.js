// beatclock.js — cardiacbeats v2.1: a continuous beat clock.
//
// Turns the engine's intermittent, reliability-gated `beat` and `bpm` events
// into a `tick` stream that never stops once a rate is known. Pure module:
// no DOM, no timers, no Date.now(). Every time is performance.now() ms.
//
// Four modes share one state (phase φ in beats, rate f in Hz), so switching
// mode keeps the beat going:
//   raw    – pass reliable beats through unchanged (v2 behaviour, for A/B)
//   hold   – last reliable IBI sets the rate; each reliable beat snaps the phase
//   ema    – fixed-gain smoothing of rate and phase (a Kalman filter with
//            its gains frozen)
//   kalman – 2-state Kalman filter on (φ, f); the gains follow the covariance,
//            so a long dropout makes the next reliable beat count for more
//
// SPDX-License-Identifier: GPL-3.0-only

export const DEFAULTS = Object.freeze({
  mode: 'kalman',
  lookaheadMs: 400,         // ticks are committed this far ahead of their time
  minLeadMs: 20,            // … and never with tPlay closer than this to now
  trackDelayMs: 0,          // added to tTick to give tPlay (Ableton: Track Delay)
  minIbiMs: 250,            // never two ticks closer than this (240 BPM)
  bpmMin: 42,
  bpmMax: 240,
  // Kalman process noise
  driftBpmPerSqrtS: 2,      // rate random walk: sd after T s of silence = 2·√T BPM
  hrvMs: 30,                // beat-to-beat timing jitter not explained by rate
  // Measurement noise
  beatSdMs: [10, 60],       // beat timing sd at confidence 1 … 0
  unreliableSdMs: 0,        // > 0: also fuse unreliable beats with this sd
  rateSdBpmFloor: 1.5,      // spectral bpm sd floor; grows as SNR falls to 3 dB
  rateEveryMs: 1000,        // fuse the spectral rate at most this often …
  rateHoldoffMs: 2000,      // … and only when no beat was accepted this recently
                            //     (the spectral rate lags half a window, ~3 s)
  // Fixed gains for ema (hold uses 1, 1 and spectral only when no beats)
  emaRate: 0.3,
  emaPhase: 0.5,
  emaSpectral: 0.15,
  // Gating
  gateSigma: 3,             // reject a measurement beyond this many σ …
  gateRatio: 0.25,          // … (ema/hold: beyond this fraction of the rate)
  maxRejects: 3,            // … unless this many were rejected in a row
  initBpmSd: 5,
  lockPhaseMs: 100,         // LOCKED when σφ ≤ this and a measurement is recent
  lockAgeMs: 3000,
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const TWO = 2;

function sd(arr) {
  const n = arr.length;
  if (n < TWO) return NaN;
  let m = 0;
  for (const v of arr) m += v;
  m /= n;
  let s = 0;
  for (const v of arr) s += (v - m) * (v - m);
  return Math.sqrt(s / (n - 1));
}

export function createBeatClock(options = {}) {
  const opt = { ...DEFAULTS, ...options };
  let mode = opt.mode;

  // State
  let phi = 0;                   // beats (unbounded, increasing)
  let f = 0;                     // Hz
  let P = [1, 0, 0, 1];          // row-major 2x2 covariance [φφ, φf, fφ, ff]
  let haveRate = false;
  let tState = null;             // ms; the time the state refers to
  let tLastMeas = -Infinity;     // ms; last accepted measurement (any kind)
  let tLastBeat = -Infinity;     // ms; last accepted beat
  let lastPeak = null;           // ms; tPeak of the last accepted beat …
  let lastPeakSd = null;         // … and its timing sd
  let tLastRate = -Infinity;     // ms; last fused spectral rate
  let rejBeat = 0, rejRate = 0;  // consecutive gated-out measurements, per kind
  let lastN = -Infinity;         // beat index of the last committed tick
  let tLastTick = -Infinity;
  let rawN = 0;
  let rawRate = null;            // last reliable spectral rate, shown in raw mode
  const pending = [];            // raw-mode ticks waiting for advance()
  const updates = [];            // accepted measurements since last advance()
  const recentRates = [];        // Hz, last 8 accepted rate measurements (ema/hold σ)
  const recentPhaseErr = [];     // ms, last 8 phase innovations (ema/hold σ)

  const beatSd = (c) => {
    const [lo, hi] = opt.beatSdMs;
    const conf = typeof c === 'number' && c >= 0 && c <= 1 ? c : 0.5;
    return lo + (1 - conf) * (hi - lo);
  };
  const rateSd = (snrDb) => {
    const s = typeof snrDb === 'number' ? snrDb : 3;
    return Math.max(opt.rateSdBpmFloor, 3 * 10 ** (-(s - 3) / 20));
  };
  const push8 = (arr, v) => { arr.push(v); if (arr.length > 8) arr.shift(); };
  // The rate belief before and after a measurement, for drawing (null: none yet)
  const belief0 = () => (haveRate ? { bpm: 60 * f, sigmaBpm: sigmaBpm() } : null);

  function init(fHz, fSdHz) {
    f = clamp(fHz, opt.bpmMin / 60, opt.bpmMax / 60);
    haveRate = true;
    // Phase unknown (σ = 1 beat), rate as measured.
    P = [1, 0, 0, Math.max(fSdHz, opt.rateSdBpmFloor / 60) ** 2];
    recentRates.length = 0;
    recentPhaseErr.length = 0;
    push8(recentRates, f);
  }

  function predict(dt) {           // dt in seconds
    if (!haveRate || dt <= 0) return;
    phi += f * dt;
    if (mode !== 'kalman') return;
    const [a, b, c, d] = P;
    const q = (opt.driftBpmPerSqrtS / 60) ** 2;            // Hz²/s
    const qphi = ((opt.hrvMs / 1000) * f) ** 2 * f;        // beats²/s
    P = [
      a + dt * (b + c) + dt * dt * d + q * dt * dt * dt / 3 + qphi * dt,
      b + dt * d + q * dt * dt / 2,
      c + dt * d + q * dt * dt / 2,
      d + q * dt,
    ];
  }

  // One Kalman update with H = [h0, h1], innovation y and noise R. Returns
  // false when the measurement is gated out; kind 'force' (beats, gated by
  // the caller) skips the gate.
  function kalmanUpdate(h0, h1, y, R, kind) {
    const [a, b, c, d] = P;
    const ph0 = a * h0 + b * h1;
    const ph1 = c * h0 + d * h1;
    const S = h0 * ph0 + h1 * ph1 + R;
    if (kind !== 'force') {
      if (y * y / S > opt.gateSigma * opt.gateSigma && ++rejRate <= opt.maxRejects) return false;
      rejRate = 0;
    }
    const k0 = ph0 / S;
    const k1 = ph1 / S;
    phi += k0 * y;
    f += k1 * y;
    // Joseph form: P = (I−KH) P (I−KH)ᵀ + K R Kᵀ
    const i00 = 1 - k0 * h0, i01 = -k0 * h1, i10 = -k1 * h0, i11 = 1 - k1 * h1;
    const m00 = i00 * a + i01 * c, m01 = i00 * b + i01 * d;
    const m10 = i10 * a + i11 * c, m11 = i10 * b + i11 * d;
    P = [
      m00 * i00 + m01 * i01 + k0 * k0 * R, m00 * i10 + m01 * i11 + k0 * k1 * R,
      m10 * i00 + m11 * i01 + k1 * k0 * R, m10 * i10 + m11 * i11 + k1 * k1 * R,
    ];
    return true;
  }

  // ---- inputs -------------------------------------------------------------

  // From the engine's `beat` event: { tPeak, ibiMs, confidence, reliable }.
  function onBeat(b) {
    if (!b || typeof b.tPeak !== 'number') return;
    if (tState === null) tState = b.tPeak;
    const ibiOk = b.ibiMs >= opt.minIbiMs && b.ibiMs <= 60000 / opt.bpmMin;
    if (mode === 'raw') {
      if (b.reliable) {
        tLastMeas = tState;
        pending.push({ n: ++rawN, tTick: b.tPeak, tPlay: b.tPeak + opt.trackDelayMs,
          bpm: ibiOk ? 60000 / b.ibiMs : NaN, sigmaBpm: NaN, sigmaPhaseMs: NaN,
          locked: false, source: 'measured' });
        updates.push({ kind: 'beat', t: b.tPeak, errMs: 0, sdMs: beatSd(b.confidence), bpm: ibiOk ? 60000 / b.ibiMs : NaN });
      }
      return;
    }
    const prior = belief0();
    let sdMs;
    if (b.reliable) sdMs = beatSd(b.confidence);
    else if (opt.unreliableSdMs > 0) sdMs = opt.unreliableSdMs;
    else return;

    if (!haveRate) {
      if (!ibiOk) return;
      init(1000 / b.ibiMs, (1000 / b.ibiMs) ** 2 * (sdMs / 1000) * Math.SQRT2);
    }
    const dt = (tState - b.tPeak) / 1000;       // usually ≥ 0 (peak is in the past)
    const phiAt = phi - f * dt;                  // predicted phase at the peak
    const y = Math.round(phiAt) - phiAt;         // innovation in beats, [−0.5, 0.5]
    let ok;
    if (mode === 'kalman') {
      // The IBI measures the rate directly (sd of its two ends / IBI²); without it a
      // rate step aliases the phase innovation and the rate walks off. Rate
      // first, so the phase innovation is taken at the corrected rate. Only
      // an IBI from the last accepted beat counts: one that spans a false
      // or missed peak says nothing about the rate.
      const fm = 1000 / b.ibiMs;
      const Rf = fm ** 4 * (sdMs ** 2 + (lastPeakSd ?? sdMs) ** 2) / 1e6;
      const Sf = P[3] + Rf;
      const paired = ibiOk && lastPeak !== null && Math.abs(b.tPeak - b.ibiMs - lastPeak) < 1;
      const rateOut = ibiOk && (Math.abs(fm - f) > opt.gateRatio * f || (paired && (fm - f) ** 2 / Sf > opt.gateSigma ** 2));
      const phaseOut = y * y / (P[0] + ((sdMs / 1000) * f) ** 2) > opt.gateSigma ** 2;
      if ((rateOut || phaseOut) && ++rejBeat <= opt.maxRejects) ok = false;
      else {
        // Three rejections in a row: the model is wrong, so restart it
        // from this beat rather than fold in an aliased innovation
        if (rejBeat > opt.maxRejects) init(ibiOk ? fm : f, ibiOk ? Math.sqrt(Rf) : opt.initBpmSd / 60);
        else if (paired) kalmanUpdate(0, 1, fm - f, Rf, 'force');
        rejBeat = 0;
        const phiAt2 = phi - f * dt;
        ok = kalmanUpdate(1, -dt, Math.round(phiAt2) - phiAt2, ((sdMs / 1000) * f) ** 2, 'force');
      }
    } else {
      // Fixed gains. The rate comes from the IBI, the phase from the peak time.
      // The phase is only gated while it is fresh; a stale or unknown phase snaps.
      const beta = mode === 'hold' ? 1 : opt.emaPhase;
      const alpha = mode === 'hold' ? 1 : opt.emaRate;
      const fm = ibiOk ? 1000 / b.ibiMs : f;
      const phaseFresh = tState - tLastBeat <= opt.lockAgeMs;
      const outlier = Math.abs(fm - f) > opt.gateRatio * f || (phaseFresh && Math.abs(y) > 0.35);
      if (outlier && ++rejBeat <= opt.maxRejects) ok = false;
      else {
        rejBeat = 0;
        phi += beta * y;
        if (ibiOk) f += alpha * (fm - f);
        ok = true;
      }
    }
    if (ok) {
      f = clamp(f, opt.bpmMin / 60, opt.bpmMax / 60);
      tLastMeas = tLastBeat = tState;
      lastPeak = b.tPeak;
      lastPeakSd = sdMs;
      const errMs = (-y / f) * 1000;             // where the peak fell relative to the clock
      push8(recentPhaseErr, errMs);
      if (ibiOk) push8(recentRates, 1000 / b.ibiMs);
      updates.push({ kind: 'beat', t: b.tPeak, errMs, sdMs, bpm: ibiOk ? 60000 / b.ibiMs : NaN, prior, post: belief0() });
    }
  }

  // From the engine's `bpm` event: { bpm, snrDb, reliable, tCapture }.
  function onRate(r) {
    if (!r || !r.reliable || typeof r.bpm !== 'number') return;
    if (tState === null) tState = typeof r.tCapture === 'number' ? r.tCapture : 0;
    const z = r.bpm / 60;
    const sdBpm = rateSd(r.snrDb);
    // raw: nothing is filtered; remember the engine's own rate for display.
    rawRate = { bpm: r.bpm, sdBpm, t: tState };
    if (mode === 'raw') { tLastMeas = tState; return; }
    if (!haveRate) {
      const prior = belief0();
      init(z, sdBpm / 60);
      tLastMeas = tLastRate = tState;
      updates.push({ kind: 'rate', t: tState, bpm: r.bpm, sdBpm, prior, post: belief0() });
      return;
    }
    if (tState - tLastRate < opt.rateEveryMs) return;
    // While beats are flowing they own the rate: the spectral estimate averages
    // a whole window, so under a drifting rate it lags by half a window.
    if (tState - tLastBeat < opt.rateHoldoffMs) return;
    tLastRate = tState;
    const prior = belief0();
    let ok;
    if (mode === 'kalman') {
      ok = kalmanUpdate(0, 1, z - f, (sdBpm / 60) ** 2, 'rate');
    } else {
      const outlier = Math.abs(z - f) > opt.gateRatio * f;
      if (outlier && ++rejRate <= opt.maxRejects) ok = false;
      else {
        rejRate = 0;
        f += (mode === 'hold' ? 1 : opt.emaSpectral) * (z - f);
        ok = true;
      }
    }
    if (ok) {
      f = clamp(f, opt.bpmMin / 60, opt.bpmMax / 60);
      tLastMeas = tState;
      push8(recentRates, z);
      updates.push({ kind: 'rate', t: tState, bpm: r.bpm, sdBpm, prior, post: belief0() });
    }
  }

  // ---- output -------------------------------------------------------------

  // In raw mode nothing is filtered: the display shows the engine's spectral rate.
  const showBpm = () => (mode === 'raw' ? (rawRate ? rawRate.bpm : NaN) : haveRate ? 60 * f : NaN);
  function sigmaBpm() {
    if (mode === 'raw') return rawRate ? rawRate.sdBpm : NaN;
    if (!haveRate) return NaN;
    if (mode === 'kalman') return 60 * Math.sqrt(Math.max(P[3], 0));
    const s = sd(recentRates);
    return Number.isNaN(s) ? opt.initBpmSd : Math.max(60 * s, 0.5);
  }
  function sigmaPhaseMs() {
    if (mode === 'raw' || !haveRate) return NaN;
    const period = 1000 / f;
    if (mode === 'kalman') return Math.min(period, (Math.sqrt(Math.max(P[0], 0)) / f) * 1000);
    const s = sd(recentPhaseErr);
    return Number.isNaN(s) ? period / 4 : Math.max(s, 5);
  }
  function status(tNow) {
    if (mode === 'raw') return !rawRate ? 'free' : tNow - tLastMeas <= opt.lockAgeMs ? 'measured' : 'silent';
    if (!haveRate) return 'free';
    return tNow - tLastMeas <= opt.lockAgeMs && sigmaPhaseMs() <= opt.lockPhaseMs ? 'locked' : 'coasting';
  }

  // Call once per frame after feeding that frame's events. Returns the ticks
  // to schedule (each at most lookaheadMs ahead) and the accepted measurements
  // ({kind: 'beat' | 'rate', t, bpm, …, prior, post}: the belief around each).
  function advance(tNow) {
    if (tState === null) tState = tNow;
    const dt = (tNow - tState) / 1000;
    if (dt > 0) predict(dt);
    tState = Math.max(tState, tNow);
    const ticks = pending.splice(0);
    if (mode !== 'raw' && haveRate) {
      let n = Math.floor(phi) + 1;
      if (n <= lastN) n = lastN + 1;
      let tN = tNow + ((n - phi) / f) * 1000;
      // Never a tick already due to play: after a correction that brings
      // the next beat closer than the Track Delay allows, skip to the next
      while (tN < tLastTick + opt.minIbiMs || tN + opt.trackDelayMs < tNow + opt.minLeadMs) { n++; tN += 1000 / f; }
      if (tN - tNow <= opt.lookaheadMs) {
        lastN = n;
        tLastTick = tN;
        ticks.push({ n, tTick: tN, tPlay: tN + opt.trackDelayMs, bpm: 60 * f,
          sigmaBpm: sigmaBpm(), sigmaPhaseMs: sigmaPhaseMs(),
          locked: status(tNow) === 'locked', source: 'predicted' });
      }
    }
    return { ticks, updates: updates.splice(0) };
  }

  function state() {
    const t = tState ?? 0;
    const bpm = showBpm();
    return {
      mode, haveRate: Number.isFinite(bpm), bpm, sigmaBpm: sigmaBpm(),
      phase: haveRate ? phi - Math.floor(phi) : NaN, sigmaPhaseMs: sigmaPhaseMs(),
      status: status(t), measAgeMs: t - tLastMeas, tState: t,
      nextTickMs: haveRate && mode !== 'raw' ? ((Math.floor(phi) + 1 - phi) / f) * 1000 : NaN,
      trackDelayMs: opt.trackDelayMs,
    };
  }

  // Gaussian belief over a BPM grid, normalised to a peak of 1 (for drawing).
  function belief(gridBpm) {
    const out = new Float64Array(gridBpm.length);
    const mu = showBpm(), s = sigmaBpm();
    if (!Number.isFinite(mu) || !(s > 0)) return out;
    for (let i = 0; i < gridBpm.length; i++) {
      const z = (gridBpm[i] - mu) / s;
      out[i] = Math.exp(-0.5 * z * z);
    }
    return out;
  }

  function setMode(m) {
    if (m === mode) return;
    if (!['raw', 'hold', 'ema', 'kalman'].includes(m)) throw new Error(`unknown clock mode ${m}`);
    if (m === 'kalman' && haveRate && mode !== 'raw') {
      // Seed the covariance from the empirical scatter so the switch is seamless.
      const sPhi = (sigmaPhaseMs() / 1000) * f;
      const sF = sigmaBpm() / 60;
      P = [sPhi * sPhi, 0, 0, sF * sF];
    }
    mode = m;
    // Leaving raw with no filter state yet: start from the engine's own rate.
    if (m !== 'raw' && !haveRate && rawRate) init(rawRate.bpm / 60, rawRate.sdBpm / 60);
    rejBeat = rejRate = 0;
    pending.length = 0;
  }
  function setTrackDelay(ms) { opt.trackDelayMs = clamp(ms, -opt.lookaheadMs + 50, 2000); }
  function reset() {
    phi = 0; f = 0; P = [1, 0, 0, 1]; haveRate = false; tState = null;
    tLastMeas = tLastBeat = tLastRate = -Infinity; lastPeak = lastPeakSd = null; rejBeat = rejRate = 0;
    lastN = -Infinity; tLastTick = -Infinity; rawN = 0; rawRate = null;
    pending.length = 0; updates.length = 0; recentRates.length = 0; recentPhaseErr.length = 0;
  }

  return { onBeat, onRate, advance, state, belief, setMode, setTrackDelay, reset,
    get mode() { return mode; }, get options() { return opt; } };
}
