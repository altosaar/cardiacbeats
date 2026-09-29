// Beat clock checks (v2.1, A13), shared by tier 1 (signal traces), tier 2
// (the flicker video) and the self-test. Pure functions.
//
// A run is what a host sees: the engine's `bpm` details (for the reliable
// flag), `beat` details and `tick` details, plus the true beat times.

import {createBeatClock} from '../beatclock.js';

export const CLOCKS = ['raw', 'hold', 'ema', 'kalman'];
const TICK_GAP_MS = 250;
const RELOCK_MS = 50;
const ERR_SD_MS = 40;
const COUNT_TOL = 0.02;
const LONG_GAP_MS = 15000;
const MIN_RATE_SPAN_MS = 5000;   // shorter spans hold too few beats for a rate
const SKIP_BEATS = 2;

// Feed recorded frames ({tNow, events: [{type, detail}]}) to a fresh clock;
// returns its ticks with the time each was emitted
export function replayClock(frames, mode, options = {}) {
  const clock = createBeatClock({...options, mode});
  const ticks = [];
  for (const {tNow, events} of frames) {
    for (const {type, detail} of events) type === 'beat' ? clock.onBeat(detail) : clock.onRate(detail);
    for (const k of clock.advance(tNow).ticks) ticks.push({...k, tEmit: tNow});
  }
  return ticks;
}

// Spans [start, end) where the engine said reliable, from its bpm details
export function reliableSpans(bpms, tEnd) {
  const spans = [];
  let start = null;
  for (const d of bpms) {
    if (d.reliable && start === null) start = d.tCapture;
    if (!d.reliable && start !== null) {
      spans.push([start, d.tCapture]);
      start = null;
    }
  }
  if (start !== null) spans.push([start, tEnd]);
  return spans;
}

function nearest(sorted, x) {
  let lo = 0, hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo > 0 && Math.abs(sorted[lo - 1] - x) <= Math.abs(sorted[lo] - x) ? sorted[lo - 1] : sorted[lo];
}

const sdOf = v => {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};
const inside = (t, [a, b]) => t >= a && t < b;

