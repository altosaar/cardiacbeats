// What a hand does (hand-worker.js): a pinch, and how far its fingers are
// spread.
//
// A pinch, thumb tip to index tip, timed between camera frames: the tap of
// a hand that cannot reach the keyboard (the other is on the carotid). The
// gap between the tips is measured in palm sizes, so it holds at any
// distance from the camera. A pinch is the gap closing below CLOSE after
// having been above OPEN; its time is where the gap crossed CLOSE, on the
// line between the two frames around it. A hand that stays closed (the one
// on the neck) never pinches. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

// MediaPipe hand landmarks
const WRIST = 0, THUMB_TIP = 4, INDEX_MCP = 5, INDEX_TIP = 8, MIDDLE_MCP = 9, PINKY_MCP = 17;
const TIPS = [4, 8, 12, 16, 20];
// Fingers apart: the mean gap between neighbouring tips, in palm sizes,
// from fingers together to fully splayed
const SPREAD_FROM = 0.3, SPREAD_TO = 0.65;
const CLOSE = 0.35, OPEN = 0.55;  // palm sizes
const MAX_GAP_MS = 250;           // a hand unseen this long starts over

// The gap between thumb and index tips of one hand (21 landmarks,
// normalized to the frame; aspect is the frame's width / height), in palm
// sizes
export function pinchGap(lm, aspect) {
  return Math.hypot((lm[THUMB_TIP].x - lm[INDEX_TIP].x) * aspect, lm[THUMB_TIP].y - lm[INDEX_TIP].y) / palm(lm, aspect);
}

// The palm's size on the picture: its length or its width, whichever the
// camera sees larger
const palm = (lm, aspect) => {
  const d = (a, b) => Math.hypot((lm[a].x - lm[b].x) * aspect, lm[a].y - lm[b].y);
  return Math.max(d(WRIST, MIDDLE_MCP), d(INDEX_MCP, PINKY_MCP));
};

// How far apart the fingers of one hand are, 0 (together, or a fist) to 1
// (splayed): the mean gap between neighbouring fingertips, thumb to little
// finger, in palm sizes
export function fingerSpread(lm, aspect) {
  let sum = 0;
  for (let i = 1; i < TIPS.length; i++) sum += Math.hypot((lm[TIPS[i]].x - lm[TIPS[i - 1]].x) * aspect, lm[TIPS[i]].y - lm[TIPS[i - 1]].y);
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
    this.open = false;
  }

  // One frame of one hand: capture time t (ms) and its gap. Returns the
  // time of a pinch, or null
  push(t, gap) {
    if (this.prev && t - this.prev.t > MAX_GAP_MS) this.reset();
    const p = this.prev;
    this.prev = {t, gap};
    if (gap >= OPEN) this.open = true;
    if (gap >= CLOSE || !this.open) return null;
    this.open = false;
    return p.t + (t - p.t) * (p.gap - CLOSE) / (p.gap - gap);
  }
}
