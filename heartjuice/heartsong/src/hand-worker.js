// Hand worker: MediaPipe's hand landmarker, for one hand: its 21 points,
// normalized to the frame. One, because a landmarker for two goes on looking
// for the second on every frame, and the face's frames must not wait.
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
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'VIDEO', numHands: 1,
        // Below the defaults (0.5): to find a hand near the picture's edge, and to keep hold of a moving one
        minHandDetectionConfidence: 0.4, minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.35});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data, frame = {w: bitmap.width, h: bitmap.height};
  let points = null;
  try { points = landmarker.detectForVideo(bitmap, t).landmarks[0]?.map(({x, y}) => ({x, y})) ?? null; } catch { /* the next frame tells */ }
  bitmap.close();
  self.postMessage({type: 'hand', t, ms: performance.now() - t0, frame, points});
};
