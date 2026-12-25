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
const CLOSE = 0.35, OPEN = 0.55;  // palm sizes
const MAX_GAP_MS = 250;           // a hand unseen this long starts over

// The gap of one hand (21 landmarks, normalized to the frame; aspect is
// the frame's width / height), in palm sizes: the palm is its length or
// its width, whichever the camera sees larger
export function pinchGap(lm, aspect) {
  const d = (a, b) => Math.hypot((lm[a].x - lm[b].x) * aspect, lm[a].y - lm[b].y);
  return d(THUMB_TIP, INDEX_TIP) / Math.max(d(WRIST, MIDDLE_MCP), d(INDEX_MCP, PINKY_MCP));
}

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
