// BlazeFace short-range (MediaPipe Tasks FaceDetector, CPU wasm): face box
// and six keypoints (right eye, left eye, nose tip, mouth, right and left
// tragion), in the pixels of the input image.

import {FaceDetector, FilesetResolver} from '../vendor/tasks-vision@1.0.1/vision_bundle.mjs';

const WASM = new URL('../vendor/tasks-vision@1.0.1/wasm', import.meta.url).href;
const MODEL = new URL('../vendor/blaze_face_short_range@1/blaze_face_short_range.tflite', import.meta.url).href;

export async function create() {
  // true: the ES-module wasm loader, which works in module workers
  const fileset = await FilesetResolver.forVisionTasks(WASM, true);
  const detector = await FaceDetector.createFromOptions(fileset, {
    baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'},
    runningMode: 'IMAGE',
    // Faces score 0.96 on the fixtures; blurred background can reach 0.57
    minDetectionConfidence: 0.75,
  });
  return {
    name: 'blaze',
    detect(image) {
      const d = detector.detect(image).detections[0];
      if (!d) return null;
      const b = d.boundingBox;
      return {
        box: {x: b.originX, y: b.originY, width: b.width, height: b.height},
        keypoints: d.keypoints.map(k => ({x: k.x * image.width, y: k.y * image.height})),
        score: d.categories[0]?.score,
      };
    },
    close() {
      detector.close();
    },
  };
}
