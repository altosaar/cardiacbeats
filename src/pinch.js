// What a hand does (hand-worker.js): a pinch, and how far its fingers are
// spread. Both are measured on the hand's 3-D landmarks (MediaPipe's world
// landmarks) in palm sizes, so they hold at any distance from the camera
// and however the hand is turned.
//
// A pinch, thumb tip to index tip, timed between camera frames: a finger
// cymbal, and a tap (taps.js). It
// is found by the shape of the gap over time, not by fixed levels, since
// hands differ in how far they open and how close two tips can read: the
// gap falls by at least DROP from its highest of the last FALL_MS (a pinch
// is quick; a hand that closes slowly is not one), to under CLOSED, and
// stops falling: the tips have met. They met between the
// last falling frame and the one before it, so the pinch is timed halfway
// (within half a frame, 17 ms, and unbiased). That is known a frame or two
// after the gap first got under CLOSED: the detector says so then already
// (touch), for what answers a pinch at once; its time, for the tap,
// follows. The next pinch needs the gap
// to rise by RISE first. It is the thumb and the index finger only, tip
// to tip, on the frame the tips meet and the one after: the thumb's tip
// must be nearer the index tip than any other fingertip by APART, which a
// thumb on the middle finger and a fist are not; and nearer the index tip
// than the index finger's knuckles, which a thumb lying along the finger
// is not (a hand on the neck to feel the pulse, its fingers side by side
// and the thumb at rest beside them). And the fall must be from where the
// gap was on two frames, or nearly: landmarks of a half-hidden hand jump for
// a frame. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

// MediaPipe hand landmarks
const WRIST = 0, THUMB_TIP = 4, INDEX_MCP = 5, INDEX_PIP = 6, INDEX_TIP = 8, MIDDLE_MCP = 9, PINKY_MCP = 17;
const FINGER_TIPS = [8, 12, 16, 20];
// Fingers apart: the mean gap between neighbouring fingertips, in palm
// sizes, from side by side (a finger's width, about 0.2) to splayed
const SPREAD_FROM = 0.24, SPREAD_TO = 0.5;
const APART = 0.1;                // palm sizes
const SPREAD_ON = 0.5, SPREAD_OFF = 0.35;   // a hand's fingers go apart above the one, and may again once under the other
// Palm sizes: tips that touch read about 0.2, a relaxed open hand 0.5 or more
const DROP = 0.1, CLOSED = 0.42, RISE = 0.07;
const SPIKE = 0.05;               // half of DROP
const STILL = 0.02;               // the gap falling by less than this a frame has stopped
const FALL_MS = 450;
const MAX_GAP_MS = 500;           // a hand unseen this long starts over

// Distance between two landmarks of a hand (21 landmarks {x, y, z}: world
// landmarks; or normalized to the frame, z left out, with aspect the
// frame's width / height)
const dist = (lm, a, b, aspect) => Math.hypot((lm[a].x - lm[b].x) * aspect, lm[a].y - lm[b].y, (lm[a].z ?? 0) - (lm[b].z ?? 0));

// The palm's size: its length or its width, whichever is larger
const palm = (lm, aspect) => Math.max(dist(lm, WRIST, MIDDLE_MCP, aspect), dist(lm, INDEX_MCP, PINKY_MCP, aspect));

// The gap between thumb and index tips of one hand, in palm sizes
export const pinchGap = (lm, aspect = 1) => dist(lm, THUMB_TIP, INDEX_TIP, aspect) / palm(lm, aspect);

// Whether the index tip is the one at the thumb's: nearer it than the
// middle, ring and little fingers' tips are, by APART; and the tip of the
// index finger, not its side: nearer the thumb's tip than its two
// knuckles are
export const indexPinch = (lm, aspect = 1) => {
  const gap = dist(lm, THUMB_TIP, INDEX_TIP, aspect), from = joint => dist(lm, THUMB_TIP, joint, aspect);
  return (Math.min(...FINGER_TIPS.slice(1).map(from)) - gap) / palm(lm, aspect) >= APART && gap <= Math.min(from(INDEX_PIP), from(INDEX_MCP));
};

// How far apart the fingers of one hand are, 0 (side by side, or a fist)
// to 1 (splayed): the mean gap between neighbouring fingertips, index to
// little finger (the thumb stands apart anyway), in palm sizes
export function fingerSpread(lm, aspect = 1) {
  let sum = 0;
  for (let i = 1; i < FINGER_TIPS.length; i++) sum += dist(lm, FINGER_TIPS[i], FINGER_TIPS[i - 1], aspect);
  const gap = sum / (FINGER_TIPS.length - 1) / palm(lm, aspect);
  return Math.min(1, Math.max(0, (gap - SPREAD_FROM) / (SPREAD_TO - SPREAD_FROM)));
}

// The middle of the palm, normalized to the frame
export const palmPoint = lm => ({x: (lm[WRIST].x + lm[MIDDLE_MCP].x) / 2, y: (lm[WRIST].y + lm[MIDDLE_MCP].y) / 2});

