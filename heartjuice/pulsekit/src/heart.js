// The player's heart: the root page's signal path (src/pipeline.js: ME-rPPG's
// samples → 10 s windows → beat filter → beats scheduled ahead), and which
// of four states it is in. Pure: times in ms on performance.now()'s clock,
// passed in.
//
//   looking   no face, and no beat yet
//   reading   a face; the first good window is awaited (progress 0..1)
//   beating   a window has passed the gate, and the readings are good
//   coasting  there was a beat, but no good data now: the beats go on at the
//             last rate, "from memory"
//
// Before the first good window there are no beats. SimHeart makes ME-rPPG
// samples of a made-up pulse, for ?heart= and the tests: they go through
// the same path, and `simulated` is then true for the page to say so.
//
// SPDX-License-Identifier: GPL-3.0-only

import {Pipeline} from '../../../src/pipeline.js';
import {LENGTH} from '../../../src/window.js';
import {FS, analyse} from '../../../src/signal.js';
import {judge} from '../../../src/beats.js';

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const FACE_MS = 600;             // without a sample of a face for this long: no face
const PATIENCE_MS = 2500;        // one weak window is not yet coasting
const SLEW = 1.5;               // BPM a second: standing up does about this
const FIRST_LEAD_MS = 200, FIRST_LEAD_MOST_MS = 350;
const SCRIPT_AHEAD_MS = 400;     // as the beat filter's look-ahead

// The root's pipeline, held to the rate it measures. There the kick clock may
// stray 30 % from the last good window's rate, and beats of windows that
// failed the gate still pull at it: harmless for a kick, but here the whole
// band would speed up with a heart that did not. So 10 %, and a failed window
// is not heard: the beats go on at the last rate. Measured on recorded people
// (test/recordings.mjs; README)
const PRIOR_RANGE = 0.1;
class SteadyPipeline extends Pipeline {
  constructor({strict = true, ...options} = {}) {
    super({...options, filter: strict ? {priorRange: PRIOR_RANGE} : {}});
    this.strict = strict;
  }
  update() {
    if (this.strict) {
      const model = analyse(this.win.modelSignal()), gate = judge(model);
      if (!gate.good) { this.last = {model, gate, tEnd: this.win.t.at(-1)}; return; }
    }
    super.update();
    if (this.last.gate.good) this.rate = this.last.model.bpm;
  }
}

export class Heart {
  // strict: false is the root page's own reading, for comparison
  constructor({record = false, strict = true} = {}) {
    this.pipe = new SteadyPipeline({record, strict});
    this.simulated = false;
    this.script = null;          // [{t, bpm}]: beats given outright, for the tests
    this.sure = 0;
    this.count = 0;
    this.faceAt = -Infinity;     // when the last sample of a face came
    this.goodAt = -Infinity;
  }

  // ME-rPPG's output for one camera frame (null: no face); as Pipeline.sample
  sample(t, rppg, now) {
    if (rppg !== null) this.faceAt = now;
    return this.pipe.sample(t, rppg, now);
  }

  get face() { return this.pipe.face; }
  // There has been a beat
  get alive() { return this.pipe.solid || !!this.script; }

  // The readings are good at this moment
  good(now) {
    if (this.script) return true;
    const {last, win, filter} = this.pipe;
    return !!last?.gate.good && win.full && now - this.faceAt < FACE_MS && filter.state(now).status === 'tracking';
  }

  // The rate the last good window measured: steadier than the beat clock's own,
  // which leans into every correction. Shown, and what the band's feel follows
  get measured() { return this.script ? this.scriptBpm ?? null : this.pipe.solid ? this.pipe.rate : null; }

