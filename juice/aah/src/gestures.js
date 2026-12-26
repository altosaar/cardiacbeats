// From a face, frame by frame, to a singer: what is sung, on which rung,
// and what has just happened. Pure module: times are passed in.
//
//   const singer = new Singer();
//   const events = singer.push(tMs, {scores, matrix});    // null scores: no face
//   singer.state                                          // continuous values
//
// scores are the face landmarker's blendshapes (0..1), matrix its facial
// transformation matrix (16 numbers, column by column).
//
// Events, in the order they are to be answered:
//   {type: 'face'}                       a face is there, for the first time or again
//   {type: 'open', velocity 0..1}        the mouth passes the "on" level
//   {type: 'step', from, to, sung}       the head has reached another rung
//   {type: 'choir', on}                  the eyebrows went up, or down again
//   {type: 'bloom'}, {type: 'bell', n}   a note held for 2 s; each second after it (n from 1)
//   {type: 'wilt'}                       the held note is over
//   {type: 'close', lost}                the mouth shuts, or its face is gone
//
// SPDX-License-Identifier: GPL-3.0-only

import {OneEuro, clamp, ramp, ease} from './filters.js';

export const RUNGS = 7, HOME = 2;            // the head's rest is on the third rung, E4
export const STEP_DEG = 4;                   // 28° in all, ±14° about the ladder's middle
const RUNG_HYST = 0.25;                      // rungs past the boundary, either way
export const MOUTH = {on: 0.12, off: 0.08, full: 0.6, zero: 0.06};   // jawOpen above rest
const JAW_REST_MAX = 0.12;                   // a mouth resting wider than this is not at rest
const VELOCITY = [0.4, 6];                   // jawOpen per second: the softest and the hardest "h"
const VELOCITY_MS = 100;
const ROUND = [0.18, 0.6], SPREAD = [0.12, 0.55];   // above rest: where a shape starts and is full
const BROW = {on: 0.4, off: 0.25};
const BROW_FREE = 0.1;                       // a resting score up to this is not taken off
const BLINK = 0.45;                          // lids this far shut drag the brow's score along
const TILT_DEG = [3, 20], TURN_DEG = 25, PAN_MAX = 0.4;
const LEARN_S = 1, FOLLOW_S = 20;            // the resting pose: learned, then followed while shut
const HOLD_MS = 2000, BELL_MS = 1000;
const LOST_MS = 200;                         // a face may be missed this long and the note holds
const STALL_MS = 700;                        // frames may stop this long: a busy computer, not a lost face
const FORGET_MS = 3000;                      // away for longer: whoever returns rests anew

const DEG = 180 / Math.PI;

// Head angles in degrees. The matrix takes the face (x to its picture's
// right, y up, z out of the nose) to the camera's space. pitch: up is
// positive; yaw: towards the right of the unmirrored picture; roll:
// counterclockwise in it
export function headAngles(m) {
  return {pitch: DEG * Math.asin(clamp(m[9], -1, 1)), yaw: DEG * Math.atan2(m[8], m[10]), roll: DEG * Math.atan2(m[1], m[5])};
}

const mean = (a = 0, b = 0) => (a + b) / 2;
const roundness = s => Math.max(s.mouthPucker ?? 0, s.mouthFunnel ?? 0);
const spreadness = s => Math.max(mean(s.mouthSmileLeft, s.mouthSmileRight), mean(s.mouthStretchLeft, s.mouthStretchRight));

// Some faces rest with a high score (a smile, say, at 0.7): what is above
// the rest, stretched to reach 1 all the same
const above = (v, rest) => { const r = clamp(rest, 0, 0.8); return clamp((v - r) / (1 - r)); };

const SILENT = {seen: false, singing: false, open: 0, near: 0, vowel: 0, choir: false, vib: 0, pan: 0, blooming: false, heldS: 0};

