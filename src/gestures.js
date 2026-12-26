// Body gestures from pose landmarks (pose-worker.js), the face's size and
// the picture's motion, as slow 0..1 controls for the music. Pure module.
//
//   near    hands by the head (both count more than one)
//   raised  hands above the shoulders, 1 well overhead
//   spread  how far apart the fingers of a hand are, 0 together, 1 splayed
//           (pinch.js fingerSpread, from the hand worker)
//   lean    −1 leaning back, +1 leaning in, against your usual distance
//   motion  how much of the picture is moving
//   brow    +1 eyebrows raised, −1 drawn down in a frown, against your own
//           resting face
//
// Distances are in shoulder widths, so they hold at any distance from the
// camera. Hands out of the picture count as at rest, not as a gesture.
//
// SPDX-License-Identifier: GPL-3.0-only

// MediaPipe pose landmarks
const NOSE = 0, EARS = [7, 8], SHOULDERS = [11, 12], WRISTS = [15, 16], INDEXES = [19, 20];
const VISIBLE = 0.5;
// A wrist the pose model is less sure of than this is not a hand: with the hands out of the picture it
// puts them on the chest, half sure
const HAND_VISIBLE = 0.7;
// By the head is above the shoulders: a hand counts in full this many shoulder widths above their line
// (the chin), and not at all on it or under it (the chest)
const NEAR_ABOVE = 0.2;
export const REST = Object.freeze({near: 0, raised: 0, spread: 0.3, lean: 0, motion: 0, brow: 0});
// Seconds to follow a gesture, and to let go of it
const ATTACK_S = {near: 0.15, raised: 0.15, spread: 0.15, lean: 0.3, motion: 0.12, brow: 0.05};
const RELEASE_S = {near: 1.2, raised: 1.2, spread: 1.2, lean: 1.2, motion: 1.6, brow: 0.4};
const LEAN_BASE_S = 45;          // your usual distance is relearned this slowly
const LEAN_FULL = 0.35;          // the face this much larger is fully leaned in
const MOTION_FLOOR_S = 20;       // the camera's own noise, learned from quiet moments
const MOTION_FULL = 9;           // mean grey-level change per frame pair above it
// Brow scores rest anywhere from 0 to 0.8, by person: the resting face is
// the mean of the first seconds, then relearned slowly, slower while the
// brows are away from it
const BROW_BASE_S = 20, BROW_HELD_S = 90;
const BROW_UP = [0.15, 0.45], BROW_DOWN = [0.18, 0.45];   // above rest: where it starts and is full
// A face at rest is not still: its brow scores wander, more on some faces
// than on others. How far they stray from rest is learned with the rest
// (dev, the mean distance), and eyebrows only start to count as raised
// BROW_NOISE times that above rest, where that is more than BROW_UP's
// start (and at most BROW_NOISE_MOST, so that they can still be raised)
const BROW_NOISE = 3, BROW_NOISE_MOST = 0.4;
const BROW_SURE_S = 0.06;        // the eyebrows have gone up once they are up this long: two frames, not one
// A gesture's onset, for an answer at once (conductor.js gesture, the
// page's sprites): its target, unsmoothed, going over the first value;
// armed again under the second
const ONSET = {brow: [0.5, 0.2], near: [0.45, 0.2], raised: [0.45, 0.2], lean: [0.5, 0.2], motion: [0.5, 0.2], frown: [0.5, 0.2]};
const BLINK_HOLD_S = 0.4;        // the brows are held this long into a closure: a blink

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const ramp = (v, from, to) => clamp((v - from) / (to - from));
const smooth = u => u * u * (3 - 2 * u);
const mean = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});

// One pose (33 landmarks, normalized to the frame) → {near, raised (the
// two hands together), each: {near: [left, right], raised: [left, right]}
// (each hand's own), hands: [{x, y} | null, …]} or null without shoulders. aspect: width / height
export function poseFeatures(lm, aspect) {
  const p = i => ({x: lm[i].x * aspect, y: lm[i].y});
  const seen = i => (lm[i].visibility ?? 1) >= VISIBLE;
  if (!lm?.length || !SHOULDERS.every(seen)) return null;
  const [l, r] = SHOULDERS.map(p), width = Math.hypot(l.x - r.x, l.y - r.y);
  if (width < 0.03) return null;
  const head = EARS.every(seen) ? mean(p(EARS[0]), p(EARS[1])) : p(NOSE), line = (l.y + r.y) / 2;
  const inFrame = i => lm[i].x > -0.05 && lm[i].x < 1.05 && lm[i].y > -0.05 && lm[i].y < 1.02;
  const hands = WRISTS.map((w, k) => (lm[w].visibility ?? 1) >= HAND_VISIBLE && inFrame(w) ? mean(p(w), p(INDEXES[k])) : null);
  const each = f => hands.map(h => h ? f(h) : 0);
  const both = ([a, b]) => clamp(0.65 * Math.max(a, b) + 0.35 * Math.min(a, b));
  const near = each(h => smooth(1 - ramp(Math.hypot(h.x - head.x, h.y - head.y) / width, 0.5, 1.05)) * ramp((line - h.y) / width, 0, NEAR_ABOVE));
  const raised = each(h => ramp((line - h.y) / width, 0, 1.3));
  return {
    near: both(near),
    raised: both(raised),
    each: {near, raised},
    hands: hands.map(h => h && {x: h.x / aspect, y: h.y}),
  };
}

