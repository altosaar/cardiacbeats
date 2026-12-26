// A made-up face: what the face worker would send for a given pose. The
// pointer plays it, and so do the tests. Pure module.
//
//   puppet({jaw, pitch, roll, yaw, smile, pucker, brow, blink}, {w, h})
//
// jaw, smile, pucker, brow, blink are scores 0..1; angles in degrees as in
// gestures.js headAngles.
//
// SPDX-License-Identifier: GPL-3.0-only

const RAD = Math.PI / 180;

// headAngles' inverse, column by column
export function headMatrix({pitch = 0, yaw = 0, roll = 0}) {
  const [p, y, r] = [pitch, yaw, roll].map(a => a * RAD);
  const [sp, cp, sy, cy, sr, cr] = [Math.sin(p), Math.cos(p), Math.sin(y), Math.cos(y), Math.sin(r), Math.cos(r)];
  // Yaw about y, after pitch about x, after roll about z
  const rows = [[cr, -sr, 0], [cp * sr, cp * cr, sp], [-sp * sr, -sp * cr, cp]];
  const x = rows[0].map((v, i) => cy * v + sy * rows[2][i]), z = rows[0].map((v, i) => -sy * v + cy * rows[2][i]);
  return [0, 1, 2].flatMap(c => [x[c], rows[1][c], z[c], 0]).concat([0, 0, -40, 1]);
}

const CENTRE = {x: 0.5, y: 0.5}, TALL = 0.58, WIDE = 0.43;    // of the frame's height

export function puppet(pose = {}, frame = {w: 640, h: 480}) {
  const {jaw = 0, pitch = 0, roll = 0, yaw = 0, smile = 0, pucker = 0, brow = 0, blink = 0} = pose;
  const aspect = frame.w / frame.h, [s, c] = [Math.sin(roll * RAD), Math.cos(roll * RAD)];
  // A point of the face: x to the picture's right, y down, in frame heights from its centre
  const at = (x, y) => ({x: CENTRE.x + (c * x + s * y) / aspect, y: CENTRE.y - s * x + c * y});
  const nod = -0.0035 * pitch, turn = 0.0028 * yaw;       // features move over the face as it turns
  const ring = (n, fn) => Array.from({length: n}, (_, k) => fn(2 * Math.PI * k / n));
  const half = 0.075 * (1 + 0.45 * smile - 0.5 * pucker), gap = 0.004 + 0.11 * jaw, lip = 0.018 + 0.012 * pucker;
  const mouthY = 0.13 + nod;
  // Round from a corner by way of the lower lip; a smile lifts the corners
  const lips = (w, up, down) => ring(20, a => at(turn - w * Math.cos(a),
    mouthY + (Math.sin(a) > 0 ? down : up) * Math.sin(a) - 0.035 * smile * Math.cos(a) ** 2));
  const eye = side => ({centre: at(turn + side * 0.09, -0.06 + nod), brow: ring(2, a => at(turn + side * (0.09 + 0.045 * Math.cos(a)), -0.12 - 0.05 * brow + nod))});
  return {
    type: 'face', ms: 0, frame,
    scores: {jawOpen: jaw, mouthPucker: pucker, mouthFunnel: 0, mouthSmileLeft: smile, mouthSmileRight: smile,
      mouthStretchLeft: 0, mouthStretchRight: 0, browInnerUp: brow, eyeBlinkLeft: blink, eyeBlinkRight: blink},
    matrix: headMatrix({pitch, yaw, roll}),
    shape: {
      outer: lips(half + lip, lip + 0.35 * gap, lip + 0.75 * gap), inner: lips(half, 0.35 * gap, 0.75 * gap),
      oval: ring(36, a => at(0.5 * WIDE * Math.sin(a), -(0.5 * TALL) * Math.cos(a) + (Math.cos(a) < 0 ? 0.05 * jaw : 0))),
    },
    drawn: {eyes: [eye(-1), eye(1)], blink},
  };
}
