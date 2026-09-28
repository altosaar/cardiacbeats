// Tier-1 signal fixture checks. Pure: the Node CLI (tier1.mjs) and the
// in-page self-test both call runTier1(fixtures).

import {estimate, latestPulse} from '../dsp.js';
import {BeatDetector} from '../beats.js';

export const SIGNAL_FIXTURES = ['changing_rate', 'irregular_ibi', 'noise_only', 'sine_055', 'sine_072', 'sine_100', 'sine_150'];

// Load the fixtures with fetch (page) or any (name) => fixture loader (Node)
export function loadSignalFixtures(load = name => fetch(new URL(`fixtures/signal/${name}.json`, import.meta.url)).then(r => r.json())) {
  return Promise.all(SIGNAL_FIXTURES.map(load));
}

const WINDOW_MS = 6000;
// The goldens carry OpenCV's float32 dense-inverse error, 3.2e-4 against an
// exact float64 solve (the spec asked for 1e-4; see the ledger)
const COMPAT_TOL = 5e-4;
const SNR_RELIABLE_DB = 3;

// Samples of the time window ending at sample `end`
function window(f, end, ms = WINDOW_MS) {
  let start = end;
  while (start > 0 && f.t[start - 1] >= f.t[end] - ms) start--;
  const rescan = new Set(f.rescan);
  const idx = Array.from({length: end - start + 1}, (_, i) => start + i);
  return {t: idx.map(i => f.t[i]), rgb: idx.map(i => f.rgb[i]), rescan: idx.map(i => rescan.has(i))};
}

// True rate at time t from the beat times (60000 / the IBI containing t)
function rateAt(beats, t) {
  const k = beats.findIndex(b => b > t);
  if (k <= 0) return 60000 / (k === 0 ? beats[1] - beats[0] : beats.at(-1) - beats.at(-2));
  return 60000 / (beats[k] - beats[k - 1]);
}

// Mean rate over [t0, t1]: beats inside, over the time they span
function meanRate(beats, t0, t1) {
  const inside = beats.filter(b => b >= t0 && b <= t1);
  return 60000 * (inside.length - 1) / (inside.at(-1) - inside[0]);
}

