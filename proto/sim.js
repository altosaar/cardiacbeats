// sim.js — a stand-in for the cardiacbeats engine: emits `beat` and `bpm`
// events like cardiacbeats.js does, from a simulated heart whose rate drifts,
// with a two-state signal-quality process that flips `reliable` on and off.
// Prototype and test only; not part of the engine. Seeded, no Date.now().

export function createSim(options = {}) {
  const opt = {
    seed: 7,
    fps: 30,
    bpm0: 72,
    driftBpm: 6,          // slow sinusoidal drift ± this
    driftPeriodS: 40,
    rsaBpm: 2.5,          // respiratory sinus arrhythmia ± this at rsaHz
    rsaHz: 0.25,
    detectSdMs: 12,       // peak timing error of the detector
    detectLagMs: 40,      // detection latency before the beat event is emitted
    reliableFrac: 0.6,    // fraction of time the signal is reliable
    meanGoodS: 8,         // mean length of a reliable span
    spectralSdBpm: 0.4,
    snrGoodDb: 8,
    snrBadDb: 1,
    windowS: 6,
    ...options,
  };
  let rng = mulberry32(opt.seed);
  const gauss = () => {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const expo = (mean) => -Math.log(1 - rng()) * mean;

  let t0 = null, tFrame = null;
  let phi = 0.37;
  let stepBpm = 0;
  let good = true, tFlip = Infinity, forcedUntil = -Infinity;
  let lastPeak = null, lastSnr = 0, lastReliable = false;
  const queue = [];
  const hist = [];              // {t, bpm} for the spectral window mean

  const meanBadS = () => {
    const r = Math.min(Math.max(opt.reliableFrac, 0), 1);
    return r >= 0.999 ? 0 : r <= 0.001 ? Infinity : opt.meanGoodS * (1 - r) / r;
  };
  function schedule(t) {
    const bad = meanBadS();
    if (good) tFlip = bad === 0 ? Infinity : t + expo(opt.meanGoodS) * 1000;
    else tFlip = bad === Infinity ? Infinity : t + expo(bad) * 1000;
  }
  function trueBpm(tMs) {
    const s = (tMs - t0) / 1000;
    return opt.bpm0 + stepBpm
      + opt.driftBpm * Math.sin((2 * Math.PI * s) / opt.driftPeriodS)
      + opt.rsaBpm * Math.sin(2 * Math.PI * opt.rsaHz * s);
  }

  // Advance to tNow in camera frames. Returns the engine events that became
  // available and the true beat times (for evaluation only).
  function step(tNow) {
    if (t0 === null) { t0 = tFrame = tNow; schedule(tNow); }
    const events = [], truth = [];
    const dtMs = 1000 / opt.fps;
    while (tFrame + dtMs <= tNow) {
      const tA = tFrame, tB = tFrame + dtMs;
      const f = trueBpm(tB) / 60;
      const phiB = phi + (f * dtMs) / 1000;
      if (Math.floor(phiB) > Math.floor(phi)) {
        const frac = (Math.ceil(phi) - phi) / (phiB - phi);
        const tBeat = tA + frac * dtMs;
        truth.push(tBeat);
        const tPeak = tBeat + gauss() * opt.detectSdMs;
        queue.push({ type: 'beat', tPeak, tEmit: tPeak + opt.detectLagMs + rng() * dtMs,
          ibiMs: lastPeak === null ? NaN : tPeak - lastPeak });
        lastPeak = tPeak;
      }
      phi = phiB;
      tFrame = tB;

      // Signal quality: forced dropout, else two-state Markov.
      if (forcedUntil > -Infinity) {
        if (tB >= forcedUntil) { forcedUntil = -Infinity; good = true; schedule(tB); }
      } else if (tB >= tFlip) { good = !good; schedule(tB); }
      const isGood = good && forcedUntil === -Infinity;

      // Spectral estimate: the mean rate over the last window, lagged by construction.
      hist.push({ t: tB, bpm: trueBpm(tB) });
      while (hist.length && hist[0].t < tB - opt.windowS * 1000) hist.shift();
      if (tB - t0 >= opt.windowS * 1000) {
        let m = 0;
        for (const h of hist) m += h.bpm;
        m /= hist.length;
        lastSnr = (isGood ? opt.snrGoodDb : opt.snrBadDb) + gauss();
        lastReliable = lastSnr >= 3;
        events.push({ type: 'bpm', tCapture: tB, bpm: m + gauss() * opt.spectralSdBpm,
          snrDb: lastSnr, reliable: lastReliable });
      }

      // Release detections whose emit time has come. A beat is reliable when
      // there is a reliable spectral rate, as in the engine.
      for (let i = 0; i < queue.length;) {
        if (queue[i].tEmit <= tB) {
          const b = queue.splice(i, 1)[0];
          b.reliable = lastReliable;
          b.confidence = lastReliable ? 0.7 + 0.25 * rng() : 0.3;
          events.push(b);
        } else i++;
      }
    }
    return { events, truth, good: good && forcedUntil === -Infinity };
  }

  return {
    step, trueBpm,
    // Time of the next true beat at the current rate (for scheduling a reference click).
    nextTrueBeat() {
      if (tFrame === null) return NaN;
      const f = trueBpm(tFrame) / 60;
      return tFrame + ((Math.ceil(phi) - phi) / f) * 1000;
    },
    get beatIndex() { return Math.ceil(phi); },
    forceDropout(ms) { if (tFrame !== null) { forcedUntil = tFrame + ms; } },
    stepRate(deltaBpm) { stepBpm += deltaBpm; },
    setReliableFrac(r) { opt.reliableFrac = r; if (tFrame !== null) schedule(tFrame); },
    get good() { return good && forcedUntil === -Infinity; },
    get options() { return opt; },
  };
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
