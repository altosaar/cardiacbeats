// Hand worker: MediaPipe's hand landmarker per camera frame; how far the
// fingers are spread (the widest hand), and the
// pinches of each hand (pinch.js), timed on the camera's clock as the face
// is, so the camera's delay cancels between a pinch and a beat.
//
// SPDX-License-Identifier: GPL-3.0-only

import {HandLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {Hands} from './pinch.js';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/hand_landmarker@1/hand_landmarker.task', import.meta.url).href;
let landmarker = null;
const hands = new Hands();

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      landmarker = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM, true), {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'VIDEO', numHands: 2,
        // Below the defaults (0.5), to keep hold of a pinching hand in front of a face or a neck. Finding a
        // hand stays at 0.5: at 0.35 a picture without hands took 40 ms a look, not 22, and the face worker
        // missed frames
        minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.35});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data;
  const found = landmarker.detectForVideo(bitmap, t);
  const out = hands.push(t, found.landmarks, found.worldLandmarks, bitmap.width / bitmap.height);
  bitmap.close();
  // pinches: [{t, x, y}]; spread: 0..1 for the hand with its fingers widest, at its palm; null without a hand
  self.postMessage({type: 'hands', seen: found.landmarks.length > 0, ...out, ms: performance.now() - t0});
};
