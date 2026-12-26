// How a string moves: its first three modes, from the shape it was let go
// in. Lengths are the caller's; s is 0 (top) to 1 (foot). Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

const MODES = 3;
const HZ = 5.5;                  // the first mode as drawn: slow enough to see
const SETTLE = 0.45;             // the picture settles in this part of the note's decay time; higher modes sooner

export class Vibration {
  constructor(decay) {
    this.tau = 1000 * decay * SETTLE / 3;
    this.modes = [];
  }

  // Let go at t from a point drawn aside by h at s0
  pluck(t, s0, h) {
    const p = Math.min(0.94, Math.max(0.06, s0));
    [this.t, this.fast] = [t, false];
    this.modes = Array.from({length: MODES}, (_, k) => 2 * h * Math.sin((k + 1) * Math.PI * p) / ((k + 1) ** 2 * Math.PI ** 2 * p * (1 - p)));
  }

  damp(t) { if (this.modes.length) { this.modes = this.modes.map((a, k) => this.now(k, t)); this.t = t; this.fast = true; } }
  now(k, t) { return this.modes[k] * Math.exp(-(t - this.t) * (k + 1) ** 0.7 / (this.fast ? 40 : this.tau)); }

  // The size of the movement at t
  size(t) { return this.modes.length ? Math.abs(this.now(0, t)) + Math.abs(this.now(1, t)) : 0; }

  // The displacement at s
  at(s, t) {
    let y = 0;
    for (let k = 0; k < this.modes.length; k++) {
      // Strings are a little stiff: the modes drift apart, so the shape never repeats
      y += this.now(k, t) * Math.sin((k + 1) * Math.PI * s) * Math.cos(2 * Math.PI * HZ * (k + 1) * (1 + 0.015 * k) * (t - this.t) / 1000);
    }
    return y;
  }
}
