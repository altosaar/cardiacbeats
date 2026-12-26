// The heart, as the instrument sees it: which of four states its reading is
// in, its beats ahead of time, how deep they may move the sound, and its rate
// against the person's own resting rate. Pure module: times (ms) are passed in.
//
//   const heart = new Heart(new Reading());        // or new Simulated({bpm})
//   heart.source.sample(t, rppg, now)              // per camera frame (Reading)
//   heart.step(now, latencyMs)  → {beats, stopped} // per display frame
//   heart.status     → {phase, fill, left, bpm, depth, simulated}
//
// A beat: {t, n, period (s), bpm, depth 0..1, sure 0..1, first, mood −1 | 0 | 1}
// t is when it is to be heard, up to 400 ms ahead and the output's latency:
// a Bluetooth headphone needs its beats sent that much sooner.
//
// Phases: 'looking' (no face), 'reading' (no good window yet: no beats),
// 'beating', 'coasting' (beats from memory).
//
// SPDX-License-Identifier: GPL-3.0-only

import {Pipeline} from '../../../src/pipeline.js';
import {LENGTH} from '../../../src/window.js';
import {FS} from '../../../src/signal.js';
import {judge} from '../../../src/beats.js';
import {clamp, ramp, ease} from './filters.js';

const AHEAD_MS = 400;            // beats are given out this long before, and the output's latency
const LEAST_MS = 60;             // and never later than this, and that latency: the first one may come soon
const FACE_MS = 600;             // a face unseen this long is not there
const GOOD_MS = 2500;            // windows come once a second: two may fail
const GONE_MS = 15000;           // away this long: whoever comes back is read anew
export const FAINT = 1 / 3;      // the depth of a heart from memory
const DEPTH_STEP = 0.3;          // the share of the way to a new depth, per beat
const REST_MS = 30000;           // the resting rate is the median of this long
const MOOD = {on: 0.06, off: 0.03, beats: 3};  // faster or slower than at rest, by this share, for so many beats
const RATE_BEATS = 3;            // the mood's rate is the mean over about so many
const STEADY = 3;                // the length of a beat, for the sound, is the mean of so many predictions

// The beats' rate stays this near the rate of the last good window (the root
// allows 30 %). That rate is over ten seconds, so it trails by about five: a
// heart that gains 1 BPM a second still fits
const NEAR = 0.06;
const YOUNG_MS = 3000;           // a window's last beats, which what spoiled the next one may have spoiled already

// The real one: the root page's signal path (src/pipeline.js), but a window
// that fails the gate does not steer the beats. In the root its peaks count,
// with a third of the weight, and a few such windows in a row took a heart of
// 72 to 105: here that would be heard as excitement. So the beats go on at
// the last good rate until there is a good window again, and the last three
// seconds before the failure are taken back
export class Reading {
  constructor() { this.simulated = false; this.reset(); }

  reset() {
    this.pipe = new Pipeline({filter: {priorRange: NEAR}});
    const {beats} = this.pipe, {onWindow} = beats;
    let sound = null;            // up to when the windows were good
    beats.onWindow = w => {
      const gate = judge(w.model);
      if (gate.good) { sound = w.tEnd; return onWindow(w); }
      if (sound !== null) this.pipe.filter.replaceBeats('model', sound - YOUNG_MS, []);
      return {gate, peaks: []};
    };
    this.faceAt = this.goodAt = -Infinity;
    this.judged = null;
    this.bpm = null;             // the last good window's: steadier than the beats', which may sway by the beat
  }

  // ME-rPPG's answer to the frame captured at t; null: no face
  sample(t, rppg, now) {
    if (rppg !== null) this.faceAt = now;
    this.pipe.sample(t, rppg, now);
    const {last} = this.pipe;
    if (last && last !== this.judged) { this.judged = last; if (last.gate.good) [this.goodAt, this.bpm] = [now, last.model.bpm]; }
  }

  look(now) {
    if (this.faceAt > -Infinity && now - this.faceAt > GONE_MS) this.reset();
    const c = this.pipe.filter.state(now), n = this.pipe.win.t.length;
    return {face: now - this.faceAt < FACE_MS, solid: this.pipe.solid, good: now - this.goodAt < GOOD_MS,
      fill: n / LENGTH, left: (LENGTH - n) / FS, bpm: c.haveRate ? this.bpm : null, sigma: c.haveRate ? c.sigmaPhaseMs : 90};
  }

  beats(now, aheadMs) {
    const least = aheadMs - AHEAD_MS + LEAST_MS;
    Object.assign(this.pipe.filter.options, {lookaheadMs: aheadMs, minLeadMs: least});
    // The filter starts on the beat nearest to the least, which may be before
    // it: too late to be heard on time, so the next one is the first
    return this.pipe.advance(now).filter(k => k.tPlay >= now + least).map(k => ({t: k.tPlay, bpm: k.bpm}));
  }
}

// One made up, for the pointer and the tests; the page always says so.
// bpm 0: none is found. readS: how long the reading takes. good: false coasts
export class Simulated {
  constructor(options = {}) {
    this.simulated = true;
    this.reset();
    this.set({bpm: 72, readS: 0, good: true, face: true, ...options});
  }

  reset() { this.from = null; this.next = null; }
  set(options) { Object.assign(this, options); }

