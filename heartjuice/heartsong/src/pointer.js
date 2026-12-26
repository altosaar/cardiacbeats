// The pointer (mouse, pen or touch) plays the made-up face and hand of
// puppet.js: its height is the fingertip's, x the vowel, the button opens the
// mouth, the wheel or the pressure says how wide; shift raises the eyebrows,
// the up and down arrows change the simulated heart's rate.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp, ease} from './filters.js';

const OPEN_TAU_S = 0.025, HAND_TAU_S = 0.03;

export class Pointer {
  // ignore(target): not for playing; rate(d): the heart, faster or slower by d BPM
  constructor(stage, {ignore = () => false, rate = () => {}} = {}) {
    this.want = {jaw: 0, y: 0.57, vowel: 0, brow: 0};
    this.pose = {...this.want};
    this.width = 0.5;            // how wide a press opens the mouth
    this.down = this.moved = false;
    this.t = null;
    const move = e => {
      const r = stage.getBoundingClientRect(), x = 2 * (e.clientX - r.left) / r.width - 1;
      this.moved = true;
      this.want.vowel = Math.sign(x) * clamp((Math.abs(x) - 0.12) / 0.6);
      this.want.y = (e.clientY - r.top) / r.height;
      if (e.pointerType === 'pen' && e.pressure > 0) this.width = 0.15 + 0.6 * e.pressure;
    };
    stage.addEventListener('pointermove', e => { if (!ignore(e.target)) move(e); });
    stage.addEventListener('pointerdown', e => {
      if (ignore(e.target)) return;
      move(e);
      this.down = true;
      stage.setPointerCapture?.(e.pointerId);
    });
    const up = () => { this.down = false; };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, up);
    window.addEventListener('blur', () => { up(); this.want.brow = 0; });
    stage.addEventListener('wheel', e => {
      e.preventDefault();
      this.width = clamp(this.width - 0.0012 * e.deltaY, 0.15, 0.8);
    }, {passive: false});
    window.addEventListener('keydown', e => {
      if (e.key === 'Shift') this.want.brow = 0.8;
      if (e.key === 'ArrowUp') rate(3);
      if (e.key === 'ArrowDown') rate(-3);
    });
    window.addEventListener('keyup', e => { if (e.key === 'Shift') this.want.brow = 0; });
  }

  // The pose at t (ms) for puppet(), and the fingertip's height on the stage
  // (null until the pointer has moved)
  at(t) {
    const dt = this.t === null ? 0 : (t - this.t) / 1000, p = this.pose;
    this.t = t;
    this.want.jaw = this.down ? this.width : 0;
    for (const k of Object.keys(p)) p[k] += (this.want[k] - p[k]) * ease(dt, k === 'y' ? HAND_TAU_S : OPEN_TAU_S);
    const v = p.vowel;
    return {jaw: p.jaw, brow: p.brow, pucker: v < 0 ? 0.18 - 0.42 * v : 0, smile: v > 0 ? 0.12 + 0.43 * v : 0, y: this.moved ? p.y : null};
  }
}
