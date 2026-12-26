// From a face and a hand, frame by frame, to a singer: what is sung, on which
// rung, and what has just happened. Pure module: times are passed in.
//
//   const singer = new Singer();
//   singer.push(tMs, {scores, x})       // the face; null: none
//   singer.hand(tMs, {x, y})            // the index fingertip; null: none
//   singer.beat(tMs)                    // the heart has beaten
//   singer.tick(tMs)                    // time has passed
//   singer.state                        // continuous values
//
// The first four return events. scores are the face landmarker's blendshapes
// (0..1); x and y are shares of the stage as seen in the mirror, from its top
// left: the mouth's for a face, the fingertip's for a hand.
//
// Events, in the order they are to be answered:
//   {type: 'face'}                       a face is there, for the first time or again
//   {type: 'hand', side}                 a hand has come up to the ladder on this side
//   {type: 'open', velocity 0..1}        the mouth passes the "on" level
//   {type: 'step', from, to, sung}       the finger has reached another rung
//   {type: 'choir', on}                  the eyebrows went up, or down again
//   {type: 'bloom'}, {type: 'bell', n}   a note held for 4 beats; each beat after it (n from 1)
//   {type: 'wilt'}                       the held note is over
//   {type: 'close', lost}                the mouth shuts, or its face is gone
//
// SPDX-License-Identifier: GPL-3.0-only

import {OneEuro, clamp, ramp, ease} from './filters.js';

export const RUNGS = 7, HOME = 2;            // E4 until a hand says otherwise
export const LADDER = {top: 0.2, bottom: 0.76};   // of the stage's height: the highest and the lowest rung
const OUTER = 1 / 3, OUTER_HYST = 0.03;      // the ladder's side of the stage, and a little more once there
const HAND_ON_MS = 60;                       // a hand must stay this long before it steps
const HAND_LOST_MS = 250;
const FALL = 1.2;                            // stage heights per second: a hand that drops is leaving, not playing
const RUNG_HYST = 0.25;                      // rungs past the boundary, either way
export const MOUTH = {on: 0.12, off: 0.08, full: 0.6, zero: 0.06};   // jawOpen above rest
const JAW_REST_MAX = 0.12;                   // a mouth resting wider than this is not at rest
const VELOCITY = [0.4, 6];                   // jawOpen per second: the softest and the hardest "h"
const VELOCITY_MS = 100;
const ROUND = [0.18, 0.6], SPREAD = [0.12, 0.55];   // above rest: where a shape starts and is full
const BROW = {on: 0.4, off: 0.25};
const BROW_FREE = 0.1;                       // a resting score up to this is not taken off
const BLINK = 0.45;                          // lids this far shut drag the brow's score along
const PAN_MAX = 0.4;
const LEARN_S = 1, FOLLOW_S = 20;            // the resting pose: learned, then followed while shut
export const HOLD_BEATS = 4;
const LOST_MS = 200;                         // a face may be missed this long and the note holds
const STALL_MS = 700;                        // frames may stop this long: a busy computer, not a lost face
const FORGET_MS = 3000;                      // away for longer: whoever returns rests anew

const mean = (a = 0, b = 0) => (a + b) / 2;
const roundness = s => Math.max(s.mouthPucker ?? 0, s.mouthFunnel ?? 0);
const spreadness = s => Math.max(mean(s.mouthSmileLeft, s.mouthSmileRight), mean(s.mouthStretchLeft, s.mouthStretchRight));

// Some faces rest with a high score (a smile, say, at 0.7): what is above
// the rest, stretched to reach 1 all the same
const above = (v, rest) => { const r = clamp(rest, 0, 0.8); return clamp((v - r) / (1 - r)); };

const SILENT = {seen: false, singing: false, open: 0, near: 0, vowel: 0, choir: false, blooming: false, held: 0};