  look(now) {
    this.from ??= now;
    const fill = !this.bpm ? 0 : this.readS ? clamp((now - this.from) / 1000 / this.readS) : 1;
    return {face: this.face, solid: fill >= 1, good: this.good && this.face, fill, left: (1 - fill) * this.readS, bpm: this.bpm || null, sigma: 15};
  }

  beats(now, aheadMs) {
    if (!this.look(now).solid) return [];
    if (this.next === null || this.next < now) this.next = now + aheadMs - 10;
    if (this.next - now > aheadMs) return [];
    const t = this.next;
    this.next += 60000 / this.bpm;
    return [{t, bpm: this.bpm}];
  }
}

const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

export class Heart {
  constructor(source) { this.use(source); }

  use(source) { this.source = source; this.forget(); }

  forget() {
    this.n = 0;
    this.depth = 0;
    this.lengths = [];           // the last predictions
    this.rates = [];             // of the first REST_MS
    this.rest = null;            // the resting rate, once known
    this.firstAt = null;
    this.rate = null;            // over the last few beats
    this.mood = 0;
    this.away = 0;               // beats in a row that ask for another mood
    this.status = {phase: 'looking', fill: 0, left: 0, bpm: null, depth: 0, rest: null, mood: 0, simulated: this.source.simulated};
  }

  step(now, latencyMs = 0) {
    const look = this.source.look(now);
    let stopped = false;
    // Started over: the beats end
    if (this.n && !look.solid) { this.forget(); stopped = true; }
    const phase = look.solid ? look.good ? 'beating' : 'coasting' : look.face ? 'reading' : 'looking';
    const beats = look.solid ? this.source.beats(now, AHEAD_MS + latencyMs).map(b => this.beat(b, look)) : [];
    this.status = {phase, fill: clamp(look.fill), left: Math.max(0, look.left), bpm: look.solid ? look.bpm : null, face: look.face,
      sigma: look.sigma, depth: this.depth, rest: this.rest, mood: this.mood, simulated: this.source.simulated};
    return {beats, stopped};
  }

  beat({t, bpm}, look) {
    const first = this.n === 0;
    // As deep as the next beat is sure
    const want = look.good ? 1 - 0.4 * ramp(look.sigma, 25, 90) : FAINT;
    this.depth = first ? want : this.depth + DEPTH_STEP * (want - this.depth);
    this.firstAt ??= t;
    // One prediction alone is a few percent out, which the echo would sing as a wobble
    this.lengths = [...this.lengths, 60 / bpm].slice(-STEADY);
    const period = this.lengths.reduce((a, b) => a + b, 0) / this.lengths.length;
    this.rate = this.rate === null ? look.bpm : this.rate + (look.bpm - this.rate) / RATE_BEATS;
    if (this.rest === null) {
      if (look.good) this.rates.push(look.bpm);
      if (t - this.firstAt >= REST_MS && this.rates.length) this.rest = median(this.rates);
    } else if (look.good) {
      this.feel();
    }
    return {t, n: this.n++, period, bpm, depth: this.depth, sure: clamp((this.depth - FAINT) / (1 - FAINT)), first, mood: this.mood};
  }

  // Calm, as at rest, or quick
  feel() {
    const u = this.rate / this.rest - 1, held = this.mood && u * this.mood > MOOD.off;
    const want = held ? this.mood : Math.abs(u) > MOOD.on ? Math.sign(u) : 0;
    this.away = want === this.mood ? 0 : this.away + 1;
    if (this.away >= MOOD.beats) { this.mood = want; this.away = 0; }
  }
}

// The pulse wave as it is drawn: the shape so_pulse gives the sound (synth/
// heartsong.scd). u ms after a beat that is followed by the next in period s
const RISE_S = 0.035;
const sine = u => 0.5 - 0.5 * Math.cos(Math.PI * u);
export function artery(u, period) {
  const s = u / 1000, T = clamp(period, 0.3, 1.5);
  if (s < 0) return 0;
  if (s < RISE_S) return sine(s / RISE_S);
  const a = RISE_S + 0.3 * T, b = a + 0.1 * T, c = b + 0.45 * T;
  // Env's curve −2.5
  if (s < a) return 1 - 0.76 * (1 - Math.exp(-2.5 * (s - RISE_S) / (a - RISE_S))) / (1 - Math.exp(-2.5));
  if (s < b) return 0.24 + 0.06 * sine((s - a) / (b - a));
  return s < c ? 0.3 * (1 - sine((s - b) / (c - b))) : 0;
}

// The wave at any time, past or to come, for the drawing: the beats known,
// and on from the last one at its rate
export class Trace {
  constructor() { this.beats = []; }
  push(beat) { this.beats.push(beat); if (this.beats.length > 12) this.beats.shift(); }
  clear() { this.beats = []; }

  // The beat at or before t, and the next: {t, period, depth}
  around(t) {
    const b = this.beats;
    if (!b.length || t < b[0].t) return [null, b[0] ?? null];
    let i = b.length - 1;
    while (b[i].t > t) i--;
    if (i < b.length - 1) return [b[i], b[i + 1]];
    const k = Math.floor((t - b[i].t) / (1000 * b[i].period)), on = j => ({...b[i], t: b[i].t + 1000 * b[i].period * j});
    return [on(k), on(k + 1)];
  }

  at(t) {
    const [beat] = this.around(t);
    return beat ? beat.depth * artery(t - beat.t, beat.period) : 0;
  }
}
