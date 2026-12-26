// Hand worker (as juice/airharp's): MediaPipe's hand landmarker, once per camera frame. It sends
// the landmarks as they are; harp.js, on the page, decides what they mean.
//
// The model must keep up with the camera, or fast hands are seen at every
// second frame. On a graphics card it does (14 ms a frame with a hand in
// sight, M1 Max); without one that path takes 80 ms or more. So it is
// tried on blank frames first, and kept if it is quick. On the processor,
// a landmarker for two hands goes on looking for the second one on every
// frame (22 ms on top of 18): while one hand is in sight, one for a single
// hand follows it, and the other only looks, every so often and after that
// frame is answered, whether there is a second.
//
// SPDX-License-Identifier: GPL-3.0-only

import {HandLandmarker, FilesetResolver} from '../../../vendor/tasks-vision@1.0.1/vision_bundle.mjs';

const WASM = new URL('../../../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../../../vendor/hand_landmarker@1/hand_landmarker.task', import.meta.url).href;
const TRY_FRAMES = 8, QUICK_MS = 16;
const LOOK_MS = 700;             // how often a second hand is looked for while one plays
let both = null, single = null;  // landmarkers for two hands and for one (processor only)
const APART = 0.1;               // of the picture: wrists nearer than this are one hand found twice
let delegate = 'CPU', alone = false, looked = -Infinity, blank = null;

async function make(delegate, numHands) {
  // The library clears this after each use, and its own import, once cached, does not set it again
  self.ModuleFactory = (await import(`${WASM}/vision_wasm_module_internal.js`)).default;
  return HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM, true), {
    baseOptions: {modelAssetPath: MODEL, delegate}, runningMode: 'VIDEO', numHands,
    // Below the default (0.5), to keep hold of a hand blurred by a fast sweep; finding one stays at 0.5
    minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.35});
}

// The landmarker on the graphics card, or null where that is slow or fails
async function quickOne() {
  let made = null;
  try {
    // Drawing done in software says so; the test below would take a second to find out
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info');
    if (!gl || /swiftshader|llvmpipe|software|basic render/i.test(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '')) return null;
    made = await make('GPU', 2);
    const blank = new OffscreenCanvas(640, 480), times = [];
    blank.getContext('2d').fillRect(0, 0, 640, 480);
    for (let k = 0; k < TRY_FRAMES; k++) {
      const t0 = performance.now(), bitmap = await createImageBitmap(blank);
      made.detectForVideo(bitmap, k + 1);
      bitmap.close();
      times.push(performance.now() - t0);
    }
    // The first frames compile its shaders
    if (times.slice(TRY_FRAMES >> 1).sort((a, b) => a - b)[TRY_FRAMES >> 2] <= QUICK_MS) return made;
  } catch { /* no such path here */ }
  made?.close();
  return null;
}

const two = ({landmarks: [a, b]}) => b && Math.hypot(a[0].x - b[0].x, a[0].y - b[0].y) > APART;

function detect(bitmap, t) {
  if (single && alone) {
    const found = single.detectForVideo(bitmap, t);
    alone = found.landmarks.length === 1;
    return found;
  }
  const found = both.detectForVideo(bitmap, t);
  alone = found.landmarks.length > 0 && !two(found);
  looked = t;
  return found;
}

// After a frame of a lone hand: is there another?
function look(bitmap, t) {
  if (!single || !alone || t - looked < LOOK_MS) return;
  looked = t;
  if (!two(both.detectForVideo(bitmap, t))) return;
  alone = false;
  // The landmarker left behind forgets where its hand was: it would look there when it is used again
  blank ??= new OffscreenCanvas(64, 48);
  blank.getContext('2d').fillRect(0, 0, 64, 48);
  single.detectForVideo(blank, t + 0.01);
}

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      both = data.delegate === 'CPU' ? null : await quickOne();
      if (both) delegate = 'GPU';
      else [both, single] = [await make('CPU', 2), await make('CPU', 1)];
      self.postMessage({type: 'ready', delegate});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
    return;
  }
  const t0 = performance.now(), {bitmap, t} = data;
  let found = {landmarks: [], worldLandmarks: []}, message = null;
  try { found = detect(bitmap, t); } catch (e) { message = String(e?.message || e); }
  const {width, height} = bitmap;
  self.postMessage({type: 'hands', t, width, height, landmarks: found.landmarks, worldLandmarks: found.worldLandmarks,
    ms: performance.now() - t0, message});
  try { look(bitmap, t); } catch { /* the next frame tells */ }
  bitmap.close();
};
