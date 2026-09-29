// cardiacbeats engine: webcam video in, `bpm`, `beat`, `face` and `tick`
// events out, and `blink` with ?blink (A16).
//
// Per camera frame (requestVideoFrameCallback) the main thread reads the
// forehead ROI and pushes one sample; face detection runs in a worker at
// about 6 Hz; the DSP estimates on every frame, and the beat clock turns
// beats and rates into a `tick` stream that keeps going through dropouts.
// With blinks on, the face landmarker runs in a second worker on every
// frame it is free for. Zero dependencies; the panel and Tone.js adapter
// are separate modules.
//
//   const hr = new HeartRateEngine({video});
//   hr.addEventListener('bpm', e => ...);
//   await hr.start(await navigator.mediaDevices.getUserMedia({video: true}));

import {Metrics, observeLongTasks, sampleMemory, downloadKb} from './metrics.js';
import {frameClock, RoiSampler} from './capture.js';
import {estimate, latestPulse} from './dsp.js';
import {BeatDetector} from './beats.js';
import {createBeatClock} from './beatclock.js';
import {TickStats} from './tickstats.js';
import {BlinkDetector} from './blinks.js';
import {detectScaled, warmUp} from './detectors/scale.js';

const DETECT_INTERVAL_MS = 150;
const FACE_TIMEOUT_MS = 1000;
const ROI_MOVE = 0.1;
const SNR_RELIABLE_DB = 3;
const LONG_TASK_MS = 50;
const HOUSEKEEPING_MS = 1000;
const MIN_BEAT_GAP_MS = 250;
const PREDICTION_ERRORS = 30;
const AUDIO_CLOCK_MS = 1000;
const UNRELIABLE_BEAT_SD_MS = 80;

export const DEFAULT_FLAGS = {detector: 'auto', worker: true, method: 'green', compat: false,
  clock: 'raw', trackDelayMs: 0, unreliable: true, blink: false};

