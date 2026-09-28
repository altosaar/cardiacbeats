const RESCAN_INTERVAL = 1000;
const SMALL_RESCAN_INTERVAL = 200;
const SMALL_WIDTH = 160;
const DEFAULT_FPS = 30;
const LOW_BPM = 42;
const HIGH_BPM = 240;
const REL_MIN_FACE_SIZE = 0.4;
const SEC_PER_MIN = 60;
const MSEC_PER_SEC = 1000;
const MAX_CORNERS = 10;
const MIN_CORNERS = 5;
const QUALITY_LEVEL = 0.01;
const MIN_DISTANCE = 10;
const LONG_TASK_MS = 50;

import {Metrics, observeLongTasks, sampleMemory, downloadKb} from './metrics.js';
import {frameClock, RoiSampler} from './capture.js';
import {estimate} from './dsp.js';

// Simple rPPG implementation in JavaScript
// - Code could be improved given better documentation available for opencv.js
export class Heartbeat extends EventTarget {
  constructor(webcamId, canvasId, classifierPath, targetFps, windowSize, rppgInterval, options = {}) {
    super();
    this.webcamId = webcamId;
    this.canvasId = canvasId,
    this.classifierPath = classifierPath;
    this.streaming = false;
    this.faceValid = false;
    this.targetFps = targetFps;
    this.windowSize = windowSize;
    this.rppgInterval = rppgInterval;
    this.bpmHistory = [];
    // capture: 'interval' (v0.1.0 timers), 'rvfc' (one sample per camera
    // frame) or 'roi' (rvfc, reading only the ROI except when detecting)
    // render: 'imshow' (v0.1.0 composited canvas) or 'overlay' (the page draws)
    // dsp: 'opencv' (v0.1.0 rppg on a timer) or 'js' (dsp.js on every sample;
    //   compat: true for the v0.1.0-equivalent mode)
    // detector: 'haar' (v0.1.0: full frame, 1 Hz) or 'haar-small' (160 px
    //   wide with a minimum face size, 5 Hz)
    this.options = {capture: 'interval', render: 'imshow', dsp: 'opencv', compat: false, detector: 'haar', ...options};
    this.rescanInterval = this.options.detector === 'haar-small' ? SMALL_RESCAN_INTERVAL : RESCAN_INTERVAL;
    // Realtime measurements, all times in ms from performance.now()
    this.perf = new Metrics({keepAll: options.keepAll});
  }
  // Current metrics snapshot
  metrics() {
    return this.perf.snapshot();
  }
  resetMetrics() {
    this.perf.reset();
  }
  // Camera frame bookkeeping, once per new camera frame
  recordCameraFrame(frame) {
    const m = this.perf;
    this.lastFrame = frame;
    if (frame.dropped) m.count('frame_drops', frame.dropped);
    m.tick('camera_hz', frame.now);
    m.add('capture_to_frame_ms', frame.now - frame.captureTime);
  }
  // Once per second: memory and download size
  housekeeping() {
    sampleMemory(this.perf);
    this.perf.set('download_kb', downloadKb());
  }
  // Start the video stream
  async startStreaming() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: {exact: this.webcamVideoElement.width},
          height: {exact: this.webcamVideoElement.height}
        },
        audio: false
      });
    } catch (e) {
      console.log(e);
    }
    if (!this.stream) {
      throw new Error('Could not obtain video from webcam.');
    }
    // Set srcObject to the obtained stream
    this.webcamVideoElement.srcObject = this.stream;
    // Start the webcam video stream
    this.webcamVideoElement.play();
    this.streaming = true;
    return new Promise(resolve => {
      // Add event listener to make sure the webcam has been fully initialized.
      this.webcamVideoElement.oncanplay = () => {
        resolve();
      };
    });
  }
  // Create file from url
  async createFileFromUrl(path, url) {
    let request = new XMLHttpRequest();
    request.open('GET', url, true);
    request.responseType = 'arraybuffer';
    request.send();
    return new Promise(resolve => {
      request.onload = () => {
        if (request.readyState === 4) {
          if (request.status === 200) {
            let data = new Uint8Array(request.response);
            cv.FS_createDataFile('/', path, data, true, false, false);
            resolve();
          } else {
            console.log('Failed to load ' + url + ' status: ' + request.status);
          }
        }
      };
    });
  }
  // Initialise the demo
  async init() {
    this.startTime = performance.now();
    this.nativeLongTasks = observeLongTasks(this.perf);
    this.perf.count('frame_drops', 0);
    this.webcamVideoElement = document.getElementById(this.webcamId);
    try {
      await this.startStreaming();
      this.webcamVideoElement.width = this.webcamVideoElement.videoWidth;
      this.webcamVideoElement.height = this.webcamVideoElement.videoHeight;
      this.frameRGB = new cv.Mat(this.webcamVideoElement.height, this.webcamVideoElement.width, cv.CV_8UC4);
      this.lastFrameGray = new cv.Mat(this.webcamVideoElement.height, this.webcamVideoElement.width, cv.CV_8UC1);
      this.frameGray = new cv.Mat(this.webcamVideoElement.height, this.webcamVideoElement.width, cv.CV_8UC1);
      this.overlayMask = new cv.Mat(this.webcamVideoElement.height, this.webcamVideoElement.width, cv.CV_8UC1);
      this.cap = new cv.VideoCapture(this.webcamVideoElement);
      this.sampler = new RoiSampler();
      // Set variables
      this.signal = []; // 120 x 3 raw rgb values
      this.timestamps = []; // 120 x 1 timestamps
      this.rescan = []; // 120 x 1 rescan bool
      this.face = new cv.Rect();  // Position of the face
      // Load face detector
      this.classifier = new cv.CascadeClassifier();
      let faceCascadeFile = "haarcascade_frontalface_alt.xml";
      if (!this.classifier.load(faceCascadeFile)) {
        await this.createFileFromUrl(faceCascadeFile, this.classifierPath);
        this.classifier.load(faceCascadeFile)
      }
      if (this.options.capture === 'interval') {
        // v0.1.0: timers not tied to camera frames; the clock only records metadata
        this.stopClock = frameClock(this.webcamVideoElement, frame => this.recordCameraFrame(frame));
        this.scanTimer = setInterval(this.processFrame.bind(this),
          MSEC_PER_SEC/this.targetFps);
      } else {
        this.stopClock = frameClock(this.webcamVideoElement, frame => {
          this.recordCameraFrame(frame);
          this.processFrame(frame);
        });
      }
      if (this.options.dsp === 'opencv') this.rppgTimer = setInterval(this.rppg.bind(this), this.rppgInterval);
      this.housekeepingTimer = setInterval(this.housekeeping.bind(this), 1000);
    } catch (e) {
      console.log(e);
    }
  }
  // Add one frame to raw signal; frame is set when called from the frame clock
  processFrame(frame) {
    let frameStart = performance.now();
    let m = this.perf;
    this.firstFrameTime ??= frameStart;
    m.once('t_first_frame_s', (this.firstFrameTime - this.startTime) / MSEC_PER_SEC);
    try {
      if (!this.frameGray.empty()) {
        this.frameGray.copyTo(this.lastFrameGray); // Save last frame
      }
      let roiOnly = this.options.capture === 'roi';
      let time = frame ? frame.captureTime : Date.now()
      let detectDue = !this.faceValid || time - this.lastScanTime >= this.rescanInterval;
      let sampleStart = performance.now();
      if (!roiOnly || detectDue) {
        this.cap.read(this.frameRGB); // Save current frame
        cv.cvtColor(this.frameRGB, this.frameGray, cv.COLOR_RGBA2GRAY);
      }
      let readTime = performance.now();
      let sampleMs = roiOnly ? 0 : readTime - sampleStart;
      // Best available time the frame was captured
      let frameTime = this.lastFrame?.captureTime ?? readTime;
      if (!frame) {
        if (this.lastFrame && this.lastFrame === this.lastProcessedFrame) m.count('duplicate_samples');
        this.lastProcessedFrame = this.lastFrame;
      }
      let rescanFlag = false;
      // Need to find the face
      if (!this.faceValid) {
        this.lastScanTime = time;
        this.detectFace(this.frameGray);
      }
      // Scheduled face rescan
      else if (time - this.lastScanTime >= this.rescanInterval) {
        this.lastScanTime = time
        let moved = this.detectFace(this.frameGray);
        // v0.1.0 flags every rescan; at 5 Hz only a moved box is a step
        rescanFlag = this.options.detector === 'haar' || moved;
      }
      // Track face
      else {
        // Disable for now,
        //this.trackFace(this.lastFrameGray, this.frameGray);
      }
      // Update the signal
      if (this.faceValid) {
        // Shift signal buffer: by sample count, or by time when frame-clocked
        while (frame ? this.timestamps[1] <= time - this.windowSize * MSEC_PER_SEC
            : this.signal.length > this.targetFps * this.windowSize) {
          this.signal.shift();
          this.timestamps.shift();
          this.rescan.shift();
        }
        let meanStart = performance.now();
        let means;
        if (roiOnly) {
          means = this.sampler.sample(this.webcamVideoElement, this.roiRect(this.face));
          sampleMs += performance.now() - meanStart;
          if (detectDue) this.checkRoiMean(means);
        } else {
          // Get mask
          let mask = this.makeMask(this.frameGray, this.face);
          // New values
          means = cv.mean(this.frameRGB, mask);
          mask.delete();
          sampleMs += performance.now() - meanStart;
        }
        // Add new values to raw signal buffer
        this.signal.push(means.slice(0, 3));
        this.timestamps.push(time);
        this.rescan.push(rescanFlag);
        this.lastSampleTime = frameTime;
        if (this.options.dsp === 'js') this.estimateJs();
      }
      if (this.options.render === 'imshow') {
        // Draw face
        cv.rectangle(this.frameRGB, new cv.Point(this.face.x, this.face.y),
          new cv.Point(this.face.x+this.face.width, this.face.y+this.face.height),
          [0, 255, 0, 255]);
        // Apply overlayMask
        this.frameRGB.setTo([255, 0, 0, 255], this.overlayMask);
        cv.imshow(this.canvasId, this.frameRGB);
      }
      m.add('sample_ms', sampleMs);
      if (this.faceValid) {
        m.once('t_face_s', (this.faceTime - this.firstFrameTime) / MSEC_PER_SEC);
        m.add('face_age_ms', performance.now() - this.faceCaptureTime);
      }
      let frameMs = performance.now() - frameStart;
      m.add('frame_task_ms', frameMs);
      if (!this.nativeLongTasks && frameMs > LONG_TASK_MS) m.count('long_tasks_per_min');
    } catch (e) {
      console.log("Error capturing frame:");
      console.log(e);
    }
  }
  // Run face classifier; returns true if the face box changed
  detectFace(gray) {
    let detectStart = performance.now();
    let faces = new cv.RectVector();
    let scale = 1;
    if (this.options.detector === 'haar-small') {
      scale = gray.cols / SMALL_WIDTH;
      let small = new cv.Mat();
      cv.resize(gray, small, new cv.Size(SMALL_WIDTH, Math.round(gray.rows / scale)), 0, 0, cv.INTER_AREA);
      let minSide = Math.round(REL_MIN_FACE_SIZE * Math.min(small.rows, small.cols));
      this.classifier.detectMultiScale(small, faces, 1.1, 3, 0, new cv.Size(minSide, minSide));
      small.delete();
    } else {
      this.classifier.detectMultiScale(gray, faces, 1.1, 3, 0);
    }
    this.perf.add('detect_ms', performance.now() - detectStart);
    this.perf.tick('detect_hz');
    let changed = false;
    if (faces.size() > 0) {
      let f = faces.get(0);
      let face = new cv.Rect(Math.round(f.x * scale), Math.round(f.y * scale),
        Math.round(f.width * scale), Math.round(f.height * scale));
      changed = !this.faceValid || ['x', 'y', 'width', 'height'].some(k => face[k] !== this.face[k]);
      this.face = face;
      if (!this.faceValid) this.faceTime = performance.now();
      this.faceCaptureTime = this.lastFrame?.captureTime ?? detectStart;
      this.faceValid = true;
      this.dispatchEvent(new CustomEvent('face', {detail: {
        found: true, tCapture: this.faceCaptureTime,
        box: {x: this.face.x, y: this.face.y, width: this.face.width, height: this.face.height},
        roi: this.roiRect(this.face),
      }}));
    } else {
      if (this.faceValid) this.dispatchEvent(new CustomEvent('face', {detail: {found: false, tCapture: detectStart}}));
      console.log("No faces");
      this.invalidateFace();
    }
    faces.delete();
    return changed;
  }
  // Forehead ROI of a face box: the pixels makeMask fills (corners inclusive)
  roiRect(face) {
    let x = Math.round(face.x + 0.3 * face.width), y = Math.round(face.y + 0.1 * face.height);
    return {x, y, width: Math.round(face.x + 0.7 * face.width) - x + 1,
      height: Math.round(face.y + 0.25 * face.height) - y + 1};
  }
  // Largest channel difference, in %, between the ROI sampler's mean and the
  // full-frame masked mean on a frame read for detection
  checkRoiMean(means) {
    let mask = this.makeMask(this.frameGray, this.face);
    let full = cv.mean(this.frameRGB, mask);
    mask.delete();
    this.perf.add('roi_mean_err_pct', Math.max(...[0, 1, 2].map(c => Math.abs(means[c] - full[c]) / full[c] * 100)));
  }
  // Make ROI mask from face
  makeMask(frameGray, face) {
    let result = cv.Mat.zeros(frameGray.rows, frameGray.cols, cv.CV_8UC1);
    let white = new cv.Scalar(255, 255, 255, 255);
    let pt1 = new cv.Point(Math.round(face.x + 0.3 * face.width),
      Math.round(face.y + 0.1 * face.height));
    let pt2 = new cv.Point(Math.round(face.x + 0.7 * face.width),
      Math.round(face.y + 0.25 * face.height));
    cv.rectangle(result, pt1, pt2, white, -1);
    return result;
  }
  // Invalidate the face
  invalidateFace() {
    this.signal = [];
    this.timestamps = [];
    this.rescan = [];
    this.overlayMask.setTo([0, 0, 0, 0]);
    this.face = new cv.Rect();
    this.faceValid = false;
    this.corners = [];
  }
  // Track the face
  trackFace(lastFrameGray, frameGray) {
    // If not available, detect some good corners to track within face
    let trackingMask = cv.Mat.zeros(frameGray.rows, frameGray.cols, cv.CV_8UC1);
    let squarePointData = new Uint8Array([
      this.face.x + 0.22 * this.face.width, this.face.y + 0.21 * this.face.height,
      this.face.x + 0.78 * this.face.width, this.face.y + 0.21 * this.face.height,
      this.face.x + 0.70 * this.face.width, this.face.y + 0.65 * this.face.height,
      this.face.x + 0.30 * this.face.width, this.face.y + 0.65 * this.face.height]);
    let squarePoints = cv.matFromArray(4, 1, cv.CV_32SC2, squarePointData);
    let pts = new cv.MatVector();
    let corners = new cv.Mat();
    pts.push_back(squarePoints);
    cv.fillPoly(trackingMask, pts, [255, 255, 255, 255]);
    cv.goodFeaturesToTrack(lastFrameGray, corners, MAX_CORNERS,
      QUALITY_LEVEL, MIN_DISTANCE, trackingMask, 3);
    trackingMask.delete(); squarePoints.delete(); pts.delete();

    // Calculate optical flow
    let corners_1 = new cv.Mat();
    let st = new cv.Mat();
    let err = new cv.Mat();
    let winSize = new cv.Size(15, 15);
    let maxLevel = 2;
    let criteria = new cv.TermCriteria(
      cv.TERM_CRITERIA_EPS | cv.TERM_CRITERIA_COUNT, 10, 0.03);
    cv.calcOpticalFlowPyrLK(lastFrameGray, frameGray, corners, corners_1,
      st, err, winSize, maxLevel, criteria);

    // Backtrack once
    let corners_0 = new cv.Mat();
    cv.calcOpticalFlowPyrLK(frameGray, lastFrameGray, corners_1, corners_0,
      st, err, winSize, maxLevel, criteria);
    // TODO exclude unmatched corners

    // Clean up
    st.delete(); err.delete();

    if (corners_1.rows >= MIN_CORNERS) {
      // Estimate affine transform
      const [s, tx, ty] = this.estimateAffineTransform(corners_0, corners_1);
      // Apply affine transform
      this.face = new cv.Rect(
        this.face.x * s + tx, this.face.y * s + ty,
        this.face.width * s, this.face.height * s);
    } else {
      this.invalidateFace();
    }

    corners.delete(); corners_1.delete(); corners_0.delete();
  }
  // For some reason this is not available in opencv.js, so implemented it
  estimateAffineTransform(corners_0, corners_1) {
    // Construct X and Y matrix
    let t_x = cv.matFromArray(corners_0.rows*2, 1, cv.CV_32FC1,
      Array.from(corners_0.data32F));
    let y = cv.matFromArray(corners_1.rows*2, 1, cv.CV_32FC1,
      Array.from(corners_1.data32F));
    let x = new cv.Mat(corners_0.rows*2, 3, cv.CV_32FC1);
    let t_10 = new cv.Mat(); let t_01 = new cv.Mat();
    cv.repeat(cv.matFromArray(2, 1, cv.CV_32FC1, [1, 0]), corners_0.rows, 1, t_10);
    cv.repeat(cv.matFromArray(2, 1, cv.CV_32FC1, [0, 1]), corners_0.rows, 1, t_01);
    t_x.copyTo(x.col(0));
    t_10.copyTo(x.col(1));
    t_01.copyTo(x.col(2));

    // Solve
    let res = cv.Mat.zeros(3, 1, cv.CV_32FC1);
    cv.solve(x, y, res, cv.DECOMP_SVD);

    // Clean up
    t_01.delete(); t_10.delete(); x.delete(); t_x.delete(); y.delete();

    return [res.data32F[0], res.data32F[1], res.data32F[2]];
  }
  // Compute rppg signal and estimate HR
  rppg() {
    let rppgStart = performance.now();
    // Update fps
    let fps = this.getFps(this.timestamps);
    // If valid signal is large enough: estimate
    if (this.windowFull()) {
      // Work with cv.Mat from here
      let signal = cv.matFromArray(this.signal.length, 1, cv.CV_32FC3,
        [].concat.apply([], this.signal));
      // Filtering
      this.denoise(signal, this.rescan);
      this.standardize(signal);
      this.detrend(signal, fps);
      this.movingAverage(signal, 3, Math.max(Math.floor(fps/6), 2));
      // HR estimation
      let green = this.selectGreen(signal);
      signal.delete();
      signal = green;
      let imshow = this.options.render === 'imshow';
      let wave = Float32Array.from(signal.data32F);
      // Draw time domain signal
      if (imshow) {
        this.overlayMask.setTo([0, 0, 0, 0]);
        this.drawTime(signal);
      }
      this.timeToFrequency(signal, true);
      // Calculate band spectrum limits
      let low = Math.floor(signal.rows * LOW_BPM / SEC_PER_MIN / fps);
      let high = Math.ceil(signal.rows * HIGH_BPM / SEC_PER_MIN / fps);
      if (!signal.empty()) {
        // Mask for infeasible frequencies
        let bandMask = cv.matFromArray(signal.rows, 1, cv.CV_8U,
          new Array(signal.rows).fill(0).fill(1, low, high+1));
        if (imshow) this.drawFrequency(signal, low, high, bandMask);
        // Identify feasible frequency with maximum magnitude
        let result = cv.minMaxLoc(signal, bandMask);

        // Infer BPM
        let bpm = result.maxLoc.y * fps / signal.rows * SEC_PER_MIN;
        console.log(bpm);
        this.bpmHistory.push(bpm);
        if (this.bpmHistory.length > 10) this.bpmHistory.shift();
        let rmssd = this.calculateRMSSD(this.bpmHistory);
        console.log(`BPM: ${bpm.toFixed(1)}, HRV RMSSD: ${rmssd.toFixed(2)}`);

        bandMask.delete();
        // Draw BPM
        if (imshow) this.drawBPM(bpm, rmssd);
        let spectrum = {bpm: [], power: [], peakBpm: bpm};
        for (let k = low; k <= high; k++) {
          spectrum.bpm.push(k * fps / signal.rows * SEC_PER_MIN);
          spectrum.power.push(signal.data32F[k] ** 2);
        }

        // Record realtime measurements
        let m = this.perf;
        let updateEnd = performance.now();
        let windowMs = this.timestamps[this.timestamps.length-1] - this.timestamps[0];
        m.add('dsp_ms', updateEnd - rppgStart);
        m.tick('estimate_hz', updateEnd);
        m.add('capture_to_bpm_ms', updateEnd - this.lastSampleTime);
        m.set('window_s', windowMs / MSEC_PER_SEC);
        m.set('sample_hz', (this.timestamps.length - 1) / windowMs * MSEC_PER_SEC);
        m.set('bpm_resolution', fps / signal.rows * SEC_PER_MIN);
        m.once('t_first_bpm_s', (updateEnd - this.faceTime) / MSEC_PER_SEC);
        this.dispatchEvent(new CustomEvent('bpm', {detail: {
          bpm, bpmIbi: null, snrDb: null, reliable: true, rmssd,
          tCapture: this.lastSampleTime, tEmit: updateEnd, windowS: windowMs / MSEC_PER_SEC,
          wave: {t0: this.lastSampleTime - windowMs, t1: this.lastSampleTime, y: wave}, spectrum,
        }}));
      }
      signal.delete();
    } else {
      console.log("signal too small");
    }
  }

  // Enough signal for an estimate: 181 samples, or 6 s when frame-clocked
  windowFull() {
    return this.options.capture === 'interval'
      ? this.signal.length >= this.targetFps * this.windowSize
      : this.timestamps[this.timestamps.length-1] - this.timestamps[0] >= this.windowSize * MSEC_PER_SEC;
  }
  // Estimate with dsp.js on the current window
  estimateJs() {
    if (!this.windowFull()) return;
    let start = performance.now();
    let out = estimate(this.timestamps, this.signal, this.rescan, {compat: this.options.compat});
    let m = this.perf;
    let end = performance.now();
    m.add('dsp_ms', end - start);
    m.tick('estimate_hz', end);
    m.add('capture_to_bpm_ms', end - this.lastSampleTime);
    m.set('window_s', out.windowS);
    m.set('sample_hz', (this.timestamps.length - 1) / out.windowS);
    m.set('bpm_resolution', out.binBpm);
    m.add('snr_db', out.snrDb);
    m.once('t_first_bpm_s', (end - this.faceTime) / MSEC_PER_SEC);
    this.dispatchEvent(new CustomEvent('bpm', {detail: {
      bpm: out.bpm, bpmIbi: null, snrDb: out.snrDb, reliable: this.options.compat || out.snrDb >= 3,
      tCapture: this.lastSampleTime, tEmit: end, windowS: out.windowS,
      wave: {t0: this.lastSampleTime - out.windowS * MSEC_PER_SEC, t1: this.lastSampleTime, y: out.wave},
      spectrum: out.spectrum,
    }}));
  }
  calculateRMSSD(bpmArray) {
    if (bpmArray.length < 2) return 0;
    let squaredDiffs = [];
    for (let i = 1; i < bpmArray.length; i++) {
      let diff = (60000 / bpmArray[i]) - (60000 / bpmArray[i-1]);
      squaredDiffs.push(diff * diff);
    }
    let mean = squaredDiffs.reduce((a, b) => a + b, 0) / squaredDiffs.length;
    return Math.sqrt(mean);
  }

  // Calculate fps from timestamps
  getFps(timestamps, timeBase=1000) {
    if (Array.isArray(timestamps) && timestamps.length) {
      if (timestamps.length == 1) {
        return DEFAULT_FPS;
      } else {
        let diff = timestamps[timestamps.length-1] - timestamps[0];
        return timestamps.length/diff*timeBase;
      }
    } else {
      return DEFAULT_FPS;
    }
  }
  // Remove noise from face rescanning
  denoise(signal, rescan) {
    let diff = new cv.Mat();
    let later = signal.rowRange(1, signal.rows);
    let earlier = signal.rowRange(0, signal.rows-1);
    cv.subtract(later, earlier, diff);
    later.delete(); earlier.delete();
    for (var i = 1; i < signal.rows; i++) {
      if (rescan[i] == true) {
        let adjV = new cv.MatVector();
        let adjR = cv.matFromArray(signal.rows, 1, cv.CV_32FC1,
          new Array(signal.rows).fill(0).fill(diff.data32F[(i-1)*3], i, signal.rows));
        let adjG = cv.matFromArray(signal.rows, 1, cv.CV_32FC1,
          new Array(signal.rows).fill(0).fill(diff.data32F[(i-1)*3+1], i, signal.rows));
        let adjB = cv.matFromArray(signal.rows, 1, cv.CV_32FC1,
          new Array(signal.rows).fill(0).fill(diff.data32F[(i-1)*3+2], i, signal.rows));
        adjV.push_back(adjR); adjV.push_back(adjG); adjV.push_back(adjB);
        let adj = new cv.Mat();
        cv.merge(adjV, adj);
        cv.subtract(signal, adj, signal);
        adjV.delete(); adjR.delete(); adjG.delete(); adjB.delete();
        adj.delete();
      }
    }
    diff.delete();
  }
  // Standardize signal
  standardize(signal) {
    let mean = new cv.Mat();
    let stdDev = new cv.Mat();
    let t1 = new cv.Mat();
    cv.meanStdDev(signal, mean, stdDev, t1);
    let means_c3 = cv.matFromArray(1, 1, cv.CV_32FC3, [mean.data64F[0], mean.data64F[1], mean.data64F[2]]);
    let stdDev_c3 = cv.matFromArray(1, 1, cv.CV_32FC3, [stdDev.data64F[0], stdDev.data64F[1], stdDev.data64F[2]]);
    let means = new cv.Mat(signal.rows, 1, cv.CV_32FC3);
    let stdDevs = new cv.Mat(signal.rows, 1, cv.CV_32FC3);
    cv.repeat(means_c3, signal.rows, 1, means);
    cv.repeat(stdDev_c3, signal.rows, 1, stdDevs);
    cv.subtract(signal, means, signal, t1, -1);
    cv.divide(signal, stdDevs, signal, 1, -1);
    mean.delete(); stdDev.delete(); t1.delete();
    means_c3.delete(); stdDev_c3.delete();
    means.delete(); stdDevs.delete();
  }
  // Remove trend in signal
  detrend(signal, lambda) {
    let h = cv.Mat.zeros(signal.rows-2, signal.rows, cv.CV_32FC1);
    let i = cv.Mat.eye(signal.rows, signal.rows, cv.CV_32FC1);
    let t1 = cv.Mat.ones(signal.rows-2, 1, cv.CV_32FC1)
    let t2 = cv.matFromArray(signal.rows-2, 1, cv.CV_32FC1,
      new Array(signal.rows-2).fill(-2));
    let t3 = new cv.Mat();
    let d0 = h.diag(0), d1 = h.diag(1), d2 = h.diag(2);
    t1.copyTo(d0); t2.copyTo(d1); t1.copyTo(d2);
    d0.delete(); d1.delete(); d2.delete();
    cv.gemm(h, h, lambda*lambda, t3, 0, h, cv.GEMM_1_T);
    cv.add(i, h, h, t3, -1);
    cv.invert(h, h, cv.DECOMP_LU);
    cv.subtract(i, h, h, t3, -1);
    let s = new cv.MatVector();
    cv.split(signal, s);
    for (let c = 0; c < 3; c++) {
      let channel = s.get(c);
      cv.gemm(h, channel, 1, t3, 0, channel, 0);
      channel.delete();
    }
    cv.merge(s, signal);
    h.delete(); i.delete();
    t1.delete(); t2.delete(); t3.delete();
    s.delete();
  }
  // Moving average on signal
  movingAverage(signal, n, kernelSize) {
    for (var i = 0; i < n; i++) {
      cv.blur(signal, signal, {height: kernelSize, width: 1});
    }
  }
  // TODO solve this more elegantly
  selectGreen(signal) {
    let rgb = new cv.MatVector();
    cv.split(signal, rgb);
    // TODO possible memory leak, delete rgb?
    let result = rgb.get(1);
    rgb.delete();
    return result;
  }
  // Convert from time to frequency domain
  timeToFrequency(signal, magnitude) {
    // Prepare planes
    let planes = new cv.MatVector();
    let zeros = cv.Mat.zeros(signal.rows, 1, cv.CV_32F);
    planes.push_back(signal);
    planes.push_back(zeros);
    cv.merge(planes, signal);
    // Fourier transform
    cv.dft(signal, signal, cv.DFT_COMPLEX_OUTPUT);
    if (magnitude) {
      cv.split(signal, planes);
      let re = planes.get(0), im = planes.get(1);
      cv.magnitude(re, im, signal);
      re.delete(); im.delete();
    }
    zeros.delete(); planes.delete();
  }
  // Draw time domain signal to overlayMask
  drawTime(signal) {
    // Display size
    let displayHeight = this.face.height/2.0;
    let displayWidth = this.face.width*0.8;
    // Signal
    let result = cv.minMaxLoc(signal);
    let heightMult = displayHeight/(result.maxVal-result.minVal);
    let widthMult = displayWidth/(signal.rows-1);
    let drawAreaTlX = this.face.x + this.face.width + 10;
    let drawAreaTlY =  this.face.y
    let start = new cv.Point(drawAreaTlX,
      drawAreaTlY+(result.maxVal-signal.data32F[0])*heightMult);
    for (var i = 1; i < signal.rows; i++) {
      let end = new cv.Point(drawAreaTlX+i*widthMult,
        drawAreaTlY+(result.maxVal-signal.data32F[i])*heightMult);
      cv.line(this.overlayMask, start, end, [255, 255, 255, 255], 2, cv.LINE_4, 0);
      start = end;
    }
  }
  // Draw frequency domain signal to overlayMask
  drawFrequency(signal, low, high, bandMask) {
    // Display size
    let displayHeight = this.face.height/2.0;
    let displayWidth = this.face.width*0.8;
    // Signal
    let result = cv.minMaxLoc(signal, bandMask);
    let heightMult = displayHeight/(result.maxVal-result.minVal);
    let widthMult = displayWidth/(high-low);
    let drawAreaTlX = this.face.x + this.face.width + 10;
    let drawAreaTlY = this.face.y + this.face.height/2.0;
    let start = new cv.Point(drawAreaTlX,
      drawAreaTlY+(result.maxVal-signal.data32F[low])*heightMult);
    for (var i = low + 1; i <= high; i++) {
      let end = new cv.Point(drawAreaTlX+(i-low)*widthMult,
        drawAreaTlY+(result.maxVal-signal.data32F[i])*heightMult);
      cv.line(this.overlayMask, start, end, [255, 0, 0, 255], 2, cv.LINE_4, 0);
      start = end;
    }
  }
  // Draw tracking corners
  drawCorners(corners) {
    for (var i = 0; i < corners.rows; i++) {
      cv.circle(this.frameRGB, new cv.Point(
        corners.data32F[i*2], corners.data32F[i*2+1]),
        5, [0, 255, 0, 255], -1);
      //circle(frameRGB, corners[i], r, WHITE, -1, 8, 0);
      //line(frameRGB, Point(corners[i].x-5,corners[i].y), Point(corners[i].x+5,corners[i].y), GREEN, 1);
      //line(frameRGB, Point(corners[i].x,corners[i].y-5), Point(corners[i].x,corners[i].y+5), GREEN, 1);
    }
  }
  // Draw bpm string to overlayMask
  drawBPM(bpm, rmssd) {
    let rmssdText = `RMSSD: ${rmssd.toFixed(2)}`;
    cv.putText(this.overlayMask, bpm.toFixed(0).toString(),
      new cv.Point(this.face.x, this.face.y - 10),
      cv.FONT_HERSHEY_PLAIN, 1.5, [255, 0, 0, 255], 2);
    
        // Draw RMSSD
      cv.putText(
          this.overlayMask,
          rmssdText,
          new cv.Point(this.face.x, this.face.y - 30),  // Above the BPM text
          cv.FONT_HERSHEY_PLAIN,
          1.2,
          [0, 255, 0, 255],  // Green color for RMSSD
          2
        );
  }
  // Clean up resources
  stop() {
    clearInterval(this.rppgTimer);
    clearInterval(this.scanTimer);
    clearInterval(this.housekeepingTimer);
    if (this.stopClock) this.stopClock();
    if (this.webcam) {
      this.webcamVideoElement.pause();
      this.webcamVideoElement.srcObject = null;
    }
    if (this.stream) {
      this.stream.getVideoTracks()[0].stop();
    }
    this.invalidateFace();
    this.streaming = false;
    this.frameRGB.delete();
    this.lastFrameGray.delete();
    this.frameGray.delete();
    this.overlayMask.delete();
  }
}
