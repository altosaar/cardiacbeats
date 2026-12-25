// Pose worker: MediaPipe's pose landmarker (lite) on every camera frame
// (every other one where a pose takes over 17 ms), and how much of the picture changed since the last one, as the
// mean grey-level difference of 32×24 thumbnails with their overall
// brightness taken out (exposure steps are not motion).
//
// SPDX-License-Identifier: GPL-3.0-only

import {PoseLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {poseFeatures} from './gestures.js';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/pose_landmarker_lite@1/pose_landmarker_lite.task', import.meta.url).href;
const W = 32, H = 24;
const thumb = new OffscreenCanvas(W, H).getContext('2d', {willReadFrequently: true});
let landmarker = null, last = null;

function change(bitmap) {
  thumb.drawImage(bitmap, 0, 0, W, H);
  const d = thumb.getImageData(0, 0, W, H).data, grey = new Float32Array(W * H);
  let mean = 0;
  for (let i = 0; i < grey.length; i++) mean += grey[i] = 0.3 * d[4 * i] + 0.59 * d[4 * i + 1] + 0.11 * d[4 * i + 2];
  mean /= grey.length;
  let diff = 0;
  for (let i = 0; i < grey.length; i++) {
    grey[i] -= mean;
    if (last) diff += Math.abs(grey[i] - last[i]);
  }
  const out = last ? diff / grey.length : null;
  last = grey;
  return out;
}

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      landmarker = await PoseLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM, true), {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'VIDEO', numPoses: 1});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data;
  let features = null;
  const diff = change(bitmap);
  const lm = landmarker?.detectForVideo(bitmap, t).landmarks[0];
  if (lm) features = poseFeatures(lm, bitmap.width / bitmap.height);
  bitmap.close();
  self.postMessage({type: 'pose', features, diff, ms: performance.now() - t0});
};
