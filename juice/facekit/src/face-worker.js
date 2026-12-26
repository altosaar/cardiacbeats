// Face worker: per camera frame, MediaPipe's face landmarker → the
// blendshape scores the drums need, the head's turn, the face's height and
// where the pads sit. IMAGE mode: VIDEO mode smooths the landmarks over
// time, a frame behind a closing lid.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {yawOf} from './gestures.js';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
export const SCORES = ['jawOpen', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'eyeBlinkLeft', 'eyeBlinkRight',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthPucker'];
// Landmarks: sides are the person's own
const LIPS = [13, 14], CORNERS = [61, 291], EYES = {left: [263, 362], right: [33, 133]}, BROWS = {left: 334, right: 105},
  CHEEKS = {left: 425, right: 205}, TOP = 10, CHIN = 152, EDGES = [234, 454];

let landmarker = null;

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM, true);
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'IMAGE', numFaces: 1,
        outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
  } else if (data.type === 'frame') {
    const t0 = performance.now(), {width: w, height: h} = data.bitmap;
    const sample = read(landmarker.detect(data.bitmap), w, h);
    data.bitmap.close();
    self.postMessage({type: 'sample', t: data.t, ms: performance.now() - t0, sample});
  }
};

function read(found, w, h) {
  const face = found.faceLandmarks[0];
  if (!face) return null;
  const scores = {};
  for (const c of found.faceBlendshapes[0].categories) if (SCORES.includes(c.categoryName)) scores[c.categoryName] = c.score;
  const at = i => ({x: face[i].x, y: face[i].y});
  const mid = (a, b) => ({x: (face[a].x + face[b].x) / 2, y: (face[a].y + face[b].y) / 2});
  const d = (a, b) => Math.hypot((face[a].x - face[b].x) * w, (face[a].y - face[b].y) * h) / h;
  return {scores, yaw: yawOf(found.facialTransformationMatrixes[0].data), faceHeight: d(TOP, CHIN), frame: {w, h},
    points: {mouth: mid(...LIPS), eyes: {left: mid(...EYES.left), right: mid(...EYES.right)},
      brows: {left: at(BROWS.left), right: at(BROWS.right)}, cheeks: {left: at(CHEEKS.left), right: at(CHEEKS.right)},
      mouthW: d(...CORNERS), mouthH: d(...LIPS), faceW: d(...EDGES)}};
}
