// The last 10 s of per-frame values on an exact 30 Hz grid (spec §4.4):
// ME-rPPG's output and POS's skin means. Camera frames arrive with jitter
// and drops; each channel is linearly interpolated onto t0 + k/30 s from
// the capture timestamps. A gap over 0.2 s, or no face for over 0.5 s,
// starts the window over (model-worker.js restarts ME-rPPG on the same
// gap). Pure module.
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
    this.model = [];      // [rppg] ME-rPPG output per grid sample
    this.pos = [];        // [r, g, b] skin means per grid sample
    this.prev = null;     // last frame {t, v}
    this.next = null;     // next grid time
    this.lastFace = null;
  }

  get full() { return this.t.length >= LENGTH; }

  // One camera frame: t in ms, sample {model: [rppg], pos: [r, g, b]} or
  // null for no face.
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
    const v = [...sample.model, ...sample.pos], nModel = sample.model.length;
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
      const model = s.slice(0, nModel), pos = s.slice(nModel);
      added.push({t: this.next, model, pos});
      this.t.push(this.next);
      this.model.push(model);
      this.pos.push(pos);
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

  // ME-rPPG's output over the window, oldest first
  modelSignal() {
    return Float64Array.from(this.model, v => v[0]);
  }
}