// Where the pinch is, normalized to the frame
export const pinchPoint = lm => ({x: (lm[THUMB_TIP].x + lm[INDEX_TIP].x) / 2, y: (lm[THUMB_TIP].y + lm[INDEX_TIP].y) / 2});

export class PinchDetector {
  constructor() { this.reset(); }

  reset() {
    this.prev = null;             // last frame {t, gap}
    this.before = null;           // the frame before it
    this.recent = [];             // the frames of the last FALL_MS, since the last pinch
    this.armed = true;
    this.low = 0;                 // the gap at the last pinch
    this.touched = false;         // this pinch's touch has been told
    this.touch = false;           // a pinch began in the frame just pushed: once per pinch, on its frame or before
  }

  // One frame of one hand: capture time t (ms), its gap, and whether it is
  // the index finger at the thumb (indexPinch). Returns the time of a
  // pinch, or null; and sets touch
  push(t, gap, index = true) {
    if (this.prev && t - this.prev.t > MAX_GAP_MS) this.reset();
    this.touch = false;
    const p = this.prev, q = this.before;
    this.before = p;
    this.prev = {t, gap, index};
    if (!this.armed) {
      this.low = Math.min(this.low, gap);
      if (gap > this.low + RISE) [this.armed, this.touched, this.recent] = [true, false, [this.prev]];
      return null;
    }
    // The widest gap of the frames before this one: a fall comes from there
    while (this.recent.length && t - this.recent[0].t > FALL_MS) this.recent.shift();
    // (the widest counts for no more than SPIKE over the second widest: a gap seen on one frame only may be
    // a landmark's jump)
    const gaps = this.recent.map(f => f.gap).sort((a, b) => b - a), high = Math.min(gaps[0] ?? 0, (gaps[1] ?? gaps[0] ?? 0) + SPIKE);
    this.recent.push(this.prev);
    // Closed after a fall from high enough: a pinch has begun
    if (!this.touched && index && gap <= CLOSED && high - gap >= DROP) this.touch = this.touched = true;
    // The tips have met: p is the floor of a fall that began high enough
    if (!p || !p.index || !index || gap < p.gap - STILL || p.gap > CLOSED || high - p.gap < DROP) return null;
    this.touch = !this.touched;
    this.armed = false;
    this.low = Math.min(p.gap, gap);
    return q ? (q.t + p.t) / 2 : p.t;
  }
}

// The hands of each frame, followed from one to the next by where their
// wrists are (the landmarker's left/right label flips between frames), each
// with its own pinch detector.
const SAME_HAND = 0.25;           // of the frame's width: this near a hand of the frame before, it is that hand
const FORGET_MS = 500;

export class Hands {
  constructor() { this.hands = []; }  // {x, y, t, detector, wide}

  // One frame at capture time t (ms): each hand's landmarks normalized to
  // the frame (where things are) and, where the model gives them, its world
  // landmarks (the gaps, in 3-D); aspect is the frame's width / height.
  // Returns {touches: [{x, y}] (pinches that began in this frame),
  // pinches: [{t, x, y}] (the same ones timed, a frame or two later),
  // spreads: [{x, y}] (the palms of hands whose fingers went apart in this
  // frame; each hand on its own), spread: 0..1 of the hand with its
  // fingers widest or null without a hand, gap: the
  // smallest thumb-to-index gap in palm sizes (for the readout) or null,
  // index: whether that hand's index tip is the one at its thumb, or null}
  push(t, landmarks, worldLandmarks, aspect) {
    this.hands = this.hands.filter(h => t - h.t < FORGET_MS);
    const free = new Set(this.hands), pinches = [], touches = [], spreads = [];
    let spread = null, gap = null, index = null;
    landmarks.forEach((lm, i) => {
      const world = worldLandmarks?.[i] ?? lm, wide = world === lm ? aspect : 1;
      let hand = null, near = SAME_HAND;
      for (const h of free) {
        const d = Math.hypot(h.x - lm[WRIST].x, (h.y - lm[WRIST].y) / aspect);
        if (d < near) [hand, near] = [h, d];
      }
      if (hand) free.delete(hand); else this.hands.push(hand = {detector: new PinchDetector()});
      Object.assign(hand, {x: lm[WRIST].x, y: lm[WRIST].y, t});
      const g = pinchGap(world, wide), tip = indexPinch(world, wide), pinched = hand.detector.push(t, g, tip);
      if (gap === null || g < gap) [gap, index] = [g, tip];
      if (hand.detector.touch) touches.push(pinchPoint(lm));
      if (pinched !== null) pinches.push({t: pinched, ...pinchPoint(lm)});
      const s = fingerSpread(world, wide);
      if (spread === null || s > spread) spread = s;
      if (!hand.wide && s > SPREAD_ON) { hand.wide = true; spreads.push(palmPoint(lm)); }
      else if (s < SPREAD_OFF) hand.wide = false;
    });
    return {touches, pinches, spreads, spread, gap, index};
  }
}
