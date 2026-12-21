// Hybrid beat timing: feeds the beat filter (beatfilter.js) from two
// sources, each beat with its own timing sd.
//
//   ME-rPPG, once a second on the last 10 s of its output: its HR (a prior
//     on the period) and the peaks of its band-passed window. Each window
//     replaces all of the model's earlier beat times with its own, so every
//     beat is timed by the latest window that saw it; the newest and oldest
//     half second are left out (the window's edges, where the zero-phase
//     band-pass is least sure).
//   POS, every frame: beats from the streaming detector (beats.js), about
//     0.2 s after the pulse; noisier, but the freshest.
//
// The model defines the phase. On PURE its (negated, merppg.js) peaks
// lead POS's by about 4 frames, so POS beats are shifted by their median
// offset from the model's interior peaks, learned online. The sds are
// learned from the data:
//   model, last 3 s of the window: a peak there against the same beat
//     re-timed deep inside a later window (4–9 s old), i.e. the error the
//     window's edge adds; deeper in the window a fixed 10 ms;
//   POS: its scatter about the model's interior peaks, after the offset.
// Reliability sets the weight of the model's beats: while the last window
// failed the gate (spec §4.8: SNR ≥ 0 dB and the model within 3 BPM of
// POS), or none has passed yet, every beat's sd is 3× larger, so the filter
// keeps the beat going on what there is (POS alone in the first 10 s) and
// the next good window pulls it back. Only good windows set the rate prior
// and teach the offset and sds. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {peaks} from './signal.js';

// SNR 0 dB: with ME-rPPG on PURE's 12 test sessions (subjects 09–10, 154
// windows of 10 s every 5 s; ME-rPPG was trained on RLAP, not PURE), with
// the agreement test 95.5 % of windows pass and 99.3 % of those are within
// 3 BPM of the PPG (BeatFormer, trained on PURE: 81 % and 99.0 %).
export const GATE = {snrDb: 0, agreeBpm: 3, range: [55, 90]};
const EDGE_MS = 500;           // left out at both ends of the window
const YOUNG_MS = 3000;         // peaks this close to the window's end use the edge sd
const REF_AGE_MS = [4000, 9000];
const INTERIOR_SD_MS = 10;
const PAIR_MS = 150;
const RESIDUALS = 30;
const PRIOR_SD_MS = {edge: 40, pos: 60};
const MIN_RESIDUALS = 5;
const SD_FLOOR_MS = 10;
const TRUST_MS = 2500;         // POS beats count as reliable this long after a good window
const UNRELIABLE_SD_SCALE = 3;
const RATE_SD_BPM = 2;         // the spectral rate, as a prior on the period
const HISTORY_MS = 12000;

const median = a => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
// Robust sd: 1.4826 × the median absolute deviation (residuals are only
// paired within 150 ms, which cuts the tails an rms would need)
const robustSd = a => { const m = median(a); return 1.4826 * median(a.map(v => Math.abs(v - m))); };
const keep = (arr, v) => { arr.push(v); if (arr.length > RESIDUALS) arr.shift(); };
const nearest = (list, t) => list.reduce((best, u) => Math.abs(u - t) < Math.abs(best - t) ? u : best, Infinity);

export function judge(model, pos) {
  const agree = Math.abs(model.bpm - pos.bpm) <= GATE.agreeBpm;
  const strong = model.snrDb >= GATE.snrDb;
  return {
    good: agree && strong,
    inRange: model.bpm >= GATE.range[0] && model.bpm <= GATE.range[1],
    hint: !strong ? 'WEAK SIGNAL: HOLD STILL, MORE LIGHT' : !agree ? 'ME-RPPG AND POS DISAGREE' : null,
  };
}

export function createFusion(filter) {
  let gate = null, tWindow = -Infinity, posUsable = true;
  const young = [];                      // the model's edge peaks, first seen, {t, scored}
  const pos = [];                        // POS beats as detected, {t, scored}
  const resid = {edge: [], pos: []};     // ms
  const offsets = [];                    // POS − model, ms

  const sd = src => resid[src].length >= MIN_RESIDUALS ? Math.max(SD_FLOOR_MS, robustSd(resid[src])) : PRIOR_SD_MS[src];
  const posOffset = () => offsets.length >= MIN_RESIDUALS ? median(offsets) : 0;

  // Score earlier beats against a good window's interior peaks
  function score(ref) {
    for (const [list, out] of [[young, resid.edge], [pos, offsets]]) {
      for (const b of list) {
        const m = nearest(ref, b.t);
        if (!b.scored && Math.abs(m - b.t) <= PAIR_MS) { keep(out, b.t - m); b.scored = true; }
      }
    }
    const off = posOffset();
    resid.pos = offsets.map(o => o - off);
  }

  // One analysed window: {t0, tEnd, model: {bpm, snrDb, filtered}, pos: {bpm, snrDb}}
  function onWindow({t0, tEnd, model, pos: p}) {
    gate = judge(model, p);
    tWindow = tEnd;
    // POS beats need POS's own window to be clean: its spurious peaks are
    // outliers, not noise a larger sd can absorb (on the simulated heart,
    // 40 % extra POS peaks left 50–60 % of beats without a kick within
    // 150 ms; the model alone missed 0–3 %). A bad window also takes back
    // the POS beats it covers
    posUsable = p.snrDb >= GATE.snrDb;
    if (!posUsable) filter.replaceBeats('pos', t0, []);
    const found = peaks(model.filtered, t0, model.bpm).filter(t => t >= t0 + EDGE_MS && t <= tEnd - EDGE_MS);
    for (const list of [young, pos]) while (list.length && list[0].t < tEnd - HISTORY_MS) list.shift();
    const scale = gate.good ? 1 : UNRELIABLE_SD_SCALE;
    if (gate.good) {
      score(found.filter(t => tEnd - t >= REF_AGE_MS[0] && tEnd - t <= REF_AGE_MS[1]));
      const last = young.at(-1)?.t ?? -Infinity, minGap = 0.5 * 60000 / model.bpm;
      for (const t of found) if (tEnd - t < YOUNG_MS && t > last + minGap) young.push({t, scored: false});
      filter.setRate(model.bpm, RATE_SD_BPM);
    }
    filter.replaceBeats('model', t0, found.map(t => ({t, sd: scale * (tEnd - t < YOUNG_MS ? sd('edge') : INTERIOR_SD_MS)})));
    return {gate, peaks: found};
  }

  // One POS beat from beats.js: {tPeak, ...}
  function onPosBeat(beat) {
    pos.push({t: beat.tPeak, scored: false});
    if (!posUsable) return false;
    const reliable = gate?.good && beat.tPeak - tWindow <= TRUST_MS;
    filter.addBeat(beat.tPeak - posOffset(), (reliable ? 1 : UNRELIABLE_SD_SCALE) * sd('pos'), 'pos');
    return reliable;
  }

  // After the window starts over (face lost): the filter coasts on
  function restart() {
    gate = null;
  }

  const stats = () => ({gate, posUsable, sdModel: sd('edge'), sdPos: sd('pos'), posOffset: posOffset(),
    nModel: resid.edge.length, nPos: offsets.length});

  return {onWindow, onPosBeat, restart, stats};
}
