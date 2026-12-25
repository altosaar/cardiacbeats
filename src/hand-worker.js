// Hand worker: MediaPipe's hand landmarker per camera frame, and the
// pinches of each hand (pinch.js), timed on the camera's clock as the face
// is, so the camera's delay cancels between a pinch and a beat.
//
// SPDX-License-Identifier: GPL-3.0-only

import {HandLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {PinchDetector, pinchGap, pinchPoint} from './pinch.js';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/hand_landmarker@1/hand_landmarker.task', import.meta.url).href;
let landmarker = null;
const detectors = {Left: new PinchDetector(), Right: new PinchDetector()};

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      landmarker = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM, true), {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'VIDEO', numHands: 2});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data;
  const found = landmarker.detectForVideo(bitmap, t), pinches = [];
  found.landmarks.forEach((lm, i) => {
    const at = detectors[found.handedness[i][0].categoryName]?.push(t, pinchGap(lm, bitmap.width / bitmap.height));
    if (at != null) pinches.push({t: at, ...pinchPoint(lm)});
  });
  bitmap.close();
  self.postMessage({type: 'hands', seen: found.landmarks.length > 0, pinches, ms: performance.now() - t0});
};
