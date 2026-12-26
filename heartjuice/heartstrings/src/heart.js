// The heart, as the page knows it: the root's pipeline (ME-rPPG's output in,
// predicted beats out) and which of four states it is in.
//
//   looking   no face, and no pulse yet
//   reading   a face: the first 10 s window fills
//   beating   a window passed the gate, and lately one still does
//   coasting  the pulse was known, but nothing good has come for a while:
//             the beats go on at the last rate, from memory
//
// There are no beats before the first good window, ever. A simulated pulse
// (simulate()) is for the mouse and the tests; state().simulated is then
// true and the page says so. Pure module; times in ms.
//
// The windows and their gate are the root's; the beats' clock is this
// module's own (follow()). In the root, windows that fail the gate still
// steer the beat filter, and its period carries on the last slope it saw: on
// the test face (72 BPM), whose reading fails for some seconds in every
// fifteen, the beats ran between 55 and 106. So here:
//   - a window that fails does not reach the filter, which now only tells how
//     sure the beat is;
//   - the rate is measured: the median of the last three good windows';
//   - while windows are good, the pulse peaks measured in the last one
//     correct the phase, by PHASE_MOST of a period a beat at most; while they
//     are not, the clock just goes on;
//   - beats are known LOOKAHEAD_MS before they must leave for the ear, not
//     before they are heard, and none is given out too near to be sent.
//
// SPDX-License-Identifier: GPL-3.0-only

import {Pipeline} from '../../../src/pipeline.js';
import {judge} from '../../../src/beats.js';
import {LENGTH} from '../../../src/window.js';
import {FS} from '../../../src/signal.js';

const STALE_MS = 2600;           // no good window for this long (one is judged a second): from memory
const UNSEEN_MS = 700;           // no face for this long: it is gone
const FORGET_MS = 45000;         // gone for this long, the heart is forgotten: whoever comes next is read afresh
const REST_MS = 30000;           // the resting rate is the median of this much
const RATE_SPAN = 25;            // beats a minute above rest for full effort
const LOOKAHEAD_MS = 400, MIN_LEAD_MS = 20;
const PHASE_GAIN = 0.9, PHASE_MOST = 0.15;   // of the way to the measured pulse; of a period, at most
const PHASE_PEAKS = 5;           // the phase is the mean of this many

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

export class Heart {
  constructor() {
    this.sim = null;
    this.lastFace = -Infinity;
    this.restart();
  }

  restart() {
    this.pipe = new Pipeline();
    const {beats} = this.pipe, {onWindow} = beats;
    beats.onWindow = w => {
      const gate = judge(w.model);
      return gate.good ? onWindow(w) : {gate, peaks: []};
    };
    this.goodAt = -Infinity;     // when the last window that passed the gate came
    this.judged = null;
    this.goodRates = [];         // of the last three good windows
    this.clock = null;           // the clock's last beat
    this.sure = 0;
    this.rates = [];             // {t, bpm} of the first beats, for the resting rate
    this.rest = null;
    this.lastBeat = null;        // the last beat committed, {t, bpm}
    this.beats = 0;
  }

  // A face is in the picture, whether or not ME-rPPG is ready for it
  seen(now) { this.lastFace = now; }

  // One camera frame at t: ME-rPPG's output, or null without a face
  sample(t, rppg, now) {
    if (this.sim) return;
    if (rppg !== null) this.lastFace = now;
    else if (this.pipe.solid && now - this.lastFace > FORGET_MS) this.restart();
    this.pipe.sample(t, rppg, now);
    const w = this.pipe.last;
    if (w && w !== this.judged) {
      this.judged = w;
      if (w.gate.good) {
        this.goodAt = now;
        this.goodRates = [...this.goodRates, w.model.bpm].slice(-3);
      }
    }
  }

  // A made-up pulse. {bpm, reading: seconds before it is found, sure 0..1,
  // coast: true for a pulse from memory}; null: back to the real one
  simulate(options, now) {
    if (!options) { this.sim = null; this.restart(); return; }
    if (!this.sim) { this.restart(); this.sim = {from: now, reading: 0, coast: false, sure: 0.95, next: null}; }
    Object.assign(this.sim, options);
  }

  // Per display frame: the beats that are now certain enough to play,
  // [{t, bpm, periodMs, sure, first}], up to 0.4 s before they must be sent.
  // delayMs: from the engine to the ear (Bluetooth: up to 300)
  advance(now, delayMs = 0) {
    const ticks = this.sim ? this.simulated(now, delayMs) : this.follow(now, delayMs);
    return ticks.map(({t, bpm}) => {
      const state = this.state(now);
      this.sure += (this.beats ? 0.35 : 1) * (this.confidence(now, state.name) - this.sure);
      if (state.name === 'beating' && this.rest === null) {
        this.rates.push({t, bpm});
        if (t - this.rates[0].t >= REST_MS) this.rest = median(this.rates.map(r => r.bpm));
      }
      this.lastBeat = {t, bpm};
      return {t, bpm, periodMs: 60000 / bpm, sure: this.sure, effort: this.effort(bpm), first: this.beats++ === 0, coasting: state.name === 'coasting'};
    });
  }

