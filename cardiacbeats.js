// cardiacbeats engine: webcam video in, `bpm`, `beat`, `face` events out.
//
// Per camera frame (requestVideoFrameCallback) the main thread reads the
// forehead ROI and pushes one sample; face detection runs in a worker at
// about 6 Hz; the DSP estimates on every frame. Zero dependencies; the
// panel and Tone.js adapter are separate modules.
//
//   const hr = new HeartRateEngine({video});
//   hr.addEventListener('bpm', e => ...);
//   await hr.start(await navigator.mediaDevices.getUserMedia({video: true}));

import {Metrics, observeLongTasks, sampleMemory, downloadKb} from './metrics.js';
import {frameClock, RoiSampler} from './capture.js';
import {estimate} from './dsp.js';
import {detectScaled} from './detectors/scale.js';

const DETECT_INTERVAL_MS = 150;
const FACE_TIMEOUT_MS = 1000;
const ROI_MOVE = 0.1;
const SNR_RELIABLE_DB = 3;
const LONG_TASK_MS = 50;
const HOUSEKEEPING_MS = 1000;


export const DEFAULT_FLAGS = {detector: 'auto', worker: true, method: 'green', compat: false};

// Face detector in a module worker, or on the main thread (worker: false).
// detect(bitmap, captureTime) resolves to {face, captureTime, scale,
// detectMs, prepMs} (inference and downscale times).
async function startDetector(name, inWorker) {
  if (!inWorker) {
    const {create} = await import(`./detectors/${name}.js`);
    const detector = await create();
    return {
      name,
      downloadBytes: 0,
      async detect(bitmap, captureTime) {
        return {captureTime, ...await detectScaled(detector, bitmap)};
      },
      close: () => detector.close(),
    };
  }
  const worker = new Worker(new URL('./detector-worker.js', import.meta.url), {type: 'module'});
  const ready = await new Promise(resolve => {
    worker.onmessage = ({data}) => resolve(data);
    worker.onerror = e => resolve({type: 'error', message: e.message});
    worker.postMessage({type: 'init', detector: name});
  });
  if (ready.type !== 'ready') {
    worker.terminate();
    throw new Error(`${name} detector: ${ready.message}`);
  }
  const pending = [];
  worker.onmessage = ({data}) => pending.shift()?.(data);
  return {
    name,
    downloadBytes: ready.downloadBytes,
    detect(bitmap, captureTime) {
      return new Promise(resolve => {
        pending.push(resolve);
        worker.postMessage({type: 'detect', bitmap, captureTime}, [bitmap]);
      });
    },
    close: () => worker.terminate(),
  };
}

// 'auto' is BlazeFace, falling back to the Haar cascade if it cannot load
async function startAnyDetector(name, inWorker, log) {
  if (name !== 'auto') return startDetector(name, inWorker);
  try {
    return await startDetector('blaze', inWorker);
  } catch (e) {
    log(`blaze unavailable (${e.message}); using haar`);
    return startDetector('haar', inWorker);
  }
}

// Forehead ROI: above the eyes from BlazeFace keypoints, else the v0.1.0
// geometry (x 30-70 %, y 10-25 % of the face box). Integer pixels inside
// the frame.
function foreheadRoi(face, width, height) {
  let x0, y0, x1, y1;
  if (face.keypoints) {
    const [right, left] = face.keypoints;
    const cx = (right.x + left.x) / 2, cy = (right.y + left.y) / 2;
    const d = Math.hypot(left.x - right.x, left.y - right.y);
    [x0, x1, y0, y1] = [cx - 0.45 * d, cx + 0.45 * d, cy - 0.9 * d, cy - 0.5 * d];
  } else {
    const b = face.box;
    [x0, x1, y0, y1] = [b.x + 0.3 * b.width, b.x + 0.7 * b.width, b.y + 0.1 * b.height, b.y + 0.25 * b.height];
  }
  x0 = Math.max(0, Math.round(x0));
  y0 = Math.max(0, Math.round(y0));
  x1 = Math.min(width, Math.round(x1));
  y1 = Math.min(height, Math.round(y1));
  return x1 - x0 < 2 || y1 - y0 < 2 ? null : {x: x0, y: y0, width: x1 - x0, height: y1 - y0};
}

// Face geometry from detector pixels to video pixels
function scaleFace(face, s) {
  const b = face.box;
  return {
    box: {x: b.x * s, y: b.y * s, width: b.width * s, height: b.height * s},
    keypoints: face.keypoints?.map(k => ({x: k.x * s, y: k.y * s})),
  };
}

