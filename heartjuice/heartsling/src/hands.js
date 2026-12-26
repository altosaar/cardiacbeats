// The hands of each camera frame: which is which from frame to frame, how
// far thumb and index tip are apart, and the pinch, pull and release that
// make a band. Pure module.
//
// Two units, both of the body, both 3-D (MediaPipe's world landmarks):
//   gap between the tips   in palm sizes: the palm's length or its width,
//                          whichever is larger. Tips that touch read about
//                          0.2, a relaxed open hand 0.5 and more
//   pull                   3 is full: 3 palm widths (index knuckle to little
//                          finger's knuckle, as seen where the hand is), or
//                          less for a hand so near that it would leave the
//                          picture first (reach)
//
// Places are in picture units: the stage's height is 1, x runs from 0 to
// the stage's aspect, left to right on the mirrored picture.
//
// SPDX-License-Identifier: GPL-3.0-only

const WRIST = 0, THUMB_TIP = 4, INDEX_MCP = 5, INDEX_TIP = 8, MIDDLE_MCP = 9, PINKY_MCP = 17;
const OTHER_TIPS = [12, 16, 20];
export const CATCH = 0.25, ARM = 0.45, RELEASE = 0.4;   // palm sizes
export const RECATCH_MS = 60;     // from a release to the next catch
export const LOST_MS = 300;       // no hand for this long: the band slackens
const BLINK_MS = 150;             // a hand looked for and not found, back after longer than this with its fingers
                                  // open: when it let go was not seen, so no launch
const APART = 0.1;                // the index tip is nearer the thumb than any other tip by this: a fist is not a pinch
const NEAR_FROM = 0.6;            // the cue before a catch begins at this gap
export const PULL_MAX = 3, PULL_MIN = 0.3, STRAIN = 2.4, STRAIN_OFF = 2.28;
const HAND_BELOW = 2.2, REACH_MIN = 1.2;   // palm widths: how far a hand reaches below its pinched tips; the shortest full pull
const BETWEEN_MS = 100;           // frames further apart than this say nothing about when between them the tips parted
const SPEED_FULL = 4.5;             // palm widths a second: a band stretched this fast speaks at its loudest
const SAME_HAND = 0.45;           // picture heights: a wrist this near one of the frame before may be the same hand
const SAME_PLACE = 0.6;           // palm widths: two hands whose tips and wrists are this near are one hand found twice

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const d3 = (lm, a, b) => Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y, (lm[a].z ?? 0) - (lm[b].z ?? 0));

// The One Euro filter (Casiez, Roussel, Vogel 2012): steady when still,
// quick when moving. cutoff in Hz, beta per unit of speed
export class OneEuro {
  constructor(cutoff = 1.5, beta = 0.6, dCutoff = 2) { Object.assign(this, {cutoff, beta, dCutoff, t: null, x: 0, dx: 0}); }
  push(t, x) {
    if (this.t === null || t <= this.t) { if (this.t === null) [this.t, this.x] = [t, x]; return this.x; }
    const dt = (t - this.t) / 1000, a = f => 1 / (1 + 1 / (2 * Math.PI * f * dt));
    this.dx += a(this.dCutoff) * ((x - this.x) / dt - this.dx);
    this.x += a(this.cutoff + this.beta * Math.abs(this.dx)) * (x - this.x);
    this.t = t;
    return this.x;
  }
}

// From the camera's picture (normalized, unmirrored) to the stage, as
// object-fit: cover and the mirror show it
export function toStage({x, y}, aspect, stage) {
  const s = Math.max(1, stage / aspect);
  return {x: stage - ((stage - aspect * s) / 2 + x * aspect * s), y: (1 - s) / 2 + y * s};
}

const spread = pts => {
  const n = pts.length, mx = pts.reduce((a, p) => a + p.x, 0) / n, my = pts.reduce((a, p) => a + p.y, 0) / n;
  return Math.sqrt(pts.reduce((a, p) => a + (p.x - mx) ** 2 + (p.y - my) ** 2, 0) / n);
};

