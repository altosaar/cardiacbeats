// Beat timing from ME-rPPG alone, two ways: feeds the beat filter
// (beatfilter.js), each beat with its own timing sd.
//
//   Window, once a second on the last 10 s of output: its HR (a prior on
//     the period) and the peaks of its band-passed window. Each window
//     replaces all of its earlier beat times with its own, so every beat
//     is timed by the latest window that saw it; the newest and oldest
//     half second are left out (the window's edges, where the zero-phase
//     band-pass is least sure).
//   Stream, every frame: beats from the streaming detector (beats.js) on
//     the same output, about 0.2 s after the pulse; noisier (a causal
//     filter, timed from 1.5 periods), but the freshest.
//
// The window defines the phase: stream beats are shifted by their median
// offset from the window's interior peaks, learned online. The sds are
// learned from the data:
//   window, last 3 s: a peak there against the same beat re-timed deep
//     inside a later window (4–9 s old), i.e. the error the window's edge
//     adds; deeper in the window a fixed 10 ms;
//   stream: its scatter about the window's interior peaks, after the offset.
// Reliability sets the weights: while the last window failed the gate
// (spec §4.8: SNR ≥ 1 dB), or none has passed yet, every beat's sd is 3×
// larger, so the filter keeps the beat going on what there is (the stream
// alone in the first 10 s) and the next good window pulls it back. Only
// good windows set the rate prior and teach the offset and sds.
// The stream also has to keep matching the window: of its last 30 beats
// that a good window's interior covers, at least 80 % must be within
// 150 ms of a window peak after the offset, or it is left out until it does again (on the
// simulated heart, 40 % spurious stream peaks under a good window left
// 11–23 % of beats without a kick; the window alone 0 %). Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {peaks} from './signal.js';

// SNR 1 dB, on ME-rPPG's own window: 10 s windows every 5 s, within 3 BPM
// of the PPG. On PURE's 12 test sessions (subjects 09–10, 154 windows;
// ME-rPPG was trained on RLAP, not PURE) 93.5 % pass and 100 % of those
// are within 3 BPM; on MMPD (660 videos, 7164 windows) 21.6 % pass, 96.8 %
// within. The gate before (SNR ≥ 0 dB and within 3 BPM of POS): 95.5 % and
// 99.3 % on PURE, 24.2 % and 96.5 % on MMPD; POS added nothing SNR did not.
export const GATE = {snrDb: 1, range: [55, 90]};
const EDGE_MS = 500;           // left out at both ends of the window
const YOUNG_MS = 3000;         // peaks this close to the window's end use the edge sd
const REF_AGE_MS = [4000, 9000];
const INTERIOR_SD_MS = 10;
const PAIR_MS = 150;
const RESIDUALS = 30;
const PRIOR_SD_MS = {edge: 40, stream: 60};
const MIN_RESIDUALS = 5;
const SD_FLOOR_MS = 10;
const TRUST_MS = 2500;         // stream beats count as reliable this long after a good window
const UNRELIABLE_SD_SCALE = 3;
const RATE_SD_BPM = 2;         // the spectral rate, as a prior on the period
const HISTORY_MS = 12000;
const MATCH_MIN = 0.8;         // share of stream beats matching the window, to use the stream
const MATCH_MIN_BEATS = 10;    // before this many are judged, the stream is used

const median = a => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
// Robust sd: 1.4826 × the median absolute deviation (residuals are only
// paired within 150 ms, which cuts the tails an rms would need)
const robustSd = a => { const m = median(a); return 1.4826 * median(a.map(v => Math.abs(v - m))); };
const keep = (arr, v) => { arr.push(v); if (arr.length > RESIDUALS) arr.shift(); };
const nearest = (list, t) => list.reduce((best, u) => Math.abs(u - t) < Math.abs(best - t) ? u : best, Infinity);

export function judge(model) {
  const good = model.snrDb >= GATE.snrDb;
  return {
    good,
    inRange: model.bpm >= GATE.range[0] && model.bpm <= GATE.range[1],
    hint: good ? null : 'WEAK SIGNAL: HOLD STILL, MORE LIGHT',
  };
}