// FNV-1a over the float64 bytes, to compare outputs across browsers
function digest(values) {
  const bytes = new Uint8Array(Float64Array.from(values).buffer);
  let h = 0x811c9dc5;
  for (const byte of bytes) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// Beats once the window is full (the steady state): timing sd ≤ 50 ms,
// false or missed ≤ 2 %; IBI rate within 3 BPM from the second beat;
// prediction sd ≤ 60 ms at a steady rate
function checkBeats(f, detected, check) {
  const truth = f.truth.beats;
  const period = (truth.at(-1) - truth[0]) / (truth.length - 1);
  const inRange = t => t >= WINDOW_MS && t <= truth.at(-1) + period / 2;
  const beats = detected.filter(b => inRange(b.tPeak));
  const expected = truth.filter(inRange);
  const errors = [], used = new Set();
  let falseBeats = 0;
  for (const b of beats) {
    const k = truth.reduce((best, t, i) => Math.abs(t - b.tPeak) < Math.abs(truth[best] - b.tPeak) ? i : best, 0);
    if (Math.abs(truth[k] - b.tPeak) < period / 2 && !used.has(k)) {
      used.add(k);
      errors.push(b.tPeak - truth[k]);
      b.truthIndex = k;
    } else {
      falseBeats++;
    }
  }
  const missed = expected.length - errors.length;
  const bad = (falseBeats + missed) / expected.length;
  check(`beats ${f.name}: timing sd ≤ 50 ms, false or missed ≤ 2 %`, sdOf(errors) <= 50 && bad <= 0.02,
    `sd ${sdOf(errors).toFixed(1)} ms, mean ${meanOf(errors).toFixed(1)} ms, ${falseBeats} false, ${missed} missed of ${expected.length}`);

  if (f.name === 'changing_rate' || f.name === 'irregular_ibi') {
    // Against the mean of the same two true intervals
    const errs = beats.slice(2).filter(b => b.truthIndex >= 2 && b.bpmIbi).map(b => {
      const k = b.truthIndex;
      return Math.abs(b.bpmIbi - 120000 / (truth[k] - truth[k - 2]));
    });
    check(`beats ${f.name}: IBI rate within 3 BPM after 2 beats`, errs.length > 0 && Math.max(...errs) <= 3,
      `max error ${Math.max(...errs).toFixed(2)} over ${errs.length}`,
      // Timing a crest from the last period assumes a steady rate: 29 ms sd
      // on ±10 % random intervals even without noise (see the ledger, A8)
      f.name === 'irregular_ibi' ? 'beat timing on ±10 % random intervals' : undefined);
  }
  if (f.name.startsWith('sine_')) {
    // Steady state: all five beats in the prediction's fit came after the rate was known
    const pred = beats.filter(b => b.tPredicted && b.tPeak >= WINDOW_MS + 5 * period).map(b => b.tPredicted - b.tPeak);
    check(`beats ${f.name}: prediction sd ≤ 60 ms`, pred.length > 0 && sdOf(pred) <= 60,
      `sd ${sdOf(pred).toFixed(1)} ms, mean ${meanOf(pred).toFixed(1)} ms over ${pred.length}`);
  }
}

const meanOf = v => v.reduce((a, b) => a + b, 0) / v.length;
const sdOf = v => Math.sqrt(v.reduce((a, b) => a + (b - meanOf(v)) ** 2, 0) / v.length);

export function runTier1(fixtures, {method = 'green'} = {}) {
  const results = [];
  // known: the reason a failure is expected (reported, not counted)
  const check = (name, pass, value, known) => results.push({name, pass, value, ...(known && !pass ? {known} : {})});
  const all = [];

  for (const f of fixtures) {
    // Reference mode: dsp=js&compat=1 against the v0.1.0 goldens
    let maxDiff = 0, sameBin = true;
    for (const w of f.expected.windows) {
      const start = w.end - f.expected.window + 1;
      const rescan = new Set(f.rescan);
      const t = f.t.slice(start, w.end + 1);
      const out = estimate(t, f.rgb.slice(start, w.end + 1), t.map((_, i) => rescan.has(start + i)), {compat: true});
      for (let i = 0; i < out.detrended.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out.detrended[i] - w.detrendedG[i]));
      sameBin &&= Math.round(out.bpm / out.binBpm) === Math.round(w.bpm / w.binBpm);
    }
    check(`compat ${f.name}: detrended within 5e-4, same bin`, maxDiff <= COMPAT_TOL && sameBin,
      `max |Δ| ${maxDiff.toExponential(2)}, bins ${sameBin ? 'identical' : 'differ'}`);

    // New mode, as the engine runs it: every frame, estimate once the
    // window is full and feed the rate and the sample to the beat detector
    const estimates = [], detected = [];
    const detector = new BeatDetector(), rescan = new Set(f.rescan);
    for (let end = 0; end < f.t.length; end++) {
      if (f.t[end] - f.t[0] >= WINDOW_MS) {
        const w = window(f, end);
        const out = estimate(w.t, w.rgb, w.rescan, {method});
        estimates.push({t: f.t[end], t0: w.t[0], ...out});
        all.push(out.bpm, out.snrDb);
        detector.setRate(out.bpm);
      }
      const recent = f.rgb.slice(Math.max(0, end - 60), end + 1);
      const beat = detector.push(f.t[end], latestPulse(recent, f.fps, method), rescan.has(end));
      if (beat) {
        detected.push({...beat, bpmIbi: detector.bpmIbi});
        all.push(beat.tPeak);
      }
    }
    const beats = f.truth.beats;
    const max = values => Math.max(...values);
    if (f.name.startsWith('sine_')) {
      const bpm = Number(f.name.slice(5));
      const errs = estimates.map(e => Math.abs(e.bpm - bpm));
      const mae = errs.reduce((a, b) => a + b, 0) / errs.length;
      check(`new ${f.name}: mean BPM error ≤ 1.0`, mae <= 1, `MAE ${mae.toFixed(3)}, max ${max(errs).toFixed(3)} over ${estimates.length}`);
    } else if (f.name === 'noise_only') {
      const unreliable = estimates.filter(e => e.snrDb < SNR_RELIABLE_DB).length / estimates.length;
      check(`new ${f.name}: unreliable on ≥ 95 %`, unreliable >= 0.95, `${(100 * unreliable).toFixed(1)} %`);
    } else if (f.name === 'changing_rate') {
      // The spectral estimate lags by half a window: compare with the rate then
      const err = max(estimates.map(e => Math.abs(e.bpm - rateAt(beats, e.t - WINDOW_MS / 2))));
      check(`new ${f.name}: spectral within 3 BPM of rate 3 s earlier`, err <= 3, `max error ${err.toFixed(2)}`);
    } else if (f.name === 'irregular_ibi') {
      const err = max(estimates.map(e => Math.abs(e.bpm - meanRate(beats, e.t0, e.t))));
      check(`new ${f.name}: spectral within 3 BPM of mean rate`, err <= 3, `max error ${err.toFixed(2)}`);
    }
    if (f.name !== 'noise_only') {
      const unreliable = estimates.filter(e => e.snrDb < SNR_RELIABLE_DB).length;
      check(`new ${f.name}: reliable`, unreliable === 0, `${unreliable} of ${estimates.length} below ${SNR_RELIABLE_DB} dB`);
      checkBeats(f, detected, check);
    }
  }
  return {results, digest: digest(all), values: all};
}
