// Hand worker: MediaPipe's hand landmarker per camera frame; how far the
// fingers are spread (the widest hand), and the
// pinches of each hand (pinch.js), timed on the camera's clock as the face
// is, so the camera's delay cancels between a pinch and a beat.
//
// SPDX-License-Identifier: GPL-3.0-only

import {HandLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {PinchDetector, pinchGap, pinchPoint, fingerSpread, palmPoint} from './pinch.js';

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
  const aspect = bitmap.width / bitmap.height;
  let spread = null, at = null;
  found.landmarks.forEach((lm, i) => {
    const pinched = detectors[found.handedness[i][0].categoryName]?.push(t, pinchGap(lm, aspect));
    if (pinched != null) pinches.push({t: pinched, ...pinchPoint(lm)});
    const s = fingerSpread(lm, aspect);
    if (spread === null || s > spread) [spread, at] = [s, palmPoint(lm)];
  });
  bitmap.close();
  // spread: 0..1 for the hand with its fingers widest, at its palm; null without a hand
  self.postMessage({type: 'hands', seen: found.landmarks.length > 0, pinches, spread, at, ms: performance.now() - t0});
};