// True if the ROI moved or resized by more than ROI_MOVE of its width
function moved(a, b) {
  const tol = ROI_MOVE * b.width;
  return Math.abs(a.x - b.x) > tol || Math.abs(a.y - b.y) > tol ||
    Math.abs(a.width - b.width) > tol || Math.abs(a.height - b.height) > tol;
}

export class HeartRateEngine extends EventTarget {
  // video: the <video> element to play the camera in. Flags: detector
  // ('auto' | 'blaze' | 'haar'), worker, method ('green' | 'pos' | 'chrom'),
  // compat (v0.1.0-equivalent estimator). keepAll: whole-run percentiles.
  constructor({video, windowS = 6, keepAll = false, ...flags} = {}) {
    super();
    this.video = video || document.createElement('video');
    this.windowMs = windowS * 1000;
    this.flags = {...DEFAULT_FLAGS, ...flags};
    this.perf = new Metrics({keepAll});
    this.sampler = new RoiSampler();
    this.running = false;
    this.clear();
    // Load the detector now so the face is found soon after the camera starts
    this.detectorReady = startAnyDetector(this.flags.detector, this.flags.worker, m => this.log(m));
    this.detectorReady.catch(e => this.log(String(e.message)));
  }

  log(message) {
    this.dispatchEvent(new CustomEvent('log', {detail: {message}}));
  }

  metrics() {
    return this.perf.snapshot();
  }

  resetMetrics() {
    this.perf.reset();
  }

  // Forget the face and the signal
  clear() {
    this.t = [];
    this.rgb = [];
    this.rescan = [];
    this.roi = null;
    this.roiChanged = false;
    this.faceCaptureTime = -Infinity;
  }

  async start(stream) {
    const v = this.video;
    this.stream = stream;
    this.startTime = performance.now();
    this.nativeLongTasks ??= observeLongTasks(this.perf);
    this.perf.count('frame_drops', 0);
    v.muted = true;
    v.playsInline = true;
    v.srcObject = stream;
    await v.play();
    this.detector = await this.detectorReady;
    this.running = true;
    this.stopClock = frameClock(v, frame => this.onFrame(frame));
    this.housekeeping = setInterval(() => {
      sampleMemory(this.perf);
      this.perf.set('download_kb', downloadKb(this.detector?.downloadBytes));
    }, HOUSEKEEPING_MS);
  }

  // Stop processing frames (the camera keeps running), and carry on
  pause() {
    this.stopClock?.();
    this.stopClock = null;
  }

  resume() {
    if (this.running && !this.stopClock) this.stopClock = frameClock(this.video, frame => this.onFrame(frame));
  }

  // Run tier 1 and the strong synthetic face for `seconds` in this page,
  // pausing this engine meanwhile. Resolves with {results, metrics}.
  async selfTest({seconds = 12, budgets = {}} = {}) {
    const [{runTier1, loadSignalFixtures}, {assessTier2}, {syntheticFace}] = await Promise.all([
      import('./test/tier1.js'), import('./test/tier2.js'), import('./test/fixtures/synthetic-face.js')]);
    const results = runTier1(await loadSignalFixtures()).results.map(r => ({...r, name: `tier 1 ${r.name}`}));
    this.pause();
    const fixture = await syntheticFace({variant: 'strong'});
    const probe = new HeartRateEngine({...this.flags});
    const events = [];
    for (const type of ['bpm', 'beat', 'face']) probe.addEventListener(type, e => events.push({type, detail: e.detail}));
    try {
      await probe.start(fixture.stream);
      await new Promise(resolve => setTimeout(resolve, seconds * 1000));
      const truth = fixture.truth;
      const metrics = probe.metrics();
      results.push(...assessTier2({
        variant: 'strong', events, windowS: this.windowMs / 1000, snapshot: metrics, budgets,
        truth: {bpm: truth.bpm, skinPolygon: truth.skinPolygon, motionPx: truth.motionPx,
          t0: truth.frameTime(0), appearsAt: truth.appearsAt(), beats: truth.beatTimes()},
      }).map(r => ({...r, name: `tier 2 ${r.name}`})));
      return {results, metrics};
    } finally {
      probe.close();
      fixture.stop();
      this.resume();
    }
  }

  // stop() and release the detector
  close() {
    this.stop();
    this.detector?.close();
  }

