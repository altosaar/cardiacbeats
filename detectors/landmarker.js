// MediaPipe Face Landmarker (CPU wasm) for blinks (A16): per frame, each
// eye's aspect ratio from the 478 landmarks and the model's own eyeBlink
// scores. IMAGE mode: VIDEO mode smooths the landmarks over time, which
// on the painted blinks held the EAR a frame behind the lids (0.15 against
// 0.09 two frames after the lid closed), for 2 ms less per frame.

import {FaceLandmarker, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/face_landmarker@1/face_landmarker.task', import.meta.url).href;

// Eye Aspect Ratio landmarks (Soukupová & Čech 2016): corner, upper lid,
// upper lid, corner, lower lid, lower lid. Sides are the person's own; in
// an unmirrored camera frame their right eye is on the image's left.
const EYES = {
  right: [33, 160, 158, 133, 153, 144],
  left: [362, 385, 387, 263, 373, 380],
};

// (|p2 - p6| + |p3 - p5|) / (2 |p1 - p4|), in pixels so the aspect is true
function aspectRatio(points, [p1, p2, p3, p4, p5, p6], w, h) {
  const d = (a, b) => Math.hypot((points[a].x - points[b].x) * w, (points[a].y - points[b].y) * h);
  return (d(p2, p6) + d(p3, p5)) / (2 * d(p1, p4));
}

export async function create() {
  const fileset = await FilesetResolver.forVisionTasks(WASM, true);
  const landmarker = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'},
    runningMode: 'IMAGE',
    numFaces: 1,
    outputFaceBlendshapes: true,
  });
  return {
    name: 'landmarker',
    fullFrame: true,
    // image: ImageBitmap or canvas. Returns null (no face) or {box, ear:
    // {left, right}, blink: {left, right}}, box in the image's pixels,
    // blink the eyeBlinkLeft/Right scores
    detect(image) {
      const out = landmarker.detect(image);
      const points = out.faceLandmarks[0];
      if (!points) return null;
      const {width: w, height: h} = image;
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of points) {
        x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
      }
      const scores = Object.fromEntries((out.faceBlendshapes[0]?.categories || []).map(c => [c.categoryName, c.score]));
      return {
        box: {x: x0 * w, y: y0 * h, width: (x1 - x0) * w, height: (y1 - y0) * h},
        ear: {left: aspectRatio(points, EYES.left, w, h), right: aspectRatio(points, EYES.right, w, h)},
        blink: {left: scores.eyeBlinkLeft, right: scores.eyeBlinkRight},
      };
    },
    close() {
      landmarker.close();
    },
  };
}
