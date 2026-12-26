// Where the beats come from, and which of the four states the heart is in.
//   CameraPulse  ME-rPPG's output per frame through the root's pipeline.js,
//                the same windows, gate and beat filter, with guards around
//                them (SteadyPipeline)
//   SimPulse     a made-up one, for the pointer and the tests; the page then
//                says SIMULATED PULSE
// Both: advance(now) → beats to commit {t, bpm, sure, good};
// read(now) → {state, fill, seconds, bpm, sure, weak, simulated}
//   state  looking | reading | beating | coasting
//   fill   0..1 of the 10 s window; weak: it is full, but shows no pulse
// Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {Pipeline} from '../../../src/pipeline.js';
import {LENGTH} from '../../../src/window.js';
import {FS, analyse} from '../../../src/signal.js';
import {judge} from '../../../src/beats.js';

const STALE_MS = 2500;             // a window older than this is not "now" (one comes every second)
const HOLD_MS = 1500;              // one failed window is not yet coasting
const FACE_MS = 600;
const ramp = (v, from, to) => Math.min(1, Math.max(0, (v - from) / (to - from)));

// The root's pipeline lets windows that fail the gate steer the beat, and
// the beat's rate stray 30 % from the measured one: on the synthetic face at
// 72 a minute it ran to 107. Here
//   - a failed window is only noted; the beat goes on from memory
//   - the rate keeps within 4 % of the median of the last five good windows',
//     and changes more slowly from beat to beat (STEADY)
//   - a first beat too near to be sent in time is left to the next one: the
//     filter's own may come half a beat before its minLeadMs
//   - beats are committed the output's latency earlier
// Chosen on three recordings of ME-rPPG's output; a softer phase gain gave
// evener beats, but further from the pulse
const AHEAD_MS = 400, LEAD_MS = 200, WINDOWS = 5;
const STEADY = {priorRange: 0.04, driftMs: 2, slopeMs: 0.2, slopeSdMs: 1, minLeadMs: LEAD_MS, lookaheadMs: AHEAD_MS};
class SteadyPipeline extends Pipeline {
  #latency = 0;
  #begun = false;

  constructor(options = {}) {
    super({...options, filter: {...STEADY, ...options.filter}});
    const rates = [], setRate = this.filter.setRate;
    this.filter.setRate = (bpm, sd) => {
      rates.push(bpm);
      if (rates.length > WINDOWS) rates.shift();
      setRate([...rates].sort((a, b) => a - b)[rates.length >> 1], sd);
    };
  }

  update() {
    const model = analyse(this.win.modelSignal()), gate = judge(model);
    if (gate.good) super.update();
    else this.last = {model, gate, tEnd: this.win.t.at(-1)};
  }

  advance(now) {
    const ticks = super.advance(now).filter(k => this.#begun || k.tPlay - now >= LEAD_MS + this.#latency);
    this.#begun ||= ticks.length > 0;
    return ticks;
  }

  // The output's latency, in ms: 170 to 300 on Bluetooth
  set latency(ms) {
    this.#latency = ms;
    Object.assign(this.filter.options, {lookaheadMs: AHEAD_MS + ms, minLeadMs: LEAD_MS + ms});
  }
}

export class CameraPulse {
  constructor(options) {
    this.pipe = new SteadyPipeline(options);
    this.sure = 0;
    this.goodAt = this.faceAt = -Infinity;
    this.windows = {good: 0, all: 0};
  }

  set latency(ms) { this.pipe.latency = ms; }

  // ME-rPPG's output for the frame captured at t, or null: no face
  sample(t, rppg, now) {
    const before = this.pipe.last, restarted = this.pipe.sample(t, rppg, now);
    if (rppg !== null) this.faceAt = now;
    if (this.pipe.last !== before) { this.windows.all++; this.windows.good += this.pipe.last.gate.good; }
    return restarted;
  }

  #good(now) {
    const {last, face} = this.pipe;
    return !!(face && last?.gate.good && now - last.tEnd < STALE_MS);
  }

  advance(now) {
    const good = this.#good(now);
    if (good) this.goodAt = now;
    return this.pipe.advance(now).map(tick => {
      // As the root: the filter's own doubt about the next beat, and less without a good window
      const c = this.pipe.filter.state(now);
      this.sure += 0.35 * ((good ? 1 : 0.35) * (1 - 0.7 * ramp(c.sigmaPhaseMs, 25, 90)) - this.sure);
      return {t: tick.tPlay, bpm: tick.bpm, sure: this.sure, good};
    });
  }

  read(now) {
    const {pipe} = this, n = pipe.win.t.length, face = now - this.faceAt < FACE_MS, c = pipe.filter.state(now);
    const state = pipe.solid ? (now - this.goodAt < HOLD_MS ? 'beating' : 'coasting') : face ? 'reading' : 'looking';
    return {state, face, fill: Math.min(1, n / LENGTH), seconds: Math.max(0, Math.ceil((LENGTH - n) / FS)),
      bpm: pipe.solid && c.haveRate ? c.bpm : null, sure: this.sure, weak: face && pipe.win.full && !(pipe.last?.gate.good), simulated: false};
  }
}

export class SimPulse {
  // bpm: null for no beats yet; state: what to claim to be; read: seconds
  // spent "reading" before the first beat
  constructor({bpm = 72, read = 0, ...rest} = {}, now = 0) {
    Object.assign(this, {bpm, state: null, fill: null, sure: 0.9, next: null, from: now, readMs: 1000 * read, latency: 0}, rest);
  }

  set(o) { Object.assign(this, o); if (!this.bpm) this.next = null; }

  advance(now) {
    const out = [];
    if (!this.bpm || now < this.from + this.readMs || this.state === 'looking' || this.state === 'reading') return out;
    this.next ??= now + LEAD_MS + 100 + this.latency;
    while (this.next <= now + AHEAD_MS + this.latency) {
      if (this.next > now) out.push({t: this.next, bpm: this.bpm, sure: this.state === 'coasting' ? 0.3 : this.sure, good: this.state !== 'coasting'});
      this.next += 60000 / this.bpm;
    }
    return out;
  }

  read(now) {
    const u = this.readMs ? Math.min(1, (now - this.from) / this.readMs) : 1;
    const state = this.state ?? (u < 1 || !this.bpm ? 'reading' : 'beating'), on = state === 'beating' || state === 'coasting';
    return {state, face: state !== 'looking' && state !== 'coasting', fill: this.fill ?? (on ? 1 : state === 'looking' ? 0 : u),
      seconds: Math.ceil((1 - u) * this.readMs / 1000), bpm: on ? this.bpm : null, sure: state === 'coasting' ? 0.3 : this.sure, weak: false, simulated: true};
  }
}