  // Are the beats from memory now?
  memory(now) { return !this.pipe.last?.gate.good || now - this.goodAt > STALE_MS; }

  // The beats' clock: each comes a period after the last, moved toward the pulse
  follow(now, delayMs) {
    if (!this.goodRates.length) return [];
    const soonest = now + delayMs + MIN_LEAD_MS, memory = this.memory(now), period = 60000 / this.rate;
    let t = (this.clock ?? -Infinity) + period;
    if (t < soonest) {
      // The first, or a stalled page
      t = this.clock === null ? soonest + this.phase(soonest, period) : t + period * Math.ceil((soonest - t) / period);
      if (t < soonest) t += period;
    } else if (!memory) {
      const most = PHASE_MOST * period;
      t += PHASE_GAIN * clamp(this.phase(t, period), -most, most);
    }
    if (t - now > LOOKAHEAD_MS + delayMs) return [];
    this.clock = t;
    return [{t, bpm: this.rate}];
  }

  // From t to the nearest beat of the pulse, as the last good window's peaks tell it: their mean on the circle
  phase(t, period) {
    let x = 0, y = 0;
    for (const p of this.pipe.marks.modelPeaks.slice(-PHASE_PEAKS)) {
      const a = 2 * Math.PI * (p - t) / period;
      x += Math.cos(a);
      y += Math.sin(a);
    }
    return Math.atan2(y, x) * period / (2 * Math.PI);
  }

  // The rate the beats go at
  get rate() { return median(this.goodRates); }

  simulated(now, delayMs) {
    const s = this.sim;
    if (now - s.from < 1000 * s.reading) return [];
    const period = 60000 / s.bpm;
    if (s.next === null || s.next < now) s.next = now + delayMs + 200;
    if (s.next - now > LOOKAHEAD_MS + delayMs) return [];
    const t = s.next;
    s.next = t + period;
    // The rate may be changed between two beats: the last one's period is then measured anew
    s.last = t;
    return [{t, bpm: s.bpm}];
  }

  // How sure the beat is: the filter's sd of the next beat, less without a good window (as the root's kick)
  confidence(now, name) {
    if (this.sim) return name === 'coasting' ? 0.15 : this.sim.sure;
    const c = this.pipe.filter.state(now), sharp = 1 - 0.7 * clamp((c.sigmaPhaseMs - 25) / 65);
    return (name === 'beating' ? 1 : 0.35) * sharp;
  }

  // The rate against the person's own at rest, -1..1. Until that is known, against what there is of it
  effort(bpm) {
    const rest = this.rest ?? (this.rates.length ? median(this.rates.map(r => r.bpm)) : bpm);
    return clamp((bpm - rest) / RATE_SPAN, -1, 1);
  }

  // {name, progress 0..1 of the reading, secondsLeft, weak: a full window
  // that did not pass, bpm or null, sure, rest, simulated, nextBeat: its time or null, periodMs}
  state(now) {
    const s = this.sim, face = s ? true : now - this.lastFace < UNSEEN_MS;
    let name, progress = 0, bpm = null, weak = false, secondsLeft = 0;
    if (s) {
      progress = s.reading ? clamp((now - s.from) / (1000 * s.reading)) : 1;
      secondsLeft = Math.ceil(s.reading * (1 - progress));
      name = progress < 1 ? 'reading' : s.coast ? 'coasting' : 'beating';
      if (progress >= 1) bpm = s.bpm;
    } else {
      const {win, solid} = this.pipe;
      progress = clamp(win.t.length / LENGTH);
      secondsLeft = Math.ceil((LENGTH - win.t.length) / FS);
      if (solid) {
        name = face && now - this.goodAt < STALE_MS ? 'beating' : 'coasting';
        bpm = this.rate;
      } else name = face ? 'reading' : 'looking';
      weak = win.full && !!this.pipe.last && !this.pipe.last.gate.good;
    }
    const last = this.lastBeat, periodMs = last ? 60000 / (bpm ?? last.bpm) : null;
    return {name, face, progress, secondsLeft, weak, bpm, sure: this.sure, rest: this.rest, simulated: !!s, periodMs,
      nextBeat: last ? (last.t > now ? last.t : last.t + periodMs * Math.ceil((now - last.t) / periodMs)) : null};
  }
}