  // The beats to schedule now, each once, at most 0.4 s ahead: bpm is the beat
  // clock's rate, the interval to the next beat
  // [{n, t, bpm, measured, sure, coasting, first}]
  advance(now, latency = 0) {
    const lead = Math.min(FIRST_LEAD_MOST_MS, Math.max(FIRST_LEAD_MS, latency + 70));
    const good = this.good(now);
    // A heart just found is given the same patience: its first beat is no memory
    if (good || (this.alive && this.goodAt === -Infinity)) this.goodAt = now;
    const ticks = this.script ? this.scripted(now) : this.pipe.advance(now).map(k => ({t: k.tPlay, bpm: k.bpm}));
    // The first beat is an event: one known too late to be sent ahead of the
    // output's latency, and to be seen coming, is left to the next
    return ticks.filter(k => this.count || k.t - now >= lead).map(({t, bpm}) => {
      const s = this.script ? {sigmaPhaseMs: 10} : this.pipe.filter.state(now);
      // As the root page: the next beat's sd, less without a good window
      const target = (good ? 1 : 0.35) * (1 - 0.7 * clamp((s.sigmaPhaseMs - 25) / 65));
      this.sure = this.count ? this.sure + 0.35 * (target - this.sure) : target;
      return {n: this.count, t, bpm, measured: this.script ? bpm : this.measured, sure: this.sure, coasting: this.coasting(now), first: this.count++ === 0};
    });
  }

  scripted(now) {
    const out = [];
    while (this.script.length && this.script[0].t <= now + SCRIPT_AHEAD_MS) out.push(this.script.shift());
    if (out.length) this.scriptBpm = out.at(-1).bpm;
    return out;
  }

  coasting(now) { return this.alive && now - this.goodAt > PATIENCE_MS; }

  // {mode, progress (of the 10 s window), left (seconds of it), bpm or null, sigmaBpm, sure, hint, simulated}
  state(now) {
    const {win, filter, last} = this.pipe, n = win.t.length, f = filter.state(now), face = now - this.faceAt < FACE_MS;
    const mode = this.alive ? (this.coasting(now) ? 'coasting' : 'beating') : face ? 'reading' : 'looking';
    return {mode, face, progress: clamp(n / LENGTH), left: Math.ceil((LENGTH - n) / FS), full: win.full,
      bpm: this.measured, sigmaBpm: f.sigmaBpm, sure: this.sure, snrDb: last?.model.snrDb ?? null,
      simulated: this.simulated,
      hint: mode === 'beating' ? null : !face ? 'Show your face' : win.full || this.alive ? 'Hold still, face a light' : null};
  }
}

// A made-up pulse: ME-rPPG's samples as they would come, 30 a second
export class SimHeart {
  constructor(bpm = 72) {
    this.bpm = bpm;              // where it is going, at a heart's pace
    this.rate = bpm;             // and where it is
    this.face = true;            // false: the face is hidden
    this.noise = 0;              // of the pulse's height; over about 2 the gate fails
    this.phase = 0;              // in beats
    this.t = null;
    this.beats = [];             // when the true beats were, for the tests
    this.seed = 1;
  }

  random() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return 2 * this.seed / 2 ** 32 - 1; }

  // The samples due up to now: [{t, v}], v null without a face
  samples(now) {
    if (this.t === null || now - this.t > 1000) this.t = now - 1000 / FS;
    const out = [];
    while (this.t + 1000 / FS <= now) {
      this.t += 1000 / FS;
      const before = this.phase;
      this.rate += Math.max(-SLEW / FS, Math.min(SLEW / FS, this.bpm - this.rate));
      this.phase += this.rate / 60 / FS;
      if (Math.floor(this.phase) > Math.floor(before)) this.beats.push(this.t - (this.phase % 1) * 60000 / this.rate);
      const off = (this.phase - Math.round(this.phase)) * 60 / this.rate;
      out.push({t: this.t, v: this.face ? Math.exp(-0.5 * (off / 0.12) ** 2) + this.noise * this.random() : null});
    }
    if (this.beats.length > 400) this.beats.splice(0, 200);
    return out;
  }
}
