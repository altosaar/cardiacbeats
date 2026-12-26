// Face worker: per camera frame, MediaPipe's face landmarker: the
// blendshape scores and the head's matrix for gestures.js, and the outlines
// of the lips and the face for view.js (normalized to the frame).
//
// IMAGE mode: VIDEO mode smooths the landmarks over time, a frame behind
// the mouth.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {LIPS_OUTER, LIPS_INNER, OVAL, SCORES} from './mesh.js';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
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
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data, frame = {w: bitmap.width, h: bitmap.height};
  let out = {scores: null};
  try {
    const found = landmarker.detect(bitmap), face = found.faceLandmarks[0];
    if (face) {
      const at = list => list.map(i => ({x: face[i].x, y: face[i].y}));
      out = {
        scores: Object.fromEntries(found.faceBlendshapes[0].categories.filter(c => SCORES.includes(c.categoryName)).map(c => [c.categoryName, c.score])),
        matrix: [...found.facialTransformationMatrixes[0].data],
        shape: {outer: at(LIPS_OUTER), inner: at(LIPS_INNER), oval: at(OVAL)},
      };
    }
  } finally {
    bitmap.close();
    // Always an answer: the page sends the next frame when it has one
    self.postMessage({type: 'face', t, ms: performance.now() - t0, frame, ...out});
  }
};
