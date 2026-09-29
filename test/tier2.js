// Tier-2 assertions on a run against the synthetic face fixture. Pure
// functions, shared by the Node harness and the in-page self-test.
//
// run = {
//   variant, truth: {bpm, skinPolygon, motionPx, t0, appearsAt (null if unknown), beats: [ms]},
//   events: [{type: 'bpm'|'beat'|'face'|'tick', detail}], windowS, snapshot, budgets,
//   clock: the clock flag, tEnd: when the run ended (ms)
// }

import {checkBudgets} from '../metrics.js';
import {reliableSpans, scoreClock, checkClock} from './clock-checks.js';

const TICK_RATE_TOL = 0.02;

const MOTION_HZ = 0.2;

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Fraction of a rectangle inside a polygon, on a 20x20 sample grid
export function fractionInside(rect, poly) {
  let n = 0;
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 20; j++) {
      n += pointInPolygon(rect.x + (i + 0.5) * rect.width / 20, rect.y + (j + 0.5) * rect.height / 20, poly);
    }
  }
  return n / 400;
}

function sd(values) {
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
}

// Match detected beats to true beats (nearest within half a period)
export function matchBeats(detected, truth, periodMs) {
  const errors = [], matched = new Set();
  let falseBeats = 0;
  for (const t of detected) {
    let best = -1;
    for (let k = 0; k < truth.length; k++) {
      if (best < 0 || Math.abs(truth[k] - t) < Math.abs(truth[best] - t)) best = k;
    }
    if (best >= 0 && Math.abs(truth[best] - t) < periodMs / 2 && !matched.has(best)) {
      matched.add(best);
      errors.push(t - truth[best]);
    } else {
      falseBeats++;
    }
  }
  return {errors, falseBeats, matched: matched.size};
}

// Beat times on a steady grid at `bpm`, in phase with the detected beats
// (for a source whose start time is unknown, like the fake camera)
export function alignedGrid(detected, bpm, from, to) {
  const period = 60000 / bpm;
  let c = 0, s = 0;
  for (const t of detected) {
    c += Math.cos(2 * Math.PI * t / period);
    s += Math.sin(2 * Math.PI * t / period);
  }
  const phase = Math.atan2(s, c) / (2 * Math.PI) * period;
  const grid = [];
  for (let t = phase + Math.ceil((from - phase) / period) * period; t <= to; t += period) grid.push(t);
  return grid;
}

export function assessTier2(run) {
  const {variant, truth, events, windowS, snapshot, budgets} = run;
  const results = [];
  const check = (name, pass, value) => results.push({name, pass, value});
  const faces = events.filter(e => e.type === 'face' && e.detail.found);
  const bpms = events.filter(e => e.type === 'bpm');
  // Beats the engine flags unreliable (no spectral rate yet, or low SNR)
  // are the ones a consumer holds; v0.1.0 emits no beats at all
  const beats = events.filter(e => e.type === 'beat' && e.detail.reliable !== false);

  if (variant === 'noface') {
    check('face never found', faces.length === 0, `${faces.length} face events`);
    const reliable = bpms.filter(e => e.detail.reliable).length;
    check('never reliable=true', reliable === 0, `${reliable} of ${bpms.length} reliable`);
  } else {
    // appearsAt is unknown for the fake camera; t_face_s covers it there
    if (truth.appearsAt !== null) {
      const found = faces.length ? faces[0].detail.tCapture - truth.appearsAt : Infinity;
      check('face within 1 s', found <= 1000, `${found.toFixed(0)} ms`);
    }

    // Shift the polygon by the fixture's motion at each ROI's capture time
    // Every ROI rectangle (v0.1.0 reports one as `roi`)
    const worst = Math.min(...faces.flatMap(e => {
      const s = Math.round(truth.motionPx * Math.sin(2 * Math.PI * MOTION_HZ * (e.detail.tCapture - truth.t0) / 1000));
      const poly = truth.skinPolygon.map(([x, y]) => [x + s, y + s]);
      return (e.detail.rois || [e.detail.roi]).filter(Boolean).map(r => fractionInside(r, poly));
    }));
    check('ROI ≥ 95 % inside skin', worst >= 0.95, `worst ${(100 * worst).toFixed(1)} %`);

    // flicker switches the pulse off twice: the estimator and beat checks
    // are for a steady pulse, the clock checks below for this one
    if (variant !== 'flicker') {
      const settled = faces.length ? faces[0].detail.tCapture + (windowS + 1) * 1000 : Infinity;
      const late = bpms.filter(e => e.detail.tEmit >= settled);
      const errs = late.map(e => Math.abs(e.detail.bpm - truth.bpm));
      const maxErr = errs.length ? Math.max(...errs) : Infinity;
      check('BPM within 2 after window + 1 s', maxErr <= 2, `max error ${maxErr.toFixed(2)} over ${late.length}`);

      const m = matchBeats(beats.map(e => e.detail.tPeak), truth.beats, 60000 / truth.bpm);
      const after = m.errors.slice(3);
      const value = after.length >= 3 ? sd(after) : Infinity;
      const offset = after.length ? after.reduce((a, b) => a + b, 0) / after.length : NaN;
      check('beat sd ≤ 50 ms after third beat', value <= 50,
        `sd ${value.toFixed(1)} ms, mean offset ${offset.toFixed(1)} ms, ` +
        `${m.matched}/${truth.beats.length} matched, ${m.falseBeats} false`);
    }

    const ticks = events.filter(e => e.type === 'tick').map(e => e.detail);
    if (run.clock && ticks.length) {
      const tEnd = run.tEnd ?? Math.max(...events.map(e => e.detail.tEmit ?? e.detail.tCapture ?? 0));
      const spans = reliableSpans(bpms.map(e => e.detail), tEnd);
      const score = scoreClock({mode: run.clock, truth: truth.beats, spans, ticks, tEnd,
        beats: events.filter(e => e.type === 'beat').map(e => e.detail)});
      checkClock('clock', score, check);
      check(`clock ${run.clock}: covered ≥ 95 % of reliable peaks`, score.cover >= 0.95,
        `${(100 * score.cover).toFixed(1)} %; ${(100 * score.trueCover).toFixed(1)} % of true beats in reliable spans; ` +
        `reliable ${(100 * score.reliableFrac).toFixed(0)} % of the time`);
      // The rate needs half a minute of ticks (the self-test runs 12 s)
      if (run.clock !== 'raw' && ticks.at(-1).tTick - ticks[0].tTick >= 30000) {
        const hz = snapshot.tick_hz?.value * 60;
        check(`clock ${run.clock}: tick rate within 2 % of the true rate`, Math.abs(hz - truth.bpm) <= TICK_RATE_TOL * truth.bpm,
          `${hz.toFixed(2)} ticks/min over the last 60 s vs ${truth.bpm}`);
      }
    }
  }
  const drops = snapshot.frame_drops?.value ?? 0;
  check('frame drops 0', drops === 0, `${drops.toFixed(1)} /min`);
  for (const b of checkBudgets(snapshot, budgets)) {
    // A face that appears later is timed from its appearance, above
    if (b.metric === 't_face_s' && truth?.appearsAt > truth?.t0) continue;
    check(`budget ${b.metric}.${b.stat} ${b.op} ${JSON.stringify(b.limit)}`, b.pass, +b.value.toFixed(3));
  }
  return results;
}
