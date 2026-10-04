// The last 10 s of per-frame means on an exact 30 Hz grid (spec §4.4).
// Camera frames arrive with jitter and drops; each channel is linearly
// interpolated onto t0 + k/30 s from the capture timestamps. A gap over
// 0.2 s, or no face for over 0.5 s, starts the window over. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

export const LENGTH = 300;
const STEP_MS = 1000 / 30;
const MAX_GAP_MS = 200;
const MAX_NO_FACE_MS = 500;

export class SampleWindow {
  constructor() { this.reset(); }

  reset() {
    this.t = [];          // grid times, ms
    this.model = [];      // [r, g, b] model means per grid sample
    this.pos = [];        // [r, g, b] skin means per grid sample
    this.prev = null;     // last frame {t, v}
    this.next = null;     // next grid time
    this.lastFace = null;
  }

  get full() { return this.t.length >= LENGTH; }

  // One camera frame: t in ms, sample {model, pos} or null for no face.
  // Returns the grid samples it completed, [{t, model, pos}], and whether
  // the window started over.
  push(t, sample) {
    let restarted = false;
    if (!sample) {
      if (this.lastFace !== null && t - this.lastFace > MAX_NO_FACE_MS) {
        this.reset();
        restarted = true;
      }
      return {added: [], restarted};
    }
    const v = [...sample.model, ...sample.pos];
    if (this.prev && t - this.prev.t > MAX_GAP_MS) {
      this.reset();
      restarted = true;
    }
    this.lastFace = t;
    const added = [];
    if (!this.prev) {
      this.next = t;
    }
    const p = this.prev ?? {t, v};
    while (this.next <= t) {
      const w = t > p.t ? (this.next - p.t) / (t - p.t) : 1;
      const s = v.map((x, c) => p.v[c] + w * (x - p.v[c]));
      added.push({t: this.next, model: s.slice(0, 3), pos: s.slice(3)});
      this.t.push(this.next);
      this.model.push(s.slice(0, 3));
      this.pos.push(s.slice(3));
      this.next += STEP_MS;
    }
    if (this.t.length > LENGTH) {
      const drop = this.t.length - LENGTH;
      this.t.splice(0, drop);
      this.model.splice(0, drop);
      this.pos.splice(0, drop);
    }
    this.prev = {t, v};
    return {added, restarted};
  }

  // The model input, float32 [300 × 3], oldest first
  modelInput() {
    return Float32Array.from(this.model.flat());
  }
}
