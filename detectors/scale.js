// Run a detector on a 320 px wide copy of a full frame (BlazeFace looks at
// 128 x 128 anyway, and the Haar cascade at 160 px). The copy is made
// here, in the worker by default, because a resizing createImageBitmap
// of a <video> is synchronous in Firefox (1 to 5 ms on the main thread).

const WIDTH = 320;

// Returns {face, scale, detectMs, prepMs}: face in the small copy's pixels,
// scale from those to the frame's, the inference time and the downscale time
export async function detectScaled(detector, bitmap) {
  const start = performance.now();
  const scale = bitmap.width / WIDTH;
  const small = await createImageBitmap(bitmap, {resizeWidth: WIDTH, resizeHeight: Math.round(bitmap.height / scale), resizeQuality: 'medium'});
  bitmap.close();
  const inference = performance.now();
  const face = detector.detect(small);
  const end = performance.now();
  small.close();
  return {face, scale, detectMs: end - inference, prepMs: inference - start};
}

// The landmarker (A16) needs the eyes' pixels: it sees the full frame.
// Returns {face, scale, detectMs, prepMs} as detectScaled does.
export function detectFull(detector, bitmap) {
  const start = performance.now();
  const face = detector.detect(bitmap);
  const end = performance.now();
  bitmap.close();
  return {face, scale: 1, detectMs: end - start, prepMs: 0};
}

// One inference on a blank frame, so the first real one is not slow
export function warmUp(detector) {
  const canvas = new OffscreenCanvas(WIDTH, WIDTH * 3 / 4);
  canvas.getContext('2d').fillRect(0, 0, 1, 1);
  const bitmap = canvas.transferToImageBitmap();
  detector.detect(bitmap);
  bitmap.close();
}
