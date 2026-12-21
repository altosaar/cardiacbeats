// Face worker: per camera frame, MediaPipe's face landmarker, then (roi.js)
//   - ME-rPPG's input: the bounding box of the face mesh, cut at full
//     resolution and area-averaged to 36×36 RGB in [0, 1], as ME-rPPG's
//     main.py, from this frame's landmarks (unsmoothed, as there);
//   - POS's skin means: the 96×96 masked crop, cut at full resolution,
//     masked, then resized (bilinear), in BeatFormer's preprocessing order.
//     One deviation: the mask polygons use the frame's smoothed landmarks
//     mapped into the crop, not landmarks detected again on the crop (that
//     would double the 15–19 ms per frame);
//   - each eye's openness for blinks.js, and the mouth's aspect ratio.
// IMAGE mode: VIDEO mode smooths the landmarks over time, which held the
// eye aspect ratio a frame behind painted lids, for 2 ms less per frame.
//
// SPDX-License-Identifier: GPL-3.0-only

import {FaceLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';
import {SIZE, KEEP, CUT, LandmarkSmoother, boundingRect, cropBox, skinMeans, faceBox, areaResize} from './roi.js';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;
const MESH_POINTS = 468;

// Eye Aspect Ratio landmarks (Soukupová & Čech 2016): corner, upper lid,
// upper lid, corner, lower lid, lower lid. Sides are the person's own; in
// an unmirrored camera frame their right eye is on the image's left.
const EYES = {
  right: [33, 160, 158, 133, 153, 144],
  left: [362, 385, 387, 263, 373, 380],
};

// Mouth: inner lips (upper, lower) and corners (left, right)
const MOUTH = [13, 14, 61, 291];

// (|p2 − p6| + |p3 − p5|) / (2 |p1 − p4|), in pixels so the aspect is true
function aspectRatio(points, [p1, p2, p3, p4, p5, p6], w, h) {
  const d = (a, b) => Math.hypot((points[a].x - points[b].x) * w, (points[a].y - points[b].y) * h);
  return (d(p2, p6) + d(p3, p5)) / (2 * d(p1, p4));
}

let landmarker = null, first = null;
const smoother = new LandmarkSmoother();
const crop = new OffscreenCanvas(1, 1), cropCtx = crop.getContext('2d');
const mask = new OffscreenCanvas(1, 1), maskCtx = mask.getContext('2d');
const small = new OffscreenCanvas(SIZE, SIZE), smallCtx = small.getContext('2d', {willReadFrequently: true});
const whole = new OffscreenCanvas(1, 1), wholeCtx = whole.getContext('2d', {willReadFrequently: true});

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM, true);
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, runningMode: 'IMAGE', numFaces: 1});
      self.postMessage({type: 'ready'});
    } catch (e) {
      self.postMessage({type: 'error', message: String(e?.message || e)});
    }
  } else if (data.type === 'reset') {
    // The window started over: a new box size from the next face
    smoother.reset();
    first = null;
  } else if (data.type === 'frame') {
    const t0 = performance.now();
    const out = process(data.bitmap);
    data.bitmap.close();
    self.postMessage({type: 'sample', t: data.t, ms: performance.now() - t0, ...out},
      out.input ? [out.input.buffer] : []);
  }
};

function process(bitmap) {
  const face = landmarker.detect(bitmap).faceLandmarks[0];
  if (!face) return {pos: null, input: null, ear: null, mar: null};
  const {width: w, height: h} = bitmap;
  const ear = {left: aspectRatio(face, EYES.left, w, h), right: aspectRatio(face, EYES.right, w, h)};
  const d = (a, b) => Math.hypot((face[a].x - face[b].x) * w, (face[a].y - face[b].y) * h);
  const mar = d(MOUTH[0], MOUTH[1]) / d(MOUTH[2], MOUTH[3]);    // lip gap / mouth width
  // ME-rPPG: the face mesh's bounding box at full resolution, area-averaged
  const fb = faceBox(face.slice(0, MESH_POINTS), w, h);
  let input = null;
  if (fb) {
    if (whole.width !== fb.w || whole.height !== fb.h) [whole.width, whole.height] = [fb.w, fb.h];
    wholeCtx.drawImage(bitmap, fb.x, fb.y, fb.w, fb.h, 0, 0, fb.w, fb.h);
    input = areaResize(wholeCtx.getImageData(0, 0, fb.w, fb.h).data, fb.w, fb.h);
  }

  // POS: the skin of a 96×96 masked crop
  const points = smoother.push(face.slice(0, MESH_POINTS).map(p => [p.x * w, p.y * h]));
  first ??= boundingRect(points);
  const box = cropBox(points, first, w, h);
  const side = box.side;
  if (crop.width !== side) crop.width = crop.height = mask.width = mask.height = side;

  // Mask: the union of the face polygons, minus lips and eyes (cv2.fillPoly
  // fills self-intersecting polygons even-odd)
  maskCtx.globalCompositeOperation = 'source-over';
  maskCtx.clearRect(0, 0, side, side);
  const fill = (poly, op) => {
    const path = new Path2D();
    poly.forEach((i, k) => path[k ? 'lineTo' : 'moveTo'](points[i][0] - box.x, points[i][1] - box.y));
    path.closePath();
    maskCtx.globalCompositeOperation = op;
    maskCtx.fill(path, 'evenodd');
  };
  maskCtx.fillStyle = '#fff';
  KEEP.forEach(p => fill(p, 'source-over'));
  CUT.forEach(p => fill(p, 'destination-out'));

  cropCtx.globalCompositeOperation = 'source-over';
  cropCtx.drawImage(bitmap, box.x, box.y, side, side, 0, 0, side, side);
  cropCtx.globalCompositeOperation = 'destination-in';
  cropCtx.drawImage(mask, 0, 0);

  // Masked pixels are 0: resize over black
  smallCtx.fillStyle = '#000';
  smallCtx.fillRect(0, 0, SIZE, SIZE);
  smallCtx.imageSmoothingQuality = 'low';
  smallCtx.drawImage(crop, 0, 0, side, side, 0, 0, SIZE, SIZE);
  const means = skinMeans(smallCtx.getImageData(0, 0, SIZE, SIZE).data);
  const ok = means.pos && input;
  return {
    pos: ok ? means.pos : null,
    input: ok ? input : null,
    ear,
    mar,
    box: fb && {...fb, frameW: w, frameH: h},
    skin: means.skin,
  };
}
