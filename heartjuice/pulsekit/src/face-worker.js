// Face worker: per camera frame, MediaPipe's face landmarker, then
//   - ME-rPPG's input, exactly as the root's src/face-worker.js makes it: the
//     bounding box of the face mesh, cut at full resolution and area-averaged
//     to 36×36 RGB (roi.js). It goes straight to the model worker by a port;
//   - for the page: the blendshape scores the drums need, the head's turn,
//     where the pads sit, the face's outline, and how bright the face is.
//
// A worker of its own because the root's does not send jawOpen, the smile, the
// pucker or the head's matrix. It makes no pulse map. IMAGE mode, as there.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {faceBox, areaResize} from '../../../src/roi.js';
import {yawOf} from './gestures.js';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
const MESH_POINTS = 468;
export const SCORES = ['jawOpen', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'eyeBlinkLeft', 'eyeBlinkRight',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthPucker'];
// Landmarks: sides are the person's own
const LIPS = [13, 14], CORNERS = [61, 291], EYES = {left: [263, 362], right: [33, 133]}, BROWS = {left: 334, right: 105},
  CHEEKS = {left: 425, right: 205}, EDGES = [234, 454], CHIN = 152;
// The face's outline in the mesh, in order around it (as roi.js)
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149,
  150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

let landmarker = null, model = null;
const whole = new OffscreenCanvas(1, 1), wholeCtx = whole.getContext('2d', {willReadFrequently: true});
const tiny = new OffscreenCanvas(16, 12), tinyCtx = tiny.getContext('2d', {willReadFrequently: true});

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    model = data.port;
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
    const found = landmarker.detect(data.bitmap), face = found.faceLandmarks[0], sample = face ? read(found, w, h) : null;
    // The drums do not wait for the crop
    self.postMessage({type: 'sample', t: data.t, ms: performance.now() - t0, sample});
    const box = face ? faceBox(face.slice(0, MESH_POINTS), w, h) : null, crop = box ? cut(data.bitmap, box) : null;
    const light = crop ? luma(crop, 3, 1) : seen(data.bitmap);
    model.postMessage({t: data.t, crop}, crop ? [crop.buffer] : []);
    data.bitmap.close();
    self.postMessage({type: 'done', t: data.t, light, ms: performance.now() - t0});
  }
};

function cut(bitmap, {x, y, w, h}) {
  if (whole.width !== w || whole.height !== h) [whole.width, whole.height] = [w, h];
  wholeCtx.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
  return areaResize(wholeCtx.getImageData(0, 0, w, h).data, w, h);
}

// Mean brightness, 0..1
function luma(d, stride, top) {
  let s = 0;
  for (let i = 0; i < d.length; i += stride) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return s / (d.length / stride) / top;
}
function seen(bitmap) {
  tinyCtx.drawImage(bitmap, 0, 0, 16, 12);
  return luma(tinyCtx.getImageData(0, 0, 16, 12).data, 4, 255);
}

function read(found, w, h) {
  const face = found.faceLandmarks[0], scores = {};
  for (const c of found.faceBlendshapes[0].categories) if (SCORES.includes(c.categoryName)) scores[c.categoryName] = c.score;
  const at = i => ({x: face[i].x, y: face[i].y});
  const mid = (a, b) => ({x: (face[a].x + face[b].x) / 2, y: (face[a].y + face[b].y) / 2});
  const d = (a, b) => Math.hypot((face[a].x - face[b].x) * w, (face[a].y - face[b].y) * h) / h;
  return {scores, yaw: yawOf(found.facialTransformationMatrixes[0].data), frame: {w, h},
    points: {mouth: mid(...LIPS), eyes: {left: mid(...EYES.left), right: mid(...EYES.right)},
      brows: {left: at(BROWS.left), right: at(BROWS.right)}, cheeks: {left: at(CHEEKS.left), right: at(CHEEKS.right)}, chin: at(CHIN),
      oval: OVAL.map(at), mouthW: d(...CORNERS), mouthH: d(...LIPS), faceW: d(...EDGES)}};
}
