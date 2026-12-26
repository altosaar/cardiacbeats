// Face worker: per camera frame, MediaPipe's face landmarker, then (roi.js)
//   - ME-rPPG's input: the bounding box of the face mesh, cut at full
//     resolution and area-averaged to 36×36 RGB in [0, 1], as ME-rPPG's
//     main.py, from this frame's landmarks (unsmoothed, as there). It goes
//     straight to the model worker through a port, not by way of the page,
//     whose drawing would hold it up;
//   - the pulse map (pulsemap.js), as the picture to draw: of a crop of
//     its own, from the face box held steady (roi.js BoxFilter), so the
//     picture does not jump and each cell stays on the same skin; only
//     cells inside the face's outline are tinted;
//   - each eye's openness for blinks.js and the eyebrows for gestures.js,
//     from the landmarker's blendshape scores (0.5 ms a frame), the
//     mouth's aspect ratio, and where the eyes, brows and mouth are, for
//     the page's sprites.

// IMAGE mode: VIDEO mode smooths the landmarks over time, a frame behind
// a closing lid, for 2 ms less per frame.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {faceBox, areaResize, BoxFilter, faceMask} from './roi.js';
import {PulseMap, renderPulseMap} from './pulsemap.js';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
const MESH_POINTS = 468;

// Mouth: inner lips (upper, lower) and corners (left, right)
const MOUTH = [13, 14, 61, 291];
// Where the page draws: under each eye and over each brow (the person's own sides)
const LOWER_LID = {left: 374, right: 145}, BROW = {left: 334, right: 105};

// The blendshape scores used, 0..1. Sides are the person's own
const SCORES = ['eyeBlinkLeft', 'eyeBlinkRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'browDownLeft', 'browDownRight'];

let landmarker = null, model = null;
const pulse = new PulseMap(), steady = new BoxFilter();
const whole = new OffscreenCanvas(1, 1), wholeCtx = whole.getContext('2d', {willReadFrequently: true});

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    model = data.port;
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM, true);
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'IMAGE', numFaces: 1,
        outputFaceBlendshapes: true});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
  } else if (data.type === 'frame') {
    const t0 = performance.now();
    const {input, map, ...out} = process(data.bitmap, data.t);
    data.bitmap.close();
    model.postMessage({t: data.t, crop: input}, input ? [input.buffer] : []);
    self.postMessage({type: 'sample', t: data.t, ms: performance.now() - t0, map, ...out}, map ? [map.buffer] : []);
  }
};

// The box (in frame pixels, inside the frame) cut at full resolution and
// area-averaged to 36×36
function cut(bitmap, {x, y, w, h}) {
  const cw = Math.round(w), ch = Math.round(h);
  if (whole.width !== cw || whole.height !== ch) [whole.width, whole.height] = [cw, ch];
  wholeCtx.drawImage(bitmap, x, y, w, h, 0, 0, cw, ch);
  return areaResize(wholeCtx.getImageData(0, 0, cw, ch).data, cw, ch);
}

function process(bitmap, t) {
  const found = landmarker.detect(bitmap), face = found.faceLandmarks[0];
  if (!face) return {input: null, map: null, eyes: null, brows: null, mar: null, points: null};
  const {width: w, height: h} = bitmap;
  const score = {};
  for (const c of found.faceBlendshapes[0].categories) if (SCORES.includes(c.categoryName)) score[c.categoryName] = c.score;
  const eyes = {left: 1 - score.eyeBlinkLeft, right: 1 - score.eyeBlinkRight};
  // Raised by the inner or the outer ends, whichever is higher; drawn down in a frown
  // Raised eyebrows go up along their length: the inner and the outer scores together, not whichever is higher
  const brows = {up: (score.browInnerUp + (score.browOuterUpLeft + score.browOuterUpRight) / 2) / 2,
    down: (score.browDownLeft + score.browDownRight) / 2};
  const d = (a, b) => Math.hypot((face[a].x - face[b].x) * w, (face[a].y - face[b].y) * h);
  const mar = d(MOUTH[0], MOUTH[1]) / d(MOUTH[2], MOUTH[3]);    // lip gap / mouth width
  // ME-rPPG: the face mesh's bounding box at full resolution, area-averaged
  const fb = faceBox(face.slice(0, MESH_POINTS), w, h);
  const at = i => ({x: face[i].x, y: face[i].y});
  const points = {eyes: {left: at(LOWER_LID.left), right: at(LOWER_LID.right)}, brows: {left: at(BROW.left), right: at(BROW.right)},
    mouth: {x: (face[MOUTH[2]].x + face[MOUTH[3]].x) / 2, y: (face[MOUTH[0]].y + face[MOUTH[1]].y) / 2,
      w: Math.abs(face[MOUTH[3]].x - face[MOUTH[2]].x), h: Math.abs(face[MOUTH[1]].y - face[MOUTH[0]].y)}};
  const frame = {w, h};
  if (!fb) return {input: null, map: null, eyes, brows, mar, points, frame};
  // The picture: the steady box, kept inside the frame
  const sb = steady.push(t, fb, w);
  sb.x = Math.max(0, Math.min(w - sb.w, sb.x));
  sb.y = Math.max(0, Math.min(h - sb.h, sb.y));
  const crop = cut(bitmap, sb);
  return {input: cut(bitmap, fb), map: renderPulseMap(crop, pulse.push(t, crop, faceMask(face, sb, w, h))), eyes, brows, mar, points, frame, faceHeight: fb.h / h};
}
