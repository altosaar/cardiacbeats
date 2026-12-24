// The last 10 s of ME-rPPG's output on an exact 30 Hz grid (spec §4.4).
// Camera frames arrive with jitter and drops; the output is linearly
// interpolated onto t0 + k/30 s from the capture timestamps. A gap over
// 0.2 s, or no face for over 0.5 s, starts the window over (merppg.js
// restarts ME-rPPG on the same gap). Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

export const LENGTH = 300;
const STEP_MS = 1000 / 30;
export const MAX_GAP_MS = 200;
const MAX_NO_FACE_MS = 500;

export class SampleWindow {
  constructor() { this.reset(); }

  reset() {
    this.t = [];          // grid times, ms
    this.model = [];      // ME-rPPG's output per grid sample
    this.prev = null;     // last frame {t, v}
    this.next = null;     // next grid time
    this.lastFace = null;
  }

  get full() { return this.t.length >= LENGTH; }

  // One camera frame: t in ms, ME-rPPG's output v, or null for no face.
  // Returns the grid samples it completed, [{t, v}], and whether the
  // window started over.
  push(t, v) {
    let restarted = false;
    if (v === null) {
      if (this.lastFace !== null && t - this.lastFace > MAX_NO_FACE_MS) {
        this.reset();
        restarted = true;
      }
      return {added: [], restarted};
    }
    if (this.prev && t - this.prev.t > MAX_GAP_MS) {
      this.reset();
      restarted = true;
    }
    this.lastFace = t;
    const added = [];
    if (!this.prev) this.next = t;
    const p = this.prev ?? {t, v};
    while (this.next <= t) {
      const w = t > p.t ? (this.next - p.t) / (t - p.t) : 1;
      const s = p.v + w * (v - p.v);
      added.push({t: this.next, v: s});
      this.t.push(this.next);
      this.model.push(s);
      this.next += STEP_MS;
    }
    if (this.t.length > LENGTH) {
      const drop = this.t.length - LENGTH;
      this.t.splice(0, drop);
      this.model.splice(0, drop);
    }
    this.prev = {t, v};
    return {added, restarted};
  }

  // ME-rPPG's output over the window, oldest first
  modelSignal() {
    return Float64Array.from(this.model);
  }
}
