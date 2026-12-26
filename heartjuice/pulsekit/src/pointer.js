// A face without a camera (?input=pointer): keys, the mouse and touch move
// a drawn face, whose scores go through the same FaceKit as the camera's.
// Pure; main.js listens to the events and draws.
//
// The face has a clock of its own. A key press runs the movement's frames
// through at once, as fast as they are computed, so the drum sounds on the
// key and not 100 ms later, when a real eyebrow would be up.
//
// SPDX-License-Identifier: GPL-3.0-only

import {DRUM, clamp} from './gestures.js';

export const KEYS = {f: 'tom', j: 'snare', h: 'hat', g: 'openhat', k: 'clap', l: 'rim'};
const SCORE = {tom: ['jawOpen'], snare: ['browInnerUp', 'browOuterUpLeft', 'browOuterUpRight'], hat: ['eyeBlinkLeft', 'eyeBlinkRight'],
  openhat: ['eyeBlinkLeft'], clap: ['mouthSmileLeft', 'mouthSmileRight'], rim: ['mouthPucker']};
const TOP = {tom: 0.8, snare: 0.9, hat: 0.95, openhat: 0.95, clap: 0.9, rim: 0.9};
const FRAME_MS = 1000 / 30, MAX_FRAMES = 14, SPREAD = 0.22;
const SHORT_MS = 70, LONG_MS = 200;    // how long the last tap was held: short is hard
const YAW_DEG = 16, FACE_H = 0.42;
const REST = 0.03;
const JAW_PER_MS = 0.0019;       // under the tom's 2.5 a second

export class VirtualFace {
  constructor(random = Math.random) {
    this.random = random;
    this.t = 0;
    this.scores = {jawOpen: REST, browInnerUp: REST, browOuterUpLeft: REST, browOuterUpRight: REST, eyeBlinkLeft: REST, eyeBlinkRight: REST,
      mouthSmileLeft: REST, mouthSmileRight: REST, mouthPucker: REST};
    this.jaw = REST;
    this.held = new Map();       // drum → when it was pressed
    this.accent = 0;             // from the last tap's length
    this.yaw = 0;                // −1..1
    this.open = 0;               // 0..1: the mouth held open (the space bar, the wheel), slower than a pop
  }

  // One frame, dt ms after the last
  frame(dt = FRAME_MS) {
    this.t += dt;
    this.jaw += Math.max(-dt * JAW_PER_MS, Math.min(dt * JAW_PER_MS, REST + 0.75 * this.open - this.jaw));
    const scores = {...this.scores, jawOpen: Math.max(this.scores.jawOpen, this.jaw)};
    return {t: this.t, scores, yaw: YAW_DEG * this.yaw, frame: {w: 4, h: 3}, points: facePoints(0.5, 0.42, FACE_H, YAW_DEG * this.yaw, scores)};
  }

  // A drum's movement, run through `push` (FaceKit's, by way of the page) frame by frame until it has sounded
  press(drum, now, push) {
    if (this.held.has(drum)) return;
    this.held.set(drum, now);
    const v = clamp(0.5 + this.accent + SPREAD * (2 * this.random() - 1)), [from, to] = DRUM[drum].v;
    const step = (from + v * (to - from)) * FRAME_MS / 1000 * (1 - REST);
    for (let i = 0; i < MAX_FRAMES; i++) {
      for (const k of SCORE[drum]) this.scores[k] = Math.min(TOP[drum], this.scores[k] + step);
      if (push(this.frame())) return;
    }
  }

  release(drum, now, push) {
    if (!this.held.has(drum)) return;
    const long = now - this.held.get(drum);
    this.accent = 0.2 * (1 - 2 * clamp((long - SHORT_MS) / (LONG_MS - SHORT_MS)));
    this.held.delete(drum);
    for (const k of SCORE[drum]) this.scores[k] = REST;
    push(this.frame());
  }
}

// Where a face's points are, in a 4:3 frame (normalized, not mirrored):
// centre, height as a share of the frame's, turn in degrees (+ right on
// the mirrored picture)
export function facePoints(cx, cy, h, yaw = 0, scores = {}) {
  const a = 3 / 4, turn = -Math.sin(yaw * Math.PI / 180) * 0.16, squash = Math.cos(yaw * Math.PI / 180);
  const at = (x, y) => ({x: cx + (x * squash + turn) * h * a, y: cy + y * h});
  const {jawOpen = 0, browInnerUp = 0, mouthPucker = 0, mouthSmileLeft = 0} = scores;
  const up = 0.06 * browInnerUp;
  return {mouth: at(0, 0.27 + 0.05 * jawOpen), eyes: {left: at(0.17, -0.1), right: at(-0.17, -0.1)},
    brows: {left: at(0.18, -0.22 - up), right: at(-0.18, -0.22 - up)}, cheeks: {left: at(0.23, 0.12), right: at(-0.23, 0.12)},
    mouthW: h * (0.27 - 0.13 * mouthPucker + 0.09 * mouthSmileLeft), mouthH: h * 0.2 * jawOpen, faceW: 0.74 * h * squash};
}
