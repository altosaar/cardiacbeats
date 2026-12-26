// The face as a drum kit: blendshape scores per camera frame in, drum hits
// out, with how far the mouth is open and the head is turned. Pure: times
// are passed in, in ms. From juice/facekit; the kick is now the heart's, a
// fast pop of the mouth is a tom, and leaning is no control.
//
//   const kit = new FaceKit();
//   for (const e of kit.push(t, sample)) ...        // sample null: no face
//
// sample: {scores: {jawOpen, browInnerUp, ...} (0..1), yaw (degrees, + is
// the right of the mirrored picture)}
// Events: {type: 'hit', drum, side, v (velocity 0..1), rate (per second), t}
// Continuous: kit.mouth 0..1, kit.yaw −1..1, kit.turned: the head is turned
// so far that the pulse reading suffers
//         {type: 'choke', side, t}: the winking eye has opened, or is lost
//
// Every score is read against the person's own resting face: r = (score −
// rest) / (1 − rest), so 0 is at rest and 1 is still all the way. The
// levels below are in r. A drum fires in the frame its score rises through
// `on`, once, and is armed again under `off`.
//
// Movements drag others along (a wide mouth lifts the brows, a wink pulls
// up a corner of the mouth). A drum's strength is its score's rise per
// second over its `on` level; of two known companions within 50 ms the one
// whose strength is under a share of the other's is dropped. Nothing waits
// for this: it is judged from the frames up to now.
//
// SPDX-License-Identifier: GPL-3.0-only

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const ramp = (v, from, to) => clamp((v - from) / (to - from));
const mean = (a, b) => (a + b) / 2;

// rate: the slowest rise that counts; rise: the least it has risen within
// WINDOW_MS (slow talk with noise has not); v: the rates of the softest and
// the loudest hit
// The lids: a shut eye scores only 0.6 to 0.7 on recorded faces and a natural
// blink peaks at 0.4 to 0.65, so their levels are lower than the others'
export const DRUM = {
  // A pop, not talk: the mouth's slower movements shape the heart's sound instead
  tom: {on: 0.42, off: 0.20, rate: 3, rise: 0.28, v: [3, 15]},
  snare: {on: 0.45, off: 0.25, rate: 0.8, rise: 0.1, v: [2, 14]},
  clap: {on: 0.50, off: 0.30, rate: 0.6, rise: 0.08, v: [1.5, 10]},
  rim: {on: 0.55, off: 0.35, rate: 0.8, rise: 0.1, v: [2, 14]},
  hat: {on: 0.35, off: 0.22, rate: 4.5, v: [5.5, 20]},
  openhat: {on: 0.45, off: 0.22, other: 0.30, holdMs: 90, rate: 2, v: [4, 16]},
};
const PAIR_MS = 60;              // a blink: the lids cross within this
const REFRACTORY_MS = 90;        // per drum
const WINDOW_MS = 135;           // the rise is measured over at most this,
const RATE_FRAMES = 3;           // and the rate over two or this many frames
const ONE_FRAME = 0.2;
const TOGETHER_MS = 50;          // companions are this close
// drum: {companion that may cause it: the share of its strength needed to sound beside it}
export const COMPANIONS = {
  tom: {snare: 0.4, rim: 0.6, clap: 0.6},
  snare: {tom: 0.6, lids: 0.8, clap: 0.5},
  clap: {tom: 0.6, lids: 0.8, rim: 0.6, snare: 0.5},
  rim: {tom: 0.7, clap: 0.7, lids: 0.5},
  lids: {clap: 0.9, snare: 0.6, tom: 0.5},
};
const GAP_MS = 250;              // a longer gap between faces starts over
const SETTLE_MS = 350;           // the resting face is learned first, silently;
const BACK_MS = 150;             // a known face that comes back is silent this long
const REST = {upS: 3, downS: 0.4, heldS: 20, still: 0.12, stillMs: 300, max: 0.65};
const TURN_MAX = 100;            // degrees a second: the head turns, and the scores of the far eye with it
const YAW_FULL = 12, YAW_DEAD = 2;
const TURNED = [18, 14];         // degrees: beyond the first the reading suffers, under the second it is fine again
const MOUTH = [0.07, 0.62];      // how far the jaw is above its rest, of mouth 0 and 1
const MOUTH_HELD_S = 90;         // a mouth held open stays open

// Casiez, Roussel, Vogel 2012: steady when still, quick when moving
export class OneEuro {
  constructor(minCutoff = 1.2, beta = 0.05, dCutoff = 1) {
    Object.assign(this, {minCutoff, beta, dCutoff});
    this.reset();
  }
  reset() { this.t = null; this.x = null; this.dx = 0; }
  push(t, x) {
    if (this.t === null || t <= this.t) { this.t ??= t; this.x ??= x; return this.x; }
    const dt = (t - this.t) / 1000, a = fc => 1 / (1 + 1 / (2 * Math.PI * fc * dt));
    this.dx += a(this.dCutoff) * ((x - this.x) / dt - this.dx);
    this.x += a(this.minCutoff + this.beta * Math.abs(this.dx)) * (x - this.x);
    this.t = t;
    return this.x;
  }
}

