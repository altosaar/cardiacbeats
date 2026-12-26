// Face worker: per camera frame, MediaPipe's face landmarker, then
//   - ME-rPPG's input, exactly as the root's src/face-worker.js makes it: the
//     face mesh's bounding box, cut at full resolution and area-averaged to
//     36×36 RGB (roi.js), straight to the model worker through a port;
//   - the blendshape scores for gestures.js, and the outlines of the lips and
//     the face for view.js (normalized to the frame);
//   - how bright the face is (or, without one, the picture), 0..1.
// A worker of its own because the root's sends neither the scores of the lips
// nor their outline. It leaves out the root's pulse map.
//
// IMAGE mode: VIDEO mode smooths the landmarks over time, a frame behind
// the mouth.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {faceBox, areaResize} from '../../../src/roi.js';
import {LIPS_OUTER, LIPS_INNER, OVAL, SCORES} from './mesh.js';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
const MESH_POINTS = 468;
let landmarker = null, model = null;
const whole = new OffscreenCanvas(1, 1), wholeCtx = whole.getContext('2d', {willReadFrequently: true});
const small = new OffscreenCanvas(16, 12), smallCtx = small.getContext('2d', {willReadFrequently: true});

function cut(bitmap, {x, y, w, h}) {
  const cw = Math.round(w), ch = Math.round(h);
  if (whole.width !== cw || whole.height !== ch) [whole.width, whole.height] = [cw, ch];
  wholeCtx.drawImage(bitmap, x, y, w, h, 0, 0, cw, ch);
  return areaResize(wholeCtx.getImageData(0, 0, cw, ch).data, cw, ch);
}

const mean = a => { let s = 0; for (const v of a) s += v; return s / a.length; };
function brightness(bitmap) {
  smallCtx.drawImage(bitmap, 0, 0, 16, 12);
  return mean(smallCtx.getImageData(0, 0, 16, 12).data.filter((_, i) => i % 4 !== 3)) / 255;
}

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    model = data.port;
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM, true);
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'IMAGE', numFaces: 1, outputFaceBlendshapes: true});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data, frame = {w: bitmap.width, h: bitmap.height};
  let out = {scores: null}, crop = null, light = null;
  try {
    const found = landmarker.detect(bitmap), face = found.faceLandmarks[0];
    if (face) {
      const at = list => list.map(i => ({x: face[i].x, y: face[i].y}));
      out = {
        scores: Object.fromEntries(found.faceBlendshapes[0].categories.filter(c => SCORES.includes(c.categoryName)).map(c => [c.categoryName, c.score])),
        shape: {outer: at(LIPS_OUTER), inner: at(LIPS_INNER), oval: at(OVAL)},
      };
      const box = faceBox(face.slice(0, MESH_POINTS), frame.w, frame.h);
      if (box) crop = cut(bitmap, box);
    }
    light = crop ? mean(crop) : brightness(bitmap);
  } finally {
    bitmap.close();
    model.postMessage({t, crop}, crop ? [crop.buffer] : []);
    // Always an answer: the page sends the next frame when it has one
    self.postMessage({type: 'face', t, ms: performance.now() - t0, frame, light, ...out});
  }
};