export class Gestures {
  constructor() {
    this.value = {...REST};
    this.target = {...REST};
    this.base = null;            // usual face height
    this.floor = null;           // the picture's change when nothing moves
    this.t = null;
    this.brows = null;           // resting {up, down, dev: how far up strays from it, s: seconds seen}
    this.browUpS = 0;            // how long the eyebrows have been over the onset
    this.closedS = 0;            // how long the eyes have been closed
    this.open = null;            // the last scores with the eyes open
    this.lids = null;            // what closed lids add to the scores
    this.flashes = 0;            // times the eyebrows went up
    this.held = {};              // onsets noted and not let go of yet, by name
    this.onsets = [];            // gestures begun since take()
  }

  // A gesture k at v now: its onset is noted once, until it has let go.
  // Each hand's is its own, under the name k + hand (0 or 1)
  onset(k, v, hand = '') {
    const [on, off] = ONSET[k], name = k + hand;
    if (!this.held[name] && v > on) { this.held[name] = true; this.onsets.push(name); this.flashes += k === 'brow'; }
    else if (v < off) this.held[name] = false;
  }

  // The gestures begun since the last call: 'brow' (the eyebrows go up),
  // 'lean', 'motion', 'frown', and for each hand (0 left, 1 right)
  // 'near0', 'near1', 'raised0', 'raised1'
  take() {
    const out = this.onsets;
    this.onsets = [];
    return out;
  }

  // Face height as a share of the frame's, or null
  face(height, dtS = 1 / 30) {
    if (!(height > 0)) { this.target.lean = 0; return; }
    this.base ??= height;
    this.base += (height - this.base) * Math.min(1, dtS / LEAN_BASE_S);
    this.target.lean = clamp((height / this.base - 1) / LEAN_FULL, -1, 1);
    this.onset('lean', this.target.lean);
  }

  // The face worker's brow scores {up, down}, or null, and whether an eye
  // is closing or closed. Closing lids drag the brow scores along: through
  // a blink (BLINK_HOLD_S) the brows are held. Eyes that stay closed are
  // followed again, less what the lids added: the scores' step from the
  // last open frame to the end of the hold
  brow(scores, closed, dtS = 1 / 30) {
    if (!scores) { this.target.brow = 0; this.closedS = this.browUpS = 0; return; }
    this.closedS = closed ? this.closedS + dtS : 0;
    if (!closed) [this.open, this.lids] = [scores, null];
    else if (this.closedS < BLINK_HOLD_S) return;
    else this.lids ??= this.open ? {up: scores.up - this.open.up, down: scores.down - this.open.down} : {up: 0, down: 0};
    if (this.lids) scores = {up: scores.up - this.lids.up, down: scores.down - this.lids.down};
    const r = this.brows ??= {...scores, dev: 0, s: 0};
    r.s += dtS;
    const from = Math.max(BROW_UP[0], Math.min(BROW_NOISE_MOST, BROW_NOISE * r.dev));
    const v = ramp(scores.up - r.up, from, from + BROW_UP[1] - BROW_UP[0]) - ramp(scores.down - r.down, ...BROW_DOWN);
    const a = Math.min(1, dtS / (v && r.s > 1 ? BROW_HELD_S : Math.min(r.s, BROW_BASE_S)));
    r.dev += (Math.abs(scores.up - r.up) - r.dev) * a;
    r.up += (scores.up - r.up) * a;
    r.down += (scores.down - r.down) * a;
    this.target.brow = r.s < 1 ? 0 : v;
    // One frame over the onset is not yet a raise
    this.browUpS = this.target.brow > ONSET.brow[0] ? this.browUpS + dtS : 0;
    this.onset('brow', this.browUpS > 0 && this.browUpS < BROW_SURE_S ? ONSET.brow[0] : this.target.brow);
    this.onset('frown', -this.target.brow);
  }

  // One result of the hand worker: how far the fingers are spread, 0..1
  // (the widest hand), or null without a hand in sight. Each hand's onset
  // is pinch.js Hands'
  fingers(spread) {
    this.target.spread = spread ?? REST.spread;
  }

  // One result of the pose worker: features or null, diff = mean grey-level
  // change since its last frame
  pose(features, diff) {
    for (const k of ['near', 'raised']) {
      this.target[k] = features ? features[k] : REST[k];
      for (const hand of [0, 1]) this.onset(k, features?.each[k][hand] ?? 0, hand);
    }
    if (!Number.isFinite(diff)) return;
    this.floor ??= diff;
    this.floor = diff < this.floor ? diff : this.floor + (diff - this.floor) / (MOTION_FLOOR_S * 12);
    this.target.motion = Math.sqrt(ramp(diff - this.floor, 0.4, MOTION_FULL));
    this.onset('motion', this.target.motion);
  }

  // Move towards the targets; call at any rate
  step(now) {
    const dt = this.t === null ? 0 : Math.min(0.25, (now - this.t) / 1000);
    this.t = now;
    for (const k of Object.keys(REST)) {
      const d = this.target[k] - this.value[k];
      const away = Math.abs(this.target[k] - REST[k]) > Math.abs(this.value[k] - REST[k]);
      this.value[k] += d * (1 - Math.exp(-dt / (away ? ATTACK_S : RELEASE_S)[k]));
    }
    return this.value;
  }
}