// Scores one clock. truth: true beat times (sorted); spans: reliable spans;
// beats: the engine's beat details; ticks: the clock's tick details.
// Returns the numbers the checks use.
export function scoreClock({mode, truth, spans, beats, ticks, tEnd}) {
  const tTicks = ticks.map(k => k.tTick);
  const reliablePeaks = beats.filter(b => b.reliable).map(b => b.tPeak);
  const period = t => {
    const k = Math.max(1, truth.findIndex(b => b > t));
    return truth[k] - truth[k - 1] || 60000 / 72;
  };

  // Continuity: no two ticks closer than 250 ms, indices strictly increasing
  let minGap = Infinity, ordered = true;
  for (let i = 1; i < ticks.length; i++) {
    minGap = Math.min(minGap, ticks[i].tTick - ticks[i - 1].tTick);
    ordered &&= ticks[i].n > ticks[i - 1].n;
  }

  // Each reliable span, from its third reliable peak on (the first two are
  // the re-lock allowance): tick error against the nearest true beat, and
  // tick count against true beats. Each unreliable span shorter than 15 s
  // between two reliable ones: tick count.
  const errors = [], counts = [];
  const relocks = [], relocksDetected = [];
  spans.forEach(([a, b], i) => {
    const peaks = reliablePeaks.filter(t => inside(t, [a, b]));
    if (peaks.length <= SKIP_BEATS) return;
    const from = peaks[SKIP_BEATS];
    for (const k of ticks) {
      if (!inside(k.tTick, [from, b])) continue;
      const e = k.tTick - nearest(truth, k.tTick);
      if (Math.abs(e) < period(k.tTick) / 2) errors.push(e);
    }
    counts.push({span: [from, b], reliable: true});
    if (i > 0) {
      const gap = [spans[i - 1][1], a];
      if (gap[1] - gap[0] < LONG_GAP_MS) counts.push({span: gap, reliable: false});
      // Re-lock: reliable peaks until the tick on that peak's beat is within
      // 50 ms of the true beat, and (the clock's own part) of the peak
      const relock = ref => {
        let n = 0;
        for (const p of peaks) {
          const t = ref(p);
          if (tTicks.length && Math.abs(nearest(tTicks, t) - t) <= RELOCK_MS) break;
          n++;
        }
        return n;
      };
      relocks.push(relock(p => nearest(truth, p)));
      relocksDetected.push(relock(p => p));
    }
  });
  // Rate from the first to the last tick (or true beat) inside the span,
  // so the span's edges do not count; a missed or extra tick still does
  const rateIn = (times, [a, b]) => {
    const t = times.filter(x => inside(x, [a, b]));
    return t.length >= 3 ? 60000 * (t.length - 1) / (t.at(-1) - t[0]) : NaN;
  };
  for (const c of counts) {
    c.tickBpm = rateIn(tTicks, c.span);
    c.trueBpm = rateIn(truth, c.span);
    c.pass = c.span[1] - c.span[0] < MIN_RATE_SPAN_MS || Math.abs(c.tickBpm - c.trueBpm) <= COUNT_TOL * c.trueBpm;
  }

  // Cover: reliable peaks with a tick within 150 ms (the panel's COVERED),
  // from the third reliable peak on (the clock's first lock)
  const scored = reliablePeaks.slice(SKIP_BEATS);
  const covered = scored.filter(p => tTicks.length && Math.abs(nearest(tTicks, p) - p) <= 150).length;
  const reliableMs = spans.reduce((s, [a, b]) => s + b - a, 0);
  const trueInReliable = truth.filter(t => spans.some(s => inside(t, s))).length;
  return {
    mode,
    ticks: ticks.length,
    minGapMs: minGap,
    ordered,
    errSdMs: errors.length >= 3 ? sdOf(errors) : NaN,
    errN: errors.length,
    relocks,
    relockWorst: Math.max(0, ...relocks),
    relocksDetected,
    relockDetectedWorst: Math.max(0, ...relocksDetected),
    counts,
    countsFailed: counts.filter(c => !c.pass).length,
    cover: scored.length ? covered / scored.length : NaN,
    // raw: the share of true beats in reliable spans that got a tick
    trueCover: trueInReliable ? truth.filter(t => spans.some(s => inside(t, s)) && tTicks.length &&
      Math.abs(nearest(tTicks, t) - t) <= 150).length / trueInReliable : NaN,
    reliableFrac: reliableMs / Math.max(tEnd - (spans[0]?.[0] ?? 0), 1),
  };
}

// The A13 assertions as check(name, pass, value, known) calls
export function checkClock(label, s, check, known) {
  const k = reason => known?.(s.mode, reason);
  check(`${label} ${s.mode}: no ticks within 250 ms, indices increasing`, s.minGapMs >= TICK_GAP_MS && s.ordered,
    `min gap ${s.minGapMs.toFixed(0)} ms over ${s.ticks} ticks`, k('gap'));
  if (s.mode === 'raw') return;
  check(`${label} ${s.mode}: tick sd ≤ 40 ms in reliable spans`, s.errSdMs <= ERR_SD_MS,
    `sd ${s.errSdMs.toFixed(1)} ms over ${s.errN}`, k('sd'));
  check(`${label} ${s.mode}: re-lock ≤ 2 reliable beats`, s.relockWorst <= 2,
    `worst ${s.relockWorst} (${s.relocks.join(' ')}); against the detected peaks ${s.relockDetectedWorst} (${s.relocksDetected.join(' ')})`,
    k('relock'));
  check(`${label} ${s.mode}: ticks per minute within 2 % per span`, s.countsFailed === 0,
    `${s.counts.length - s.countsFailed}/${s.counts.length} spans` +
    (s.countsFailed ? `; ${s.counts.filter(c => !c.pass).map(c => `${c.reliable ? 'reliable' : 'unreliable'} ` +
      `${(c.span[0] / 1000).toFixed(0)}-${(c.span[1] / 1000).toFixed(0)} s ${c.tickBpm.toFixed(1)} vs ${c.trueBpm.toFixed(1)}`).join(', ')}` : ''),
    k('count'));
}
