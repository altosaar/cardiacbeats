// What a hand does (hand-worker.js): a pinch, and how far its fingers are
// spread. Both are measured on the hand's 3-D landmarks (MediaPipe's world
// landmarks) in palm sizes, so they hold at any distance from the camera
// and however the hand is turned.
//
// A pinch, thumb tip to index tip, timed between camera frames: the tap of
// a hand that cannot reach the keyboard (the other is on the carotid). It
// is found by the shape of the gap over time, not by fixed levels, since
// hands differ in how far they open and how close two tips can read: the
// gap falls by at least DROP from its highest of the last FALL_MS (a pinch
// is quick; a hand that closes slowly is not one), to under CLOSED, and
// stops falling: the tips have met. They met between the
// last falling frame and the one before it, so the pinch is timed halfway
// (within half a frame, 17 ms, and unbiased). The next pinch needs the gap
// to rise by RISE first. A hand that stays closed (the one on the neck)
// never pinches. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

// MediaPipe hand landmarks
const WRIST = 0, THUMB_TIP = 4, INDEX_MCP = 5, INDEX_TIP = 8, MIDDLE_MCP = 9, PINKY_MCP = 17;
const TIPS = [4, 8, 12, 16, 20];
// Fingers apart: the mean gap between neighbouring tips, in palm sizes,
// from fingers together to fully splayed
const SPREAD_FROM = 0.3, SPREAD_TO = 0.65;
// Palm sizes: tips that touch read about 0.2, a relaxed open hand 0.5 or more
const DROP = 0.15, CLOSED = 0.42, RISE = 0.1;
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

// How far apart the fingers of one hand are, 0 (together, or a fist) to 1
// (splayed): the mean gap between neighbouring fingertips, thumb to little
// finger, in palm sizes
export function fingerSpread(lm, aspect = 1) {
  let sum = 0;
  for (let i = 1; i < TIPS.length; i++) sum += dist(lm, TIPS[i], TIPS[i - 1], aspect);
  const gap = sum / (TIPS.length - 1) / palm(lm, aspect);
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
  }

  // One frame of one hand: capture time t (ms) and its gap. Returns the
  // time of a pinch, or null
  push(t, gap) {
    if (this.prev && t - this.prev.t > MAX_GAP_MS) this.reset();
    const p = this.prev, q = this.before;
    this.before = p;
    this.prev = {t, gap};
    if (!this.armed) {
      this.low = Math.min(this.low, gap);
      if (gap > this.low + RISE) [this.armed, this.recent] = [true, [this.prev]];
      return null;
    }
    this.recent.push(this.prev);
    while (t - this.recent[0].t > FALL_MS) this.recent.shift();
    const high = Math.max(...this.recent.map(f => f.gap));
    // The tips have met: p is the floor of a fall that began high enough
    if (!p || gap < p.gap - STILL || p.gap > CLOSED || high - p.gap < DROP) return null;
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
  constructor() { this.hands = []; }  // {x, y, t, detector}

  // One frame at capture time t (ms): each hand's landmarks normalized to
  // the frame (where things are) and, where the model gives them, its world
  // landmarks (the gaps, in 3-D); aspect is the frame's width / height.
  // Returns {pinches: [{t, x, y}], spread: 0..1 of the hand with its
  // fingers widest or null without a hand, at: that hand's palm, gap: the
  // smallest thumb-to-index gap in palm sizes (for the readout) or null}
  push(t, landmarks, worldLandmarks, aspect) {
    this.hands = this.hands.filter(h => t - h.t < FORGET_MS);
    const free = new Set(this.hands), pinches = [];
    let spread = null, at = null, gap = null;
    landmarks.forEach((lm, i) => {
      const world = worldLandmarks?.[i] ?? lm, wide = world === lm ? aspect : 1;
      let hand = null, near = SAME_HAND;
      for (const h of free) {
        const d = Math.hypot(h.x - lm[WRIST].x, (h.y - lm[WRIST].y) / aspect);
        if (d < near) [hand, near] = [h, d];
      }
      if (hand) free.delete(hand); else this.hands.push(hand = {detector: new PinchDetector()});
      Object.assign(hand, {x: lm[WRIST].x, y: lm[WRIST].y, t});
      const g = pinchGap(world, wide), pinched = hand.detector.push(t, g);
      if (gap === null || g < gap) gap = g;
      if (pinched !== null) pinches.push({t: pinched, ...pinchPoint(lm)});
      const s = fingerSpread(world, wide);
      if (spread === null || s > spread) [spread, at] = [s, palmPoint(lm)];
    });
    return {pinches, spread, at, gap};
  }
}