// Face detector in a module worker, or on the main thread (worker: false).
// detect(bitmap, captureTime) resolves to {face, captureTime, scale,
// detectMs, prepMs} (inference and downscale times).
async function startDetector(name, inWorker) {
  if (!inWorker) {
    const {create} = await import(`./detectors/${name}.js`);
    const detector = await create();
    warmUp(detector);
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

// Skin ROIs. From BlazeFace keypoints: the forehead above the eyes and a
// cheek below each eye (more pixels, less noise per sample). From a box
// only: the v0.1.0 forehead (x 30-70 %, y 10-25 % of the box). Integer
// pixels inside the frame; null if the forehead does not fit.
function skinRois(face, width, height) {
  const rect = (x0, x1, y0, y1) => {
    [x0, x1] = [Math.max(0, Math.round(x0)), Math.min(width, Math.round(x1))];
    [y0, y1] = [Math.max(0, Math.round(y0)), Math.min(height, Math.round(y1))];
    return x1 - x0 < 2 || y1 - y0 < 2 ? null : {x: x0, y: y0, width: x1 - x0, height: y1 - y0};
  };
  if (!face.keypoints) {
    const b = face.box;
    const forehead = rect(b.x + 0.3 * b.width, b.x + 0.7 * b.width, b.y + 0.1 * b.height, b.y + 0.25 * b.height);
    return forehead && [forehead];
  }
  const [right, left] = face.keypoints;
  const cx = (right.x + left.x) / 2, cy = (right.y + left.y) / 2;
  const d = Math.hypot(left.x - right.x, left.y - right.y);
  const forehead = rect(cx - 0.45 * d, cx + 0.45 * d, cy - 0.9 * d, cy - 0.5 * d);
  const cheeks = [right, left].map(e => rect(e.x - 0.25 * d, e.x + 0.25 * d, e.y + 0.35 * d, e.y + 0.75 * d));
  return forehead && [forehead, ...cheeks.filter(Boolean)];
}

// Face geometry from detector pixels to video pixels
function scaleFace(face, s) {
  const b = face.box;
  return {
    box: {x: b.x * s, y: b.y * s, width: b.width * s, height: b.height * s},
    keypoints: face.keypoints?.map(k => ({x: k.x * s, y: k.y * s})),
  };
}

// True if the forehead ROI moved or resized by more than ROI_MOVE of its width
function moved([a], [b]) {
  const tol = ROI_MOVE * b.width;
  return Math.abs(a.x - b.x) > tol || Math.abs(a.y - b.y) > tol ||
    Math.abs(a.width - b.width) > tol || Math.abs(a.height - b.height) > tol;
}

export class HeartRateEngine extends EventTarget {
  // video: the <video> element to play the camera in. Flags: detector
  // ('auto' | 'blaze' | 'haar'), worker, method ('green' | 'pos' | 'chrom'),
  // compat (v0.1.0-equivalent estimator), clock ('raw' | 'hold' | 'ema' |
  // 'kalman'), trackDelayMs (added to every tick's tPlay), unreliable (the
  // clock also fuses unreliable beats, at 80 ms sd), blink (false | 'ear' |
  // 'shape': blinks from the eye aspect ratio or the landmarker's eyeBlink
  // scores; the landmarker always runs in a worker). panel: true (after the
  // video) or an element to show the metrics panel in; loaded only when
  // asked for.
  // keepAll: whole-run percentiles.
  constructor({video, windowS = 6, panel = false, keepAll = false, ...flags} = {}) {
    super();
    this.video = video || document.createElement('video');
    this.windowMs = windowS * 1000;
    this.flags = {...DEFAULT_FLAGS, ...flags};
    this.perf = new Metrics({keepAll});
    this.sampler = new RoiSampler();
    this.beats = new BeatDetector();
    this.predictionErrors = [];
    this.clock = createBeatClock({mode: this.flags.clock, trackDelayMs: this.flags.trackDelayMs,
      unreliableSdMs: this.flags.unreliable ? UNRELIABLE_BEAT_SD_MS : 0});
    this.tickStats = new TickStats(this.perf);
    this.clockMs = 0;
    this.blinks = new BlinkDetector();
    this.running = false;
    this.clear();
    // Load the detector now so the face is found soon after the camera starts
    this.detectorReady = startAnyDetector(this.flags.detector, this.flags.worker, m => this.log(m));
    this.detectorReady.catch(e => this.log(String(e.message)));
    if (this.flags.blink) this.startLandmarker();
    if (panel) this.showPanel(panel === true ? null : panel);
  }

  async showPanel(container) {
    const [{Panel}, budgets] = await Promise.all([import('./panel.js'),
      fetch(new URL('budgets/desktop.json', import.meta.url)).then(r => r.json())]);
    if (!container) {
      container = document.createElement('div');
      this.video.after(container);
    }
    this.panel = new Panel(container, this, {video: this.video, budgets});
    this.addEventListener('log', e => this.panel.log(e.detail.message));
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
    this.wave = [];
    this.beats?.reset();
    this.reliable = false;
    this.rois = null;
    this.roiChanged = false;
    this.faceCaptureTime = -Infinity;
  }

  async start(stream) {
    const v = this.video;
    this.stream = stream;
    this.startTime = performance.now();
    this.nativeLongTasks ??= observeLongTasks(this.perf);
    this.perf.count('frame_drops', 0);
    if (this.flags.blink) this.perf.count('blinks_per_min', 0);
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
      if (this.audio) this.perf.set('audio_out_ms', ((this.audio.baseLatency || 0) + (this.audio.outputLatency || 0)) * 1000);
    }, HOUSEKEEPING_MS);
  }

  stop() {
    this.running = false;
    this.stopClock?.();
    this.stopClock = null;
    clearInterval(this.housekeeping);
    this.stream?.getTracks().forEach(t => t.stop());
    this.video.srcObject = null;
    this.clear();
    this.clock.reset();
    this.blinks.reset();
  }

  // Hot-swap stages; the signal buffer is kept
  async setFlags(flags, {log = true} = {}) {
    const old = this.flags;
    this.flags = {...old, ...flags};
    if (log) this.log(`flags ${Object.entries(flags).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    // The clock keeps its phase and rate across a change of mode
    if (this.flags.clock !== old.clock) this.clock.setMode(this.flags.clock);
    if (this.flags.trackDelayMs !== old.trackDelayMs) this.clock.setTrackDelay(this.flags.trackDelayMs);
    this.clock.options.unreliableSdMs = this.flags.unreliable ? UNRELIABLE_BEAT_SD_MS : 0;
    if (this.flags.blink !== old.blink) {
      this.blinks.reset();
      if (!this.flags.blink) this.stopLandmarker();
      else if (!old.blink) this.startLandmarker();
    }
    if (this.flags.detector !== old.detector || this.flags.worker !== old.worker) {
      const next = startAnyDetector(this.flags.detector, this.flags.worker, m => this.log(m));
      const previous = this.detector;
      this.detector = await next;
      this.detectorReady = next;
      previous?.close();
    }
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
    for (const type of ['bpm', 'beat', 'face', 'tick']) probe.addEventListener(type, e => events.push({type, detail: e.detail}));
    try {
      await probe.start(fixture.stream);
      await new Promise(resolve => setTimeout(resolve, seconds * 1000));
      const truth = fixture.truth;
      const metrics = probe.metrics();
      results.push(...assessTier2({
        variant: 'strong', events, windowS: this.windowMs / 1000, snapshot: metrics, budgets, clock: this.flags.clock,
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

  // The AudioContext that toAudioTime maps to
  setAudioContext(context) {
    this.audio = context;
    this.audioClock = null;
  }

  // performance.now() milliseconds to AudioContext seconds, from
  // getOutputTimestamp sampled once a second (or currentTime without it)
  toAudioTime(t) {
    if (!this.audio) return null;
    const now = performance.now();
    if (!this.audioClock || now - this.audioClock.at > AUDIO_CLOCK_MS) {
      const ts = this.audio.getOutputTimestamp?.();
      this.audioClock = ts?.performanceTime > 0
        ? {contextTime: ts.contextTime, performanceTime: ts.performanceTime, at: now}
        : {contextTime: this.audio.currentTime, performanceTime: now, at: now};
    }
    return this.audioClock.contextTime + (t - this.audioClock.performanceTime) / 1000;
  }

  // stop() and release the detectors
  close() {
    this.stop();
    this.detector?.close();
    this.stopLandmarker();
  }

  // The face landmarker for blinks (A16), in its own worker
  startLandmarker() {
    const ready = this.landmarkerReady = startDetector('landmarker', true);
    ready.then(l => {
      if (this.landmarkerReady === ready) this.landmarker = l;
      else l.close();
    }, e => this.log(`blinks off: ${e.message}`));
  }

  stopLandmarker() {
    this.landmarkerReady = null;
    this.landmarker?.close();
    this.landmarker = null;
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
    this.maybeLandmark(frame);
    if (this.rois && performance.now() - this.faceCaptureTime > FACE_TIMEOUT_MS) {
      this.clear();
      this.dispatchEvent(new CustomEvent('face', {detail: {found: false, tCapture: frame.captureTime}}));
    }
    if (!this.rois) return this.frameDone(performance.now() - start);
    // The sampler grabs this frame now; its pixels arrive a moment later
    const sampleStart = performance.now();
    const pending = this.sampler.sample(this.video, this.rois);
    const callbackMs = performance.now() - start;
    pending.then(rgb => {
      const resumed = performance.now();
      m.add('sample_ms', resumed - sampleStart);
      // Late or stale: out of order, or the face was lost meanwhile
      if (!this.rois || frame.captureTime <= (this.t.at(-1) ?? -Infinity)) return this.frameDone(callbackMs);
      m.add('face_age_ms', resumed - this.faceCaptureTime);
      const rescan = this.push(frame.captureTime, rgb);
      this.estimate();
      this.beat(frame.captureTime, latestPulse(this.rgb, this.fs ?? 30, this.flags.method), rescan);
      this.frameDone(callbackMs + performance.now() - resumed);
    }, e => {
      this.log(`sample: ${e.message}`);
      this.frameDone(callbackMs);
    });
  }

  // Main-thread time spent on one frame, over the callback and its
  // continuation. Every frame ends here, face or not, so the clock keeps
  // ticking through a dropout.
  frameDone(ms) {
    const start = performance.now();
    const {ticks, updates} = this.clock.advance(start);
    this.perf.add('clock_ms', this.clockMs + performance.now() - start);
    this.clockMs = 0;
    for (const k of ticks) {
      this.tickStats.onTick(k, start);
      this.dispatchEvent(new CustomEvent('tick', {detail: k}));
    }
    for (const u of updates) this.dispatchEvent(new CustomEvent('clock', {detail: u}));
    this.tickStats.onFrame(performance.now(), this.reliable, this.clock.state());
    ms += performance.now() - start;
    this.perf.add('frame_task_ms', ms);
    if (!this.nativeLongTasks && ms > LONG_TASK_MS) this.perf.count('long_tasks_per_min');
  }

  // Feed the clock one engine event (it decides what to use); clock_ms
  // counts this and advance(), not the listeners
  feedClock(kind, detail) {
    const start = performance.now();
    kind === 'beat' ? this.clock.onBeat(detail) : this.clock.onRate(detail);
    this.clockMs += performance.now() - start;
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

  // Send this frame to the landmarker if it is free: at camera rate if it
  // keeps up, since a blink closes in 80 to 100 ms
  maybeLandmark(frame) {
    if (this.landmarking || !this.landmarker) return;
    this.landmarking = true;
    const landmarker = this.landmarker;
    createImageBitmap(this.video)
      .then(bitmap => landmarker.detect(bitmap, frame.captureTime))
      .then(result => this.onLandmarks(result))
      .catch(e => this.log(`landmarks: ${e.message}`))
      .finally(() => { this.landmarking = false; });
  }

  // Each eye's openness into the blink detector; `eyes` every frame,
  // `blink` on each close and open
  onLandmarks({face, captureTime, detectMs}) {
    const m = this.perf;
    m.add('landmark_ms', detectMs);
    m.tick('landmark_hz');
    if (!this.running || !this.flags.blink) return;
    const sample = face && (this.flags.blink === 'shape' ? {left: 1 - face.blink.left, right: 1 - face.blink.right} : face.ear);
    const events = this.blinks.push(captureTime, sample);
    const now = performance.now();
    this.dispatchEvent(new CustomEvent('eyes', {detail: {found: !!face, tCapture: captureTime, ear: face?.ear, score: face?.blink,
      box: face?.box, state: this.blinks.state()}}));
    for (const e of events) {
      if (e.type === 'close') {
        m.add('blink_latency_ms', now - e.t);
        m.count('blinks_per_min');
      }
      this.dispatchEvent(new CustomEvent('blink', {detail: {...e, tEmit: now}}));
    }
  }

  onDetection({face, captureTime, detectMs, prepMs, scale}) {
    const m = this.perf;
    m.add('detect_ms', detectMs);
    m.add('detect_prep_ms', prepMs);
    m.tick('detect_hz');
    if (!face || !this.running || captureTime < this.faceCaptureTime) return;
    face = scaleFace(face, scale);
    const rois = skinRois(face, this.video.videoWidth, this.video.videoHeight);
    if (!rois) return;
    if (!this.rois || moved(rois, this.rois)) {
      this.rois = rois;
      this.roiChanged = true;
    }
    if (this.faceTime === undefined) {
      this.faceTime = performance.now();
      m.once('t_face_s', (this.faceTime - this.firstFrameTime) / 1000);
    }
    this.faceCaptureTime = captureTime;
    this.dispatchEvent(new CustomEvent('face', {detail: {
      found: true, tCapture: captureTime, box: face.box, keypoints: face.keypoints, rois: this.rois,
    }}));
  }

  // Append a sample and drop those older than the window; returns whether
  // the ROI moved since the last sample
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
      this.wave.shift();
    }
    return rescan;
  }

  // Feed the beat detector; emit a beat when it confirms one
  beat(t, value, rescan) {
    const beat = this.beats.push(t, value, rescan);
    this.wave.push(this.beats.y1);
    if (!beat) return;
    const now = performance.now();
    if (now - (this.lastBeatEmit ?? -Infinity) < MIN_BEAT_GAP_MS) return;
    this.lastBeatEmit = now;
    const m = this.perf;
    m.add('beat_latency_ms', now - beat.tPeak);
    // Prediction error over reliable beats, as a consumer would schedule them
    if (beat.tPredicted && this.reliable) {
      this.predictionErrors.push(beat.tPredicted - beat.tPeak);
      if (this.predictionErrors.length > PREDICTION_ERRORS) this.predictionErrors.shift();
      const e = this.predictionErrors, mean = e.reduce((a, b) => a + b, 0) / e.length;
      if (e.length >= 3) m.set('beat_pred_err_ms', Math.sqrt(e.reduce((a, b) => a + (b - mean) ** 2, 0) / e.length));
    }
    const detail = {
      tPeak: beat.tPeak, tEmit: now, ibiMs: beat.ibiMs, bpmInstant: beat.bpmInstant,
      confidence: beat.confidence, tNextPredicted: beat.tNextPredicted, reliable: this.reliable,
    };
    this.dispatchEvent(new CustomEvent('beat', {detail}));
    this.feedClock('beat', detail);
    if (this.reliable) this.tickStats.onPeak(beat.tPeak);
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
    this.fs = out.fs;
    m.set('bpm_resolution', out.binBpm);
    m.add('snr_db', out.snrDb);
    m.once('t_first_bpm_s', (end - this.faceTime) / 1000);
    this.reliable = out.snrDb >= SNR_RELIABLE_DB;
    if (this.reliable) this.beats.setRate(out.bpm);
    // The waveform is the beat detector's band-passed pulse, so beat ticks line up
    const detail = {
      bpm: out.bpm, bpmIbi: this.beats.bpmIbi, snrDb: out.snrDb, reliable: this.reliable,
      tCapture: this.t[n - 1], tEmit: end, windowS: out.windowS,
      wave: {t0: this.t[0], t1: this.t[n - 1], y: Float64Array.from(this.wave)}, spectrum: out.spectrum,
    };
    this.dispatchEvent(new CustomEvent('bpm', {detail}));
    this.feedClock('rate', detail);
  }
}