// One score against its resting level
class Channel {
  constructor(on, heldS = REST.heldS) {
    this.on = on;
    this.heldS = heldS;
    this.rest = null;
    this.clear();
  }

  clear() {
    this.recent = [];            // [t, raw] of the last stillMs
    this.r = 0;
    this.rate = 0;
    this.rose = 0;
    this.strong = [];            // [t, strength] of the last TOGETHER_MS
  }

  push(t, raw, learning) {
    const h = this.recent, last = h.at(-1), dt = last ? (t - last[0]) / 1000 : 0;
    if (this.rest === null) this.rest = Math.min(raw, REST.max);
    h.push([t, raw]);
    while (h[0][0] < t - REST.stillMs) h.shift();
    const near = h.filter(([u]) => u >= t - WINDOW_MS);
    // The steepest rise over the last two or three frames, or over the last
    // one if it is too far for noise: a quick movement may be all in one
    const span = 1 - this.rest, one = h.length < 3 || raw - h.at(-2)[1] > ONE_FRAME;
    const few = h.slice(-RATE_FRAMES - 1, one ? -1 : -2);
    this.rate = Math.max(0, ...few.map(([u, y]) => (raw - y) / span / ((t - u) / 1000)));
    this.rose = raw - Math.min(...near.map(p => p[1]));
    this.r = (raw - this.rest) / span;
    this.strong.push([t, this.rate / this.on]);
    while (this.strong[0][0] < t - TOGETHER_MS) this.strong.shift();
    // The resting level: learned from still moments; down fast, up slowly,
    // and slowest while the score is held high (a held smile stays a smile)
    const ys = h.map(p => p[1]), still = Math.max(...ys) - Math.min(...ys) < REST.still;
    if (learning || still) {
      const tau = learning ? 0.1 : raw < this.rest ? REST.downS : this.r > 0.6 * this.on ? this.heldS : REST.upS;
      this.rest = clamp(this.rest + (raw - this.rest) * Math.min(1, dt / tau), 0, REST.max);
    }
  }

  strength() { return Math.max(0, ...this.strong.map(p => p[1])); }
}

export class FaceKit {
  constructor() {
    this.ch = {tom: new Channel(DRUM.tom.on, MOUTH_HELD_S), snare: new Channel(DRUM.snare.on), clap: new Channel(DRUM.clap.on),
      rim: new Channel(DRUM.rim.on), left: new Channel(DRUM.hat.on), right: new Channel(DRUM.hat.on)};
    this.yawFilter = new OneEuro(1.5, 0.06);
    this.mouthFilter = new OneEuro(3, 1.5);
    this.yaw = 0;                // −1..1, + the right of the picture
    this.turned = false;
    this.known = false;          // a face has settled
    this.dropped = 0;            // companions suppressed, for the readout
    this.lose();
  }

  // The face is gone (or was never there): resting levels are kept, all else starts over
  lose() {
    for (const c of Object.values(this.ch)) c.clear();
    this.t = null;
    this.since = null;
    this.armed = {tom: false, snare: false, clap: false, rim: false, left: false, right: false};
    this.crossed = {left: null, right: null};     // {t, rate, strength} of a lid that has closed
    this.wink = null;            // the open hat that rings: 'left' or 'right'
    this.winkSince = {left: null, right: null};
    this.lidsUsed = false;       // these closed lids have had their sound
    this.fired = {};
    this.yawRaw = null;
    this.turn = 0;
    this.mouth = 0;              // 0 at rest .. 1 wide open
    this.turned = false;
    this.yawFilter.reset();
    this.mouthFilter.reset();
  }

  // How wide the mouth is, for the tom's pitch: 0 where a pop is recognised, 1 all the way
  wide() { return ramp(this.ch.tom.r, 0.42, 0.85); }

  // How far each drum is towards sounding, 0..1: a pad brightens with it
  levels() {
    const l = k => clamp(this.ch[k].r / this.ch[k].on);
    return {tom: l('tom'), snare: l('snare'), clap: l('clap'), rim: l('rim'), left: l('left'), right: l('right')};
  }

