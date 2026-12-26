// One Euro filter (Casiez et al. 2012): steady when still, little lag when
// moving. The cutoff rises with speed: minHz + beta * |speed|.
//
// SPDX-License-Identifier: GPL-3.0-only

const SPEED_HZ = 4;
const alpha = (hz, dt) => 1 / (1 + 1 / (2 * Math.PI * hz * dt));

export class OneEuro {
  constructor(minHz = 1.5, beta = 4) {
    [this.minHz, this.beta] = [minHz, beta];
    this.reset();
  }

  reset() { [this.x, this.dx, this.t] = [null, 0, 0]; }

  // x at time t (ms); beta is in Hz per unit of x per second
  push(t, x) {
    const dt = (t - this.t) / 1000;
    if (this.x === null) [this.x, this.t] = [x, t];
    else if (dt > 0) {
      this.dx += alpha(SPEED_HZ, dt) * ((x - this.x) / dt - this.dx);
      this.x += alpha(this.minHz + this.beta * Math.abs(this.dx), dt) * (x - this.x);
      this.t = t;
    }
    return this.x;
  }
}
