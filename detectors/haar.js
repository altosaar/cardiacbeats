// Haar cascade face detector (the v0.1.0 cascade), cheap form: a 160 px
// wide gray image with a minimum face size of 40 % of its height.
// OpenCV.js is loaded on first use, so only this fallback pays for it.

const OPENCV = new URL('../vendor/opencv.js@3.4.20/opencv.js', import.meta.url);
const OPENCV_INTEGRITY = 'sha384-1rZMCVw5pOKs9Rx3Xla/6PPsPp2UDTAuSRyjHscSdU+VdQRHVCE49TGLrnCWM8eU';
const CASCADE = new URL('../haarcascade_frontalface_alt.xml', import.meta.url);
const WIDTH = 160;
const REL_MIN_FACE_SIZE = 0.4;

// Evaluate the UMD script in global scope; it sets globalThis.cv in a
// window and in a worker (module workers cannot importScripts)
async function loadOpenCv() {
  if (!globalThis.cv?.Mat) {
    const source = await (await fetch(OPENCV, {integrity: OPENCV_INTEGRITY})).text();
    (0, eval)(source);
    await new Promise(resolve => { if (cv.Mat) resolve(); else cv.onRuntimeInitialized = resolve; });
    // cv is a thenable that never settles; returning it from an async
    // function would hang the caller
    delete cv.then;
  }
  return globalThis.cv;
}

export async function create() {
  const cv = await loadOpenCv();
  const xml = new Uint8Array(await (await fetch(CASCADE)).arrayBuffer());
  cv.FS_createDataFile('/', 'cascade.xml', xml, true, false, false);
  const classifier = new cv.CascadeClassifier();
  classifier.load('cascade.xml');
  const canvas = new OffscreenCanvas(WIDTH, WIDTH);
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  return {
    name: 'haar',
    // image: ImageBitmap of a full video frame; returns {box} in its pixels, or null
    detect(image) {
      const scale = image.width / WIDTH, height = Math.round(image.height / scale);
      if (canvas.height !== height) canvas.height = height;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, WIDTH, height);
      const rgba = cv.matFromImageData(ctx.getImageData(0, 0, WIDTH, height));
      const gray = new cv.Mat();
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      const faces = new cv.RectVector();
      const min = Math.round(REL_MIN_FACE_SIZE * Math.min(WIDTH, height));
      classifier.detectMultiScale(gray, faces, 1.1, 3, 0, new cv.Size(min, min));
      let face = null;
      if (faces.size() > 0) {
        const f = faces.get(0);
        face = {box: {x: f.x * scale, y: f.y * scale, width: f.width * scale, height: f.height * scale}};
      }
      rgba.delete();
      gray.delete();
      faces.delete();
      return face;
    },
    close() {
      classifier.delete();
    },
  };
}