export class Singer {
  // rest: a resting pose that is known and stays (the pointer's face)
  constructor({rest = null} = {}) {
    this.fixed = rest && {round: 0, spread: 0, brow: 0, ...rest};
    this.filters = {
      jaw: new OneEuro({minCutoff: 3, beta: 3}),
      vowel: new OneEuro({minCutoff: 1.5, beta: 0.8}),
      pan: new OneEuro({minCutoff: 1, beta: 0.5}),
    };
    this.finger = new OneEuro({minCutoff: 2, beta: 14});
    this.handAt = this.handFrom = null;      // the last frame with a hand at the ladder, and the first
    this.rest = null;
    this.forget();
    this.state = {...SILENT, rung: HOME, place: HOME, jaw: 0, brow: 0, pan: 0, hand: false, side: 1};
  }

  forget() {
    this.rest = this.fixed ? {...this.fixed} : null;
    this.jawRest = null;
    this.learned = this.fixed ? LEARN_S : 0;
    this.seenAt = null;          // the last frame with a face
    this.armed = false;          // seen shut since the face came: only then may it open
    this.trail = [];             // [t, jawOpen] of the last frames
  }

  push(t, sample) {
    if (!sample?.scores) return this.tick(t, LOST_MS);
    const s = this.state, out = [], S = sample.scores;
    if (this.seenAt !== null && t - this.seenAt > FORGET_MS) this.forget();
    if (!s.seen) {
      s.seen = true;
      this.armed = false;
      this.trail = [];
      Object.values(this.filters).forEach(f => f.reset());
      out.push({type: 'face'});
    }
    const dt = this.seenAt === null ? 0 : clamp((t - this.seenAt) / 1000, 0, 0.2);
    this.seenAt = t;
    this.learn(dt, S);
    this.mouth(t, S, out);
    this.brows(S, out);
    // The voice comes from where the face is
    s.pan = this.filters.pan.push(t / 1000, PAN_MAX * clamp(2 * ((sample.x ?? 0.5) - 0.5), -1, 1));
    return out;
  }

  // Without frames (or, from push, without a face in them): after a moment
  // the note is let go. Call at any rate
  tick(t, patience = STALL_MS) {
    const s = this.state, out = [];
    if (s.hand && t - this.handAt > STALL_MS) this.drop();
    if (!s.seen || t - this.seenAt < patience) return out;
    this.wilt(out);
    if (s.singing) out.push({type: 'close', lost: true});
    if (s.choir) out.push({type: 'choir', on: false});
    Object.assign(s, SILENT);
    return out;
  }

  // The resting pose: the mean of the first second, then followed slowly
  // while the mouth is shut
  learn(dt, S) {
    const now = {round: roundness(S), spread: spreadness(S), brow: S.browInnerUp ?? 0};
    const jaw = S.jawOpen ?? 0;
    // The jaw's rest is the low side of what it does when shut
    this.jawRest ??= Math.min(jaw, JAW_REST_MAX);
    if (jaw < this.jawRest) this.jawRest += (jaw - this.jawRest) * ease(dt, 0.15);
    else if (!this.state.singing && jaw - this.jawRest < MOUTH.off) this.jawRest = Math.min(JAW_REST_MAX, this.jawRest + (jaw - this.jawRest) * ease(dt, FOLLOW_S));
    if (this.fixed) return;
    this.rest ??= {...now};
    const learning = this.learned < LEARN_S;
    this.learned += dt;
    if (!learning && this.state.singing) return;
    const a = learning ? dt / Math.max(1e-6, this.learned) : ease(dt, FOLLOW_S);
    for (const k of Object.keys(now)) if (k !== 'brow' || !this.state.choir) this.rest[k] += (now[k] - this.rest[k]) * a;
  }

