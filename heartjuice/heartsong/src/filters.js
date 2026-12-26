// Small signal helpers. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const ramp = (v, from, to) => clamp((v - from) / (to - from));
export const mix = (a, b, u) => a + (b - a) * u;
// The share of the way covered in dt by something with time constant tau
export const ease = (dt, tau) => 1 - Math.exp(-dt / tau);

const alpha = (cutoff, dt) => { const r = 2 * Math.PI * cutoff * dt; return r / (1 + r); };

// One Euro filter (Casiez et al. 2012): steady when still, little lag when
// moving. minCutoff in Hz; beta in Hz per (unit per second). Times in seconds
export class OneEuro {
  constructor({minCutoff = 1.5, beta = 1, dCutoff = 2} = {}) {
    Object.assign(this, {minCutoff, beta, dCutoff});
    this.reset();
  }

  // Start over; from a value, if one is given
  reset(value = null, t = null) { [this.x, this.dx, this.t] = [value, 0, t]; return value; }

  push(t, x) {
    if (this.x === null || this.t === null) return this.reset(x, t);
    const dt = t - this.t;
    if (dt <= 0) return this.x;
    this.t = t;
    this.dx += alpha(this.dCutoff, dt) * ((x - this.x) / dt - this.dx);
    return this.x += alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt) * (x - this.x);
  }
}