export function createFusion(filter) {
  let gate = null, tWindow = -Infinity, streamUsable = true;
  const young = [];                      // the window's edge peaks, first seen, {t, scored}
  const stream = [];                     // stream beats as detected, {t, scored}
  const resid = {edge: [], stream: []};  // ms
  const offsets = [];                    // stream − window, ms
  const matched = [];                    // judged stream beats: 1 if matched, 0 if not

  const sd = src => resid[src].length >= MIN_RESIDUALS ? Math.max(SD_FLOOR_MS, robustSd(resid[src])) : PRIOR_SD_MS[src];
  const streamOffset = () => offsets.length >= MIN_RESIDUALS ? median(offsets) : 0;
  const matchRate = () => matched.length >= MATCH_MIN_BEATS ? matched.reduce((a, b) => a + b, 0) / matched.length : 1;

  // Score earlier beats against a good window's interior peaks (aged
  // REF_AGE_MS); a stream beat well inside that span is judged once
  function score(ref, tEnd) {
    for (const b of stream) {
      const age = tEnd - b.t;
      if (b.judged || age < REF_AGE_MS[0] + PAIR_MS || age > REF_AGE_MS[1] - PAIR_MS) continue;
      b.judged = true;
      const t = b.t - streamOffset();
      keep(matched, Math.abs(nearest(ref, t) - t) <= PAIR_MS ? 1 : 0);
    }
    for (const [list, out] of [[young, resid.edge], [stream, offsets]]) {
      for (const b of list) {
        const m = nearest(ref, b.t);
        if (!b.scored && Math.abs(m - b.t) <= PAIR_MS) { keep(out, b.t - m); b.scored = true; }
      }
    }
    const off = streamOffset();
    resid.stream = offsets.map(o => o - off);
  }

  // One analysed window: {t0, tEnd, model: {bpm, snrDb, filtered}}
  function onWindow({t0, tEnd, model}) {
    gate = judge(model);
    tWindow = tEnd;
    const found = peaks(model.filtered, t0, model.bpm).filter(t => t >= t0 + EDGE_MS && t <= tEnd - EDGE_MS);
    for (const list of [young, stream]) while (list.length && list[0].t < tEnd - HISTORY_MS) list.shift();
    if (gate.good) score(found.filter(t => tEnd - t >= REF_AGE_MS[0] && tEnd - t <= REF_AGE_MS[1]), tEnd);
    // Stream beats need a clean window that they match: on a weak signal
    // the detector's spurious peaks are outliers, not noise a larger sd can
    // absorb (on the simulated heart, 40 % extra peaks left 50–60 % of
    // beats without a kick within 150 ms; the window alone missed 0–3 %).
    // A window that rules the stream out also takes back the beats it covers
    streamUsable = gate.good && matchRate() >= MATCH_MIN;
    if (!streamUsable) filter.replaceBeats('stream', t0, []);
    const scale = gate.good ? 1 : UNRELIABLE_SD_SCALE;
    if (gate.good) {
      const last = young.at(-1)?.t ?? -Infinity, minGap = 0.5 * 60000 / model.bpm;
      for (const t of found) if (tEnd - t < YOUNG_MS && t > last + minGap) young.push({t, scored: false});
      filter.setRate(model.bpm, RATE_SD_BPM);
    }
    filter.replaceBeats('model', t0, found.map(t => ({t, sd: scale * (tEnd - t < YOUNG_MS ? sd('edge') : INTERIOR_SD_MS)})));
    return {gate, peaks: found};
  }

  // One stream beat from beats.js: {tPeak, ...}
  function onStreamBeat(beat) {
    stream.push({t: beat.tPeak, scored: false});
    if (!streamUsable) return false;
    const reliable = gate?.good && beat.tPeak - tWindow <= TRUST_MS;
    filter.addBeat(beat.tPeak - streamOffset(), (reliable ? 1 : UNRELIABLE_SD_SCALE) * sd('stream'), 'stream');
    return reliable;
  }

  // After the window starts over (face lost): the filter coasts on, and
  // the stream counts again from the first beat, as at the start
  function restart() {
    gate = null;
    streamUsable = true;
  }

  const stats = () => ({gate, streamUsable, streamMatch: matchRate(), sdModel: sd('edge'), sdStream: sd('stream'), streamOffset: streamOffset(),
    nModel: resid.edge.length, nStream: offsets.length});

  return {onWindow, onStreamBeat, restart, stats};
}
