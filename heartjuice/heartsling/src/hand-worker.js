// Hand worker: MediaPipe's hand landmarker, one look per camera frame it is
// given. Posts every hand's landmarks; what they mean is hands.js's.
//
// SPDX-License-Identifier: GPL-3.0-only

import {HandLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/hand_landmarker@1/hand_landmarker.task', import.meta.url).href;
let landmarker = null;

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      landmarker = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM, true), {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'VIDEO', numHands: 2,
        // Below the defaults (0.5): to find a hand near the picture's edge, and to keep hold of a pinching one in front of a face
        minHandDetectionConfidence: 0.4, minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.35});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data, aspect = bitmap.width / bitmap.height;
  let hands = [];
  try {
    const found = landmarker.detectForVideo(bitmap, t);
    hands = found.landmarks.map((landmarks, i) => ({landmarks, world: found.worldLandmarks[i]}));
  } finally {
    bitmap.close();
    self.postMessage({type: 'hands', t, hands, aspect, ms: performance.now() - t0});
  }
};