  push(t, sample) {
    const out = [];
    if (this.t !== null && t <= this.t) return out;
    // No face, or a long gap: what is held is let go, and nothing fires as it comes back
    if (!sample || (this.t !== null && t - this.t > GAP_MS)) {
      if (this.wink) out.push({type: 'choke', side: this.wink, t});
      if (this.t !== null) this.lose();
      if (!sample) return out;
    }
    this.since ??= t;
    const age = t - this.since, settling = age < (this.known ? BACK_MS : SETTLE_MS), learning = settling && !this.known, s = sample.scores;
    if (!settling) this.known = true;
    const raw = {tom: s.jawOpen, snare: Math.max(s.browInnerUp, mean(s.browOuterUpLeft, s.browOuterUpRight)),
      clap: mean(s.mouthSmileLeft, s.mouthSmileRight), rim: s.mouthPucker, left: s.eyeBlinkLeft, right: s.eyeBlinkRight};
    for (const k in raw) this.ch[k].push(t, raw[k], learning);
    this.pose(t, sample);
    this.mouth = settling ? 0 : ramp(this.mouthFilter.push(t, this.ch.tom.r), ...MOUTH);
    for (const drum of ['tom', 'snare', 'clap', 'rim']) {
      const c = this.ch[drum], d = DRUM[drum];
      if (!this.armed[drum]) { this.armed[drum] = c.r < d.off; continue; }
      if (c.r < d.on) continue;
      this.armed[drum] = false;
      if (settling || c.rate < d.rate || c.rose < d.rise) continue;
      this.hit(out, t, drum, c.rate, c.rate / c.on);
    }
    this.lids(out, t, settling);
    this.t = t;
    return out;
  }

  pose(t, {yaw = 0}) {
    if (this.yawRaw !== null) {
      const speed = Math.abs(yaw - this.yawRaw) / ((t - this.t) / 1000);
      this.turn += 0.5 * (speed - this.turn);
    }
    this.yawRaw = yaw;
    const y = this.yawFilter.push(t, yaw);
    this.yaw = Math.sign(y) * ramp(Math.abs(y), YAW_DEAD, YAW_FULL);
    this.turned = Math.abs(y) > TURNED[this.turned ? 1 : 0];
  }

  lids(out, t, settling) {
    const {left, right} = this.ch, c = this.crossed, eye = {left, right};
    for (const side of ['left', 'right']) {
      const e = eye[side];
      if (!this.armed[side]) {
        if (e.r >= DRUM.hat.off) continue;
        this.armed[side] = true;
        c[side] = null;
        this.winkSince[side] = null;
        if (this.wink === side) { this.wink = null; out.push({type: 'choke', side, t}); }
        if (!c.left && !c.right) this.lidsUsed = false;
      } else if (e.r >= DRUM.hat.on) {
        this.armed[side] = false;
        c[side] = {t, rate: e.rate, strength: e.rate / e.on};
      }
    }
    if (this.lidsUsed) return;
    if (settling) { this.lidsUsed = !!(c.left || c.right); return; }
    if (c.left && c.right) {
      // Both shut: a blink, or a second eye closing after a wink's, which is nothing
      this.lidsUsed = true;
      const rate = mean(c.left.rate, c.right.rate);
      if (Math.abs(c.left.t - c.right.t) <= PAIR_MS && rate >= DRUM.hat.rate) {
        this.hit(out, t, 'hat', rate, rate / DRUM.hat.on);
      }
      return;
    }
    for (const side of ['left', 'right']) {
      const other = side === 'left' ? 'right' : 'left', d = DRUM.openhat;
      if (!c[side] || eye[side].r < d.on || eye[other].r >= d.other) { this.winkSince[side] = null; continue; }
      this.winkSince[side] ??= t;
      if (t - this.winkSince[side] < d.holdMs - 1) continue;
      this.lidsUsed = true;
      if (c[side].rate < d.rate || this.turn > TURN_MAX) continue;
      if (this.hit(out, t, 'openhat', c[side].rate, c[side].strength, side)) this.wink = side;
    }
  }

  // Strength of a companion within the last 50 ms
  strengthOf(k) {
    return k === 'lids' ? Math.max(this.ch.left.strength(), this.ch.right.strength()) : this.ch[k].strength();
  }

  hit(out, t, drum, rate, strength, side = null) {
    if (t - (this.fired[drum] ?? -Infinity) < REFRACTORY_MS) return false;
    const lid = drum === 'hat' || drum === 'openhat';
    // A wink is judged when it is sure, 90 ms on: it is no one's companion by then unless it was slow
    for (const [k, share] of Object.entries(COMPANIONS[lid ? 'lids' : drum])) {
      if (strength < share * this.strengthOf(k)) { this.dropped++; return false; }
    }
    this.fired[drum] = t;
    out.push({type: 'hit', drum, side, v: ramp(rate, ...DRUM[drum].v), rate, t, ...(drum === 'tom' && {wide: this.wide()})});
    return true;
  }
}

// MediaPipe's facial transformation matrix (4×4, column-major) → the turn
// of the head in degrees, + towards the right of the mirrored picture. The
// third column is where the nose points: +x is the right of the camera's
// own picture, which the mirror turns round
export function yawOf(m) {
  return -Math.atan2(m[8], m[10]) * 180 / Math.PI;
}