export class Singer {
  // rest: a resting pose that is known and stays (the pointer's face)
  constructor({rest = null} = {}) {
    this.fixed = rest && {pitch: 0, yaw: 0, roll: 0, round: 0, spread: 0, brow: 0, ...rest};
    this.filters = {
      jaw: new OneEuro({minCutoff: 3, beta: 3}),
      vowel: new OneEuro({minCutoff: 1.5, beta: 0.8}),
      pitch: new OneEuro({minCutoff: 1.5, beta: 0.12}),
      yaw: new OneEuro({minCutoff: 1, beta: 0.05}),
      roll: new OneEuro({minCutoff: 1, beta: 0.05}),
    };
    this.rest = null;
    this.forget();
    this.state = {...SILENT, rung: HOME, place: HOME, jaw: 0, pitch: 0, yaw: 0, roll: 0, brow: 0};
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
    if (!sample?.scores || !sample.matrix) return this.tick(t, LOST_MS);
    const s = this.state, out = [], S = sample.scores, angles = headAngles(sample.matrix);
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
    this.learn(dt, S, angles);
    this.mouth(t, S, out);
    this.head(t, angles, out);
    this.brows(S, out);
    this.hold(t, out);
    return out;
  }

  // Without frames (or, from push, without a face in them): after a moment
  // the note is let go. Call at any rate
  tick(t, patience = STALL_MS) {
    const s = this.state, out = [];
    if (!s.seen || t - this.seenAt < patience) return out;
    this.wilt(out);
    if (s.singing) out.push({type: 'close', lost: true});
    if (s.choir) out.push({type: 'choir', on: false});
    Object.assign(s, SILENT);
    return out;
  }

  // The resting pose: the mean of the first second, then followed slowly
  // while the mouth is shut
  learn(dt, S, angles) {
    const now = {...angles, round: roundness(S), spread: spreadness(S), brow: S.browInnerUp ?? 0};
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
      // The voice starts from where the mouth is, not from where the filter was
      f.jaw.reset(raw, t / 1000);
      f.vowel.reset(vowel, t / 1000);
      out.push({type: 'open', velocity: ramp(v, ...VELOCITY)});
    } else if (s.singing && raw < MOUTH.off) {
      this.wilt(out);
      s.singing = false;
      out.push({type: 'close', lost: false});
    }
    s.open = ramp(f.jaw.push(t / 1000, raw), MOUTH.zero, MOUTH.full);
    s.vowel = f.vowel.push(t / 1000, vowel);
  }

  head(t, angles, out) {
    const s = this.state, f = this.filters;
    s.pitch = f.pitch.push(t / 1000, angles.pitch) - this.rest.pitch;
    s.yaw = f.yaw.push(t / 1000, angles.yaw) - this.rest.yaw;
    s.roll = f.roll.push(t / 1000, angles.roll) - this.rest.roll;
    s.vib = ramp(Math.abs(s.roll), ...TILT_DEG);
    // In the mirror: turned to the picture's right is to the screen's left
    s.pan = -PAN_MAX * clamp(s.yaw / TURN_DEG, -1, 1);
    s.place = clamp(HOME + s.pitch / STEP_DEG, -0.49, RUNGS - 0.51);
    if (this.learned < LEARN_S || Math.abs(s.place - s.rung) <= 0.5 + RUNG_HYST) {
      // The ends have no rung beyond them, and the first second none at all
      if (this.learned < LEARN_S) s.place = s.rung;
      return;
    }
    const from = s.rung, to = Math.round(s.place);
    s.rung = to;
    this.wilt(out);
    this.since = t;
    out.push({type: 'step', from, to, sung: s.singing});
  }

  brows(S, out) {
    const s = this.state;
    s.brow = above(S.browInnerUp ?? 0, this.rest.brow - BROW_FREE);
    const blink = Math.max(S.eyeBlinkLeft ?? 0, S.eyeBlinkRight ?? 0) > BLINK;
    if (!s.choir && !blink && this.learned >= LEARN_S && s.brow > BROW.on) out.push({type: 'choir', on: s.choir = true});
    else if (s.choir && s.brow < BROW.off) out.push({type: 'choir', on: s.choir = false});
  }

  // A note held on one rung
  hold(t, out) {
    const s = this.state;
    if (!s.singing) { s.heldS = 0; return; }
    const held = t - this.since;
    s.heldS = held / 1000;
    if (!s.blooming && held >= HOLD_MS) {
      s.blooming = true;
      this.bells = 0;
      out.push({type: 'bloom'});
    } else if (s.blooming && held >= HOLD_MS + BELL_MS * (this.bells + 1)) {
      out.push({type: 'bell', n: ++this.bells});
    }
  }

  wilt(out) {
    if (this.state.blooming) out.push({type: 'wilt'});
    this.state.blooming = false;
  }
}
