// Beat times from ME-rPPG's output, for the beat filter (beatfilter.js),
// each with its own timing sd.
//
// Once a second, on the last 10 s of output: the window's HR (a prior on
// the period) and the peaks of its band-passed signal. Each window replaces
// all of its earlier beat times with its own, so every beat is timed by the
// latest window that saw it; the newest and oldest half second are left out
// (the window's edges, where the zero-phase band-pass is least sure).
//
// The sds: a peak in the window's last 3 s has the error the window's edge
// adds, learned from the data (such a peak against the same beat re-timed
// deep inside a later window, 4–9 s old); deeper in the window a fixed
// 10 ms. While a window fails the gate (SNR ≥ 1 dB) every beat's sd is 3×
// larger, so the filter keeps the beat going on what there is and the next
// good window pulls it back. Only good windows set the rate prior and
// teach the sd. Pure module.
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
const PRIOR_EDGE_SD_MS = 40;
const MIN_RESIDUALS = 5;
const SD_FLOOR_MS = 10;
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

export function judge(model) {
  const good = model.snrDb >= GATE.snrDb;
  return {
    good,
    inRange: model.bpm >= GATE.range[0] && model.bpm <= GATE.range[1],
    hint: good ? null : 'WEAK SIGNAL: HOLD STILL, MORE LIGHT',
  };
}

export function createBeats(filter) {
  let gate = null;
  const young = [];                      // the window's edge peaks, first seen, {t, scored}
  const resid = [];                      // edge peak − the same beat deep in a later window, ms

  const edgeSd = () => resid.length >= MIN_RESIDUALS ? Math.max(SD_FLOOR_MS, robustSd(resid)) : PRIOR_EDGE_SD_MS;

  // One analysed window: {t0, tEnd, model: {bpm, snrDb, filtered}}
  function onWindow({t0, tEnd, model}) {
    gate = judge(model);
    const found = peaks(model.filtered, t0, model.bpm).filter(t => t >= t0 + EDGE_MS && t <= tEnd - EDGE_MS);
    while (young.length && young[0].t < tEnd - HISTORY_MS) young.shift();
    if (gate.good) {
      // Earlier edge peaks against this window's interior peaks (aged REF_AGE_MS)
      const ref = found.filter(t => tEnd - t >= REF_AGE_MS[0] && tEnd - t <= REF_AGE_MS[1]);
      for (const b of young) {
        const m = nearest(ref, b.t);
        if (!b.scored && Math.abs(m - b.t) <= PAIR_MS) { keep(resid, b.t - m); b.scored = true; }
      }
      const last = young.at(-1)?.t ?? -Infinity, minGap = 0.5 * 60000 / model.bpm;
      for (const t of found) if (tEnd - t < YOUNG_MS && t > last + minGap) young.push({t, scored: false});
      filter.setRate(model.bpm, RATE_SD_BPM);
    }
    const scale = gate.good ? 1 : UNRELIABLE_SD_SCALE;
    filter.replaceBeats('model', t0, found.map(t => ({t, sd: scale * (tEnd - t < YOUNG_MS ? edgeSd() : INTERIOR_SD_MS)})));
    return {gate, peaks: found};
  }

  const stats = () => ({gate, sdEdge: edgeSd(), nEdge: resid.length});

  return {onWindow, stats};
}
