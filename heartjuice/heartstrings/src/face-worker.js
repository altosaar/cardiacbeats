// Face worker: the root's (../../../src/face-worker.js) without what is not
// used here (pulse map, blendshapes), and with what is missing there: the
// face's outline, and how bright the picture is. ME-rPPG gets exactly the
// same input, by the same code (roi.js): the bounding box of the face mesh,
// cut at full resolution and area-averaged to 36×36, straight to the model
// worker through a port.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {faceBox, areaResize} from '../../../src/roi.js';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
const MESH_POINTS = 468;
// The outline of the face, once around
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

let landmarker = null, model = null;
const whole = new OffscreenCanvas(1, 1), wholeCtx = whole.getContext('2d', {willReadFrequently: true});
const small = new OffscreenCanvas(16, 12), smallCtx = small.getContext('2d', {willReadFrequently: true});

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    model = data.port;
    try {
      landmarker = await FaceLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM, true), {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'IMAGE', numFaces: 1});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
  } else if (data.type === 'frame') {
    const t0 = performance.now();
    let out = {input: null, face: null, light: null};
    try { out = process(data.bitmap); } catch (e) { out.message = String(e?.message || e); }
    const {input, ...rest} = out, {width, height} = data.bitmap;
    data.bitmap.close();
    model.postMessage({t: data.t, crop: input}, input ? [input.buffer] : []);
    self.postMessage({type: 'sample', t: data.t, width, height, ms: performance.now() - t0, ...rest});
  }
};

// How bright the picture is, 0..1
function brightness(bitmap) {
  smallCtx.drawImage(bitmap, 0, 0, 16, 12);
  const d = smallCtx.getImageData(0, 0, 16, 12).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return sum / (255 * d.length / 4);
}

function process(bitmap) {
  const light = brightness(bitmap), face = landmarker.detect(bitmap).faceLandmarks[0];
  const box = face && faceBox(face.slice(0, MESH_POINTS), bitmap.width, bitmap.height);
  if (!box) return {input: null, face: null, light};
  const {x, y, w, h} = box;
  if (whole.width !== w || whole.height !== h) [whole.width, whole.height] = [w, h];
  wholeCtx.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
  return {input: areaResize(wholeCtx.getImageData(0, 0, w, h).data, w, h), light,
    face: OVAL.map(i => ({x: face[i].x, y: face[i].y}))};
}