  onFrame(frame) {
    const start = performance.now();
    const m = this.perf;
    m.tick('camera_hz', frame.now);
    if (frame.dropped) m.count('frame_drops', frame.dropped);
    m.add('capture_to_frame_ms', frame.now - frame.captureTime);
    this.firstFrameTime ??= start;
    m.once('t_first_frame_s', (this.firstFrameTime - this.startTime) / 1000);

    this.maybeDetect(frame);
    if (this.roi && performance.now() - this.faceCaptureTime > FACE_TIMEOUT_MS) {
      this.clear();
      this.dispatchEvent(new CustomEvent('face', {detail: {found: false, tCapture: frame.captureTime}}));
    }
    if (!this.roi) return this.frameDone(performance.now() - start);
    // The sampler grabs this frame now; its pixels arrive a moment later
    const sampleStart = performance.now();
    const pending = this.sampler.sample(this.video, this.roi);
    const callbackMs = performance.now() - start;
    pending.then(rgb => {
      const resumed = performance.now();
      m.add('sample_ms', resumed - sampleStart);
      // Late or stale: out of order, or the face was lost meanwhile
      if (!this.roi || frame.captureTime <= (this.t.at(-1) ?? -Infinity)) return this.frameDone(callbackMs);
      m.add('face_age_ms', resumed - this.faceCaptureTime);
      this.push(frame.captureTime, rgb);
      this.estimate();
      this.frameDone(callbackMs + performance.now() - resumed);
    }, e => {
      this.log(`sample: ${e.message}`);
      this.frameDone(callbackMs);
    });
  }

  // Main-thread time spent on one frame, over the callback and its continuation
  frameDone(ms) {
    this.perf.add('frame_task_ms', ms);
    if (!this.nativeLongTasks && ms > LONG_TASK_MS) this.perf.count('long_tasks_per_min');
  }

  // Send this frame to the detector if it is idle and the last send was
  // DETECT_INTERVAL_MS ago
  maybeDetect(frame) {
    if (this.detecting || !this.detector || frame.now - (this.lastDetect ?? -Infinity) < DETECT_INTERVAL_MS) return;
    this.detecting = true;
    this.lastDetect = frame.now;
    // The full frame: resizing is left to the detector's thread
    createImageBitmap(this.video)
      .then(bitmap => this.detector.detect(bitmap, frame.captureTime))
      .then(result => this.onDetection(result))
      .catch(e => this.log(`detect: ${e.message}`))
      .finally(() => { this.detecting = false; });
  }

  onDetection({face, captureTime, detectMs, prepMs, scale}) {
    const m = this.perf;
    m.add('detect_ms', detectMs);
    m.add('detect_prep_ms', prepMs);
    m.tick('detect_hz');
    if (!face || !this.running || captureTime < this.faceCaptureTime) return;
    face = scaleFace(face, scale);
    const roi = foreheadRoi(face, this.video.videoWidth, this.video.videoHeight);
    if (!roi) return;
    if (!this.roi || moved(roi, this.roi)) {
      this.roi = roi;
      this.roiChanged = true;
    }
    if (this.faceTime === undefined) {
      this.faceTime = performance.now();
      m.once('t_face_s', (this.faceTime - this.firstFrameTime) / 1000);
    }
    this.faceCaptureTime = captureTime;
    this.dispatchEvent(new CustomEvent('face', {detail: {
      found: true, tCapture: captureTime, box: face.box, keypoints: face.keypoints, roi: this.roi,
    }}));
  }

  // Append a sample and drop those older than the window
  push(t, rgb) {
    const rescan = this.roiChanged;
    this.roiChanged = false;
    this.t.push(t);
    this.rgb.push(rgb);
    this.rescan.push(rescan);
    while (this.t.length > 2 && this.t[1] <= t - this.windowMs) {
      this.t.shift();
      this.rgb.shift();
      this.rescan.shift();
    }
  }

  estimate() {
    const n = this.t.length;
    if (this.t[n - 1] - this.t[0] < this.windowMs) return;
    const m = this.perf;
    const start = performance.now();
    const out = estimate(this.t, this.rgb, this.rescan, {compat: this.flags.compat, method: this.flags.method});
    const end = performance.now();
    m.add('dsp_ms', end - start);
    m.tick('estimate_hz', end);
    m.add('capture_to_bpm_ms', end - this.t[n - 1]);
    m.set('window_s', out.windowS);
    m.set('sample_hz', (n - 1) / out.windowS);
    m.set('bpm_resolution', out.binBpm);
    m.add('snr_db', out.snrDb);
    m.once('t_first_bpm_s', (end - this.faceTime) / 1000);
    this.dispatchEvent(new CustomEvent('bpm', {detail: {
      bpm: out.bpm, bpmIbi: null, snrDb: out.snrDb, reliable: out.snrDb >= SNR_RELIABLE_DB,
      tCapture: this.t[n - 1], tEmit: end, windowS: out.windowS,
      wave: {t0: this.t[0], t1: this.t[n - 1], y: out.wave}, spectrum: out.spectrum,
    }}));
  }
}