// What one hand of one frame says: {x, y} the point between the tips,
// thumb, index, wrist: on the stage; gap (palm sizes); index: whether it is
// the index finger at the thumb; palm: the palm's width in picture units
export function readHand({landmarks, world, reach}, aspect, stage) {
  const seen = landmarks.map(p => toStage(p, aspect, stage));
  // Without world landmarks, the picture's own stand in, in units of its height
  const w = world ?? landmarks.map(p => ({x: p.x * aspect, y: p.y, z: (p.z ?? 0) * aspect}));
  const size = Math.max(d3(w, WRIST, MIDDLE_MCP), d3(w, INDEX_MCP, PINKY_MCP)) || 1e-6;
  const thumb = seen[THUMB_TIP], index = seen[INDEX_TIP], gap = d3(w, THUMB_TIP, INDEX_TIP) / size;
  return {
    x: (thumb.x + index.x) / 2, y: (thumb.y + index.y) / 2, thumb, index, wrist: seen[WRIST], gap,
    indexPinch: Math.min(...OTHER_TIPS.map(tip => d3(w, THUMB_TIP, tip))) / size - gap >= APART,
    // The picture's scale from all landmarks at once, so that turning the hand does not shrink its palm
    palm: d3(w, INDEX_MCP, PINKY_MCP) * spread(seen) / (spread(w) || 1e-6),
    points: seen,
    reach,                        // the pointer's own: it has no wrist to leave the picture
    // Its wrist or a knuckle is well outside the picture: the model is about to lose it
    leaving: [WRIST, INDEX_MCP, MIDDLE_MCP, PINKY_MCP].some(i => { const p = landmarks[i]; return p.x < -0.02 || p.x > 1.02 || p.y > 1.08; }),
    // A tip outside the picture is the model's guess: it says nothing about letting go
    cut: [THUMB_TIP, INDEX_TIP].some(i => { const p = landmarks[i]; return p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1; }),
  };
}

// A full pull from here, in palm widths: the whole hand is still in the picture at its end
const reachFrom = h => clamp((1 - h.y) / h.palm - HAND_BELOW, REACH_MIN, PULL_MAX);

let ids = 0;

// One hand over time. push() returns this frame's events:
//   catch   {x, y}                                    the tips met
//   pull    {pull, raw, speed, strain, x, y} every frame while held
//   strain                                            once per band
//   launch  {pull, at, x, y, ax, ay}                  let go: (x, y) → through the anchor (ax, ay);
//                                                     at: when, on the camera's clock
//   drop    {x, y}                                    let go without a pull
export class Hand {
  constructor() {
    this.id = ids++;
    this.armed = false;           // seen open: a hand that appears closed catches nothing
    this.band = null;
    this.releasedAt = -Infinity;
    this.t = -Infinity;
    this.missed = false;          // the last frame did not show it
    this.near = 0;                // 0..1: a pinch is about to happen
    this.at = null;
  }

