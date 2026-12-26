// The pointer (mouse, pen or touch) plays the made-up face of puppet.js:
// y is the head's pitch (the rung at the pointer's height), x the vowel,
// the button opens the mouth, the wheel or the pressure says how wide;
// shift raises the eyebrows, the left and right arrows tilt the head.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp, ease} from './filters.js';
import {HOME, STEP_DEG} from './gestures.js';

const OPEN_TAU_S = 0.025, HEAD_TAU_S = 0.05;
const TILT = 20;

export class Pointer {
  // placeAt(y): the rung at a height on the stage; ignore(target): not for playing
  constructor(stage, placeAt, ignore = () => false) {
    this.want = {jaw: 0, pitch: 0, roll: 0, vowel: 0, brow: 0};
    this.pose = {...this.want};
    this.width = 0.5;            // how wide a press opens the mouth
    this.down = false;
    this.t = null;
    const move = e => {
      const r = stage.getBoundingClientRect(), x = 2 * (e.clientX - r.left) / r.width - 1;
      this.want.vowel = Math.sign(x) * clamp((Math.abs(x) - 0.12) / 0.6);
      this.want.pitch = clamp((placeAt(e.clientY - r.top) - HOME) * STEP_DEG, -12, 20);
      if (e.pointerType === 'pen' && e.pressure > 0) this.width = 0.15 + 0.6 * e.pressure;
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerdown', e => {
      if (ignore(e.target)) return;
      move(e);
      this.down = true;
      stage.setPointerCapture?.(e.pointerId);
    });
    const up = () => { this.down = false; };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, up);
    window.addEventListener('blur', () => { up(); this.want.brow = this.want.roll = 0; });
    stage.addEventListener('wheel', e => {
      e.preventDefault();
      this.width = clamp(this.width - 0.0012 * e.deltaY, 0.15, 0.8);
    }, {passive: false});
    const key = on => e => {
      if (e.key === 'Shift') this.want.brow = on ? 0.8 : 0;
      if (e.key === 'ArrowLeft') this.want.roll = on ? TILT : 0;
      if (e.key === 'ArrowRight') this.want.roll = on ? -TILT : 0;
    };
    window.addEventListener('keydown', key(true));
    window.addEventListener('keyup', key(false));
  }

  // The pose at t (ms), for puppet()
  at(t) {
    const dt = this.t === null ? 0 : (t - this.t) / 1000, p = this.pose;
    this.t = t;
    this.want.jaw = this.down ? this.width : 0;
    for (const k of Object.keys(p)) p[k] += (this.want[k] - p[k]) * ease(dt, k === 'pitch' || k === 'roll' ? HEAD_TAU_S : OPEN_TAU_S);
    const v = p.vowel;
    return {jaw: p.jaw, pitch: p.pitch, roll: p.roll, brow: p.brow, pucker: v < 0 ? 0.18 - 0.42 * v : 0, smile: v > 0 ? 0.12 + 0.43 * v : 0};
  }
}
