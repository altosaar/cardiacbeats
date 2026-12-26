// Where the face is on the stage, from what the root's face worker sends
// (the points under the eyes, the mouth, the face's height), and whether a
// hand is over it. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {toStage} from './hands.js';

const WIDE = 0.76;                 // a face mesh's width in its heights
const HIDES = 5;                   // of a hand's 21 landmarks inside the face: it covers it

// {x, y, w, h} of the face in picture units, or null
export function faceOnStage({points, frame, faceHeight}, stage) {
  if (!points || !faceHeight) return null;
  const {eyes: {left, right}, mouth} = points, aspect = frame.w / frame.h, eyeY = (left.y + right.y) / 2;
  const c = toStage({x: (left.x + right.x + mouth.x) / 3, y: eyeY + 0.24 * (mouth.y - eyeY)}, aspect, stage);
  const h = faceHeight * Math.max(1, stage / aspect);
  return {...c, w: WIDE * h, h};
}

export const covers = (face, hands) => !!face && hands.some(({points}) =>
  points.filter(p => ((p.x - face.x) / (face.w / 2)) ** 2 + ((p.y - face.y) / (face.h / 2)) ** 2 < 1).length >= HIDES);
