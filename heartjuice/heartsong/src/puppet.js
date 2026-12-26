// A made-up face and hand: what the workers would send for a given pose. The
// pointer plays them, and so do the tests. Pure module.
//
//   puppet({jaw, smile, pucker, brow, blink}, {w, h})     scores 0..1
//   puppetHand({x, y}, {w, h})     the index fingertip, in shares of the picture, unmirrored
//
// SPDX-License-Identifier: GPL-3.0-only

const CENTRE = {x: 0.5, y: 0.42}, TALL = 0.52, WIDE = 0.39;    // of the frame's height

export function puppet(pose = {}, frame = {w: 640, h: 480}) {
  const {jaw = 0, smile = 0, pucker = 0, brow = 0, blink = 0} = pose;
  const aspect = frame.w / frame.h, k = TALL / 0.58;
  // A point of the face: x to the picture's right, y down, in frame heights from its centre
  const at = (x, y) => ({x: CENTRE.x + k * x / aspect, y: CENTRE.y + k * y});
  const ring = (n, fn) => Array.from({length: n}, (_, i) => fn(2 * Math.PI * i / n));
  const half = 0.075 * (1 + 0.45 * smile - 0.5 * pucker), gap = 0.004 + 0.11 * jaw, lip = 0.018 + 0.012 * pucker;
  // Round from a corner by way of the lower lip; a smile lifts the corners
  const lips = (w, up, down) => ring(20, a => at(-w * Math.cos(a),
    0.13 + (Math.sin(a) > 0 ? down : up) * Math.sin(a) - 0.035 * smile * Math.cos(a) ** 2));
  const eye = side => ({centre: at(side * 0.09, -0.06), brow: ring(2, a => at(side * (0.09 + 0.045 * Math.cos(a)), -0.12 - 0.05 * brow))});
  return {
    type: 'face', ms: 0, frame, light: 0.5,
    scores: {jawOpen: jaw, mouthPucker: pucker, mouthFunnel: 0, mouthSmileLeft: smile, mouthSmileRight: smile,
      mouthStretchLeft: 0, mouthStretchRight: 0, browInnerUp: brow, eyeBlinkLeft: blink, eyeBlinkRight: blink},
    shape: {
      outer: lips(half + lip, lip + 0.35 * gap, lip + 0.75 * gap), inner: lips(half, 0.35 * gap, 0.75 * gap),
      oval: ring(36, a => at(0.5 * WIDE / k * Math.sin(a), -0.29 * Math.cos(a) + (Math.cos(a) < 0 ? 0.05 * jaw : 0))),
    },
    drawn: {eyes: [eye(-1), eye(1)], blink},
  };
}

// The 21 points of a pointing hand, from its index fingertip, in frame heights
const HAND = [[0.02, 0.27], [-0.03, 0.24], [-0.06, 0.2], [-0.045, 0.165], [-0.015, 0.15], [-0.01, 0.13], [-0.008, 0.075], [-0.003, 0.035], [0, 0],
  [0.02, 0.125], [0.022, 0.1], [0.02, 0.135], [0.018, 0.155], [0.045, 0.13], [0.047, 0.108], [0.043, 0.14], [0.04, 0.16], [0.067, 0.14],
  [0.069, 0.122], [0.064, 0.148], [0.06, 0.163]];
export const puppetHand = ({x, y}, frame = {w: 640, h: 480}) => {
  const side = x > 0.5 ? 1 : -1;
  return {type: 'hand', ms: 0, frame, points: HAND.map(([a, b]) => ({x: x + side * a * frame.h / frame.w, y: y + b}))};
};