  mouth(t, S, out) {
    const s = this.state, raw = (S.jawOpen ?? 0) - this.jawRest, f = this.filters;
    this.trail.push([t, raw]);
    while (this.trail.length > 2 && t - this.trail[0][0] > VELOCITY_MS) this.trail.shift();
    if (raw < MOUTH.off) this.armed = true;
    s.jaw = raw;
    s.near = clamp(raw / MOUTH.on);
    const vowel = ramp(above(spreadness(S), this.rest.spread), ...SPREAD) - ramp(above(roundness(S), this.rest.round), ...ROUND);
    if (!s.singing && this.armed && raw >= MOUTH.on) {
      // The steepest rise of the last frames
      let v = 0;
      for (let i = 1; i < this.trail.length; i++) v = Math.max(v, 1000 * (this.trail[i][1] - this.trail[i - 1][1]) / Math.max(1, this.trail[i][0] - this.trail[i - 1][0]));
      s.singing = true;
      this.since = t;
      s.held = 0;
      // The voice starts from where the mouth is, not from where the filter was
      f.jaw.reset(raw, t / 1000);
      f.vowel.reset(vowel, t / 1000);
      out.push({type: 'open', velocity: ramp(v, ...VELOCITY)});
    } else if (s.singing && raw < MOUTH.off) {
      this.wilt(out);
      s.singing = false;
      s.held = 0;
      out.push({type: 'close', lost: false});
    }
    s.open = ramp(f.jaw.push(t / 1000, raw), MOUTH.zero, MOUTH.full);
    s.vowel = f.vowel.push(t / 1000, vowel);
  }

  // The ladder: the height of a fingertip at the side of the picture. Without
  // one the note stays. A hand that falls fast steps on nothing until it
  // slows down, so taking it away leaves the note where it was
  hand(t, tip) {
    const s = this.state, out = [];
    const side = !tip ? 0 : tip.x < OUTER + (s.hand && s.side < 0 ? OUTER_HYST : 0) ? -1 : tip.x > 1 - OUTER - (s.hand && s.side > 0 ? OUTER_HYST : 0) ? 1 : 0;
    if (!side || (s.hand && side !== s.side)) {
      if (s.hand && (side || t - this.handAt > HAND_LOST_MS)) this.drop();
      if (!side) return out;
    }
    if (!s.hand) {
      this.handFrom = t;
      this.finger.reset();
      s.hand = true;
      s.side = side;
      this.y = null;
      out.push({type: 'hand', side});
    }
    const fall = this.y === null ? 0 : 1000 * (tip.y - this.y) / Math.max(1, t - this.handAt);
    this.y = tip.y;
    this.handAt = t;
    s.place = clamp((RUNGS - 1) * (LADDER.bottom - this.finger.push(t / 1000, tip.y)) / (LADDER.bottom - LADDER.top), -0.49, RUNGS - 0.51);
    if (t - this.handFrom < HAND_ON_MS || fall > FALL || Math.abs(s.place - s.rung) <= 0.5 + RUNG_HYST) return out;
    const from = s.rung, to = Math.round(s.place);
    s.rung = to;
    this.wilt(out);
    this.since = t;
    s.held = 0;
    out.push({type: 'step', from, to, sung: s.singing});
    return out;
  }

  drop() {
    this.state.hand = false;
    this.state.place = this.state.rung;
  }

  brows(S, out) {
    const s = this.state;
    s.brow = above(S.browInnerUp ?? 0, this.rest.brow - BROW_FREE);
    const blink = Math.max(S.eyeBlinkLeft ?? 0, S.eyeBlinkRight ?? 0) > BLINK;
    if (!s.choir && !blink && this.learned >= LEARN_S && s.brow > BROW.on) out.push({type: 'choir', on: s.choir = true});
    else if (s.choir && s.brow < BROW.off) out.push({type: 'choir', on: s.choir = false});
  }

  // The heart beats at t: a note held on one rung since before it is a beat older
  beat(t) {
    const s = this.state, out = [];
    if (!s.singing || t <= this.since) return out;
    s.held++;
    if (s.held === HOLD_BEATS) {
      s.blooming = true;
      out.push({type: 'bloom'});
    } else if (s.blooming) {
      out.push({type: 'bell', n: s.held - HOLD_BEATS});
    }
    return out;
  }

  wilt(out) {
    if (this.state.blooming) out.push({type: 'wilt'});
    this.state.blooming = false;
  }
}