  push(t, h) {
    const since = t - this.t, unseen = this.missed ? since : 0, was = this.at, events = [];
    this.missed = false;
    this.t = t;
    this.at = h;
    this.near = this.band || !this.armed || !h.indexPinch ? 0 : clamp((NEAR_FROM - h.gap) / (NEAR_FROM - CATCH));
    const b = this.band;
    if (b && h.gap >= RELEASE) {
      // The raw frame decides, and is where the spark starts from
      const pull = this.#pull(b, h);
      this.band = null;
      this.releasedAt = t;
      this.armed = h.gap >= ARM;
      if (unseen > BLINK_MS) return [this.#event('sigh', {x: b.x, y: b.y, ax: b.ax, ay: b.ay, pull: b.pull})];
      if (pull * b.reach / PULL_MAX < PULL_MIN) return [this.#event('drop', {x: h.x, y: h.y})];
      return [this.#event('launch', {pull, at: t - this.#ago(was, h, since), x: h.x, y: h.y, ax: b.ax, ay: b.ay})];
    }
    if (b) {
      b.palm = b.palmF.push(t, h.palm);
      const raw = this.#pull(b, h), before = b.pull;
      b.pull = b.pullF.push(t, raw);
      if (since > 0) b.speed = clamp(Math.abs(b.pull - before) / (since / 1000) / SPEED_FULL);
      [b.x, b.y] = [h.x, h.y];
      if (!b.strain && b.pull > STRAIN) { b.strain = true; events.push(this.#event('strain', {x: h.x, y: h.y})); }
      else if (b.strain && b.pull < STRAIN_OFF) b.strain = false;
      events.push(this.#event('pull', {pull: b.pull, raw, speed: b.speed, strain: b.strain, x: h.x, y: h.y}));
      return events;
    }
    if (h.gap >= ARM) this.armed = true;
    else if (this.armed && h.gap < CATCH && h.indexPinch && t - this.releasedAt >= RECATCH_MS) {
      this.armed = false;
      this.band = {ax: h.x, ay: h.y, x: h.x, y: h.y, pull: 0, speed: 0, strain: false, since: t,
        palm: h.palm, reach: h.reach ?? reachFrom(h), palmF: new OneEuro(0.8, 0.5), pullF: new OneEuro(2.5, 0.9)};
      this.band.palmF.push(t, h.palm);
      this.band.pullF.push(t, 0);
      events.push(this.#event('catch', {x: h.x, y: h.y}));
    }
    return events;
  }

  // Gone for good: a held band slackens
  lose() {
    const b = this.band;
    this.band = null;
    return b ? [this.#event('sigh', {x: b.x, y: b.y, ax: b.ax, ay: b.ay, pull: b.pull})] : [];
  }

  // The tips parted between two frames: how long before the second, taking
  // the gap to have grown evenly
  #ago(was, h, since) {
    return was && was.gap < RELEASE && since < BETWEEN_MS ? since * (h.gap - RELEASE) / (h.gap - was.gap) : 0;
  }
  #pull(b, h) { return clamp(Math.hypot(h.x - b.ax, h.y - b.ay) / b.palm * PULL_MAX / b.reach, 0, PULL_MAX); }
  #event(type, e) { return {type, hand: this.id, ...e}; }
}

// All hands of a frame, followed by where their wrists and tips are (the
// model's left/right label flips between frames)
export class Hands {
  constructor() { this.hands = []; }

  // One frame at capture time t (ms). frame: {hands: [{landmarks, world}],
  // aspect: the camera picture's width / height}; stage: the stage's.
  // Returns events, as Hand.push does, plus sigh {x, y, ax, ay, pull}
  push(t, {hands, aspect}, stage) {
    const found = [];
    for (const raw of hands) {
      const h = readHand(raw, aspect, stage), near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < SAME_PLACE * h.palm;
      if (!found.some(o => near(o, h) && near(o.wrist, h.wrist))) found.push(h);
    }
    // Nearest pairs first
    const pairs = [];
    this.hands.forEach(hand => found.forEach(h => {
      const d = Math.hypot(hand.at.wrist.x - h.wrist.x, hand.at.wrist.y - h.wrist.y);
      if (d < SAME_HAND) pairs.push({hand, h, d});
    }));
    pairs.sort((a, b) => a.d - b.d);
    const taken = new Set(), events = [];
    for (const {hand, h} of pairs) {
      if (taken.has(hand) || taken.has(h)) continue;
      taken.add(hand).add(h);
      // As if it had not been seen: the band is held on to for LOST_MS
      if (hand.band && h.cut) { hand.missed = true; continue; }
      events.push(...hand.push(t, h));
    }
    for (const hand of this.hands) if (!taken.has(hand)) hand.missed = true;
    for (const h of found) if (!taken.has(h)) {
      const hand = new Hand();
      this.hands.push(hand);
      events.push(...hand.push(t, h));
    }
    return events.concat(this.expire(t));
  }

  expire(t) {
    const gone = this.hands.filter(h => t - h.t >= LOST_MS);
    this.hands = this.hands.filter(h => t - h.t < LOST_MS);
    return gone.flatMap(h => h.lose());
  }

  // The camera stopped, or the page went out of sight
  drop() {
    const events = this.hands.flatMap(h => h.lose());
    this.hands = [];
    return events;
  }
}
