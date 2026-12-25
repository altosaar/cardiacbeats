// A simulated heart for the window-beats test (pipeline.test.mjs)

import {createBeatFilter} from '../src/beatfilter.js';
import {createBeats} from '../src/beats.js';
import {FS} from '../src/signal.js';
import {LENGTH} from '../src/window.js';

// Seeded normal deviates
export function rng(seed) {
  let s = seed >>> 0;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

// A heart from 65 to 88 BPM over 60 s (from 15 s to 55 s), with 15 ms of
// beat-to-beat jitter; the windows every second carry each beat ± 8 ms
// in the interior, ± 25 ms in the last 3 s. windowSnrDb: the windows' SNR
// (below the gate, 1 dB, they count less). Returns the
// error of the kicks against the nearest true beat: overall (20–69 s),
// on the ramp and once steady again.
export function simulate(seed, {filter: filterOpts = {}, jitterMs = 15, edgeSdMs = 25, windowSnrDb = 5} = {}) {
  const randn = rng(seed);
  const beatsTrue = [];
  for (let t = 0, i = 0; t < 70000; i++) {
    beatsTrue.push(t);
    const bpm = 65 + 23 * Math.min(1, Math.max(0, (t - 15000) / 40000));
    t += 60000 / bpm + jitterMs * randn();
  }
  const filter = createBeatFilter(filterOpts);
  const beats = createBeats(filter);
  const events = [];
  for (let tEnd = 10000; tEnd < 70000; tEnd += 1000) {
    const t0 = tEnd - (LENGTH - 1) * 1000 / FS;
    const inWin = beatsTrue.filter(t => t >= t0 - 500 && t <= tEnd + 500);
    const jit = inWin.map(t => (tEnd - t < 3000 ? edgeSdMs : 8) * randn());
    const filtered = Float64Array.from({length: LENGTH}, (_, i) => {
      const t = t0 + i * 1000 / FS;
      return inWin.reduce((s, b, k) => s + Math.exp(-0.5 * ((t - b - jit[k]) / 120) ** 2), 0) - 0.4;
    });
    const span = inWin.filter(t => t >= t0);
    const bpm = 60000 * (span.length - 1) / (span.at(-1) - span[0]);
    events.push({at: tEnd + 150, kind: 'window', w: {t0, tEnd, model: {bpm, snrDb: windowSnrDb, filtered}}});
  }
  events.sort((a, b) => a.at - b.at);
  const ticks = [];
  let e = 0;
  for (let now = 0; now < 70000; now += 1000 / 60) {
    while (e < events.length && events[e].at <= now) {
      beats.onWindow(events[e++].w);
    }
    for (const tick of filter.advance(now)) ticks.push(tick.tPlay);
  }
  const error = (from, to) => {
    const err = ticks.filter(t => t > from && t < to)
      .map(t => t - beatsTrue.reduce((b, u) => Math.abs(u - t) < Math.abs(b - t) ? u : b));
    const mean = err.reduce((a, b) => a + b, 0) / err.length;
    return {mean, sd: Math.sqrt(err.reduce((a, b) => a + (b - mean) ** 2, 0) / err.length), n: err.length};
  };
  // Beats in 20–69 s with no kick within 150 ms
  const inRange = beatsTrue.filter(t => t > 20000 && t < 69000);
  const missed = inRange.filter(b => !ticks.some(k => Math.abs(k - b) < 150)).length / inRange.length;
  return {...error(20000, 69000), ramp: error(20000, 55000), steady: error(57000, 69000), missed, stats: beats.stats()};
}
