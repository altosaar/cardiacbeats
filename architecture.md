# Architecture

Handoff notes for speeding up cardiacbeats. This covers how the code works,
where time and memory go (with measurements), and the constraints on
changing it. Numbers are from tag `v0.1.0`.

This describes v0.1.0, the baseline. For v2 (`cardiacbeats.js` and
friends), see README.md and the ledger in spec.md; `profile/profile.mjs`
became `test/harness.mjs`.

## Overview

cardiacbeats estimates heart rate from webcam video using remote
photoplethysmography (rPPG): blood volume changes cause tiny periodic changes
in skin color, which show up most strongly in the green channel. It is a
port of [heartbeat-js](https://github.com/prouast/heartbeat-js) (GPL-3.0),
plus a realtime measurement readout.

It is a static site with no build step and no dependencies other than
OpenCV.js, which is loaded at runtime from `https://docs.opencv.org/3.4/opencv.js`.
Everything runs on the browser main thread.

| File | Role |
| --- | --- |
| `index.html` | Hidden `<video>`, visible 640x480 `<canvas>`, `<pre id="stats">` readout |
| `index.js` | Loads OpenCV.js, constructs `Heartbeat`, renders the readout every animation frame |
| `heartbeat.js` | `Heartbeat` class: capture, face detection, signal extraction, HR estimation, drawing, timing instrumentation |
| `haarcascade_frontalface_alt.xml` | OpenCV Haar cascade for face detection (Intel license in file header) |
| `profile/profile.mjs` | Headless Chrome profiling harness (see [Profiling](#profiling)) |

The demo is configured in `index.js:81` as
`new Heartbeat("webcam", "canvas", HAARCASCADE_URI, 30, 6, 250)`: target
30 fps, 6 s window, one estimate every 250 ms.

## Runtime structure

`init()` (`heartbeat.js:101`) opens the camera at exactly 640x480, allocates
persistent `cv.Mat`s, loads the cascade into the Emscripten filesystem, and
starts two independent timers. Neither timer is synchronized to camera
frames.

```
setInterval 33.3 ms ─► processFrame()        per tick: capture, detect, sample, draw
setInterval 250 ms  ─► rppg()                per tick: filter window, estimate BPM
requestVideoFrameCallback ─► store latest frame metadata (capture timestamps)
requestAnimationFrame      ─► renderStats()  (index.js) readout text
```

### processFrame (`heartbeat.js:140`)

1. Copy `frameGray` to `lastFrameGray` (only used by the disabled tracker).
2. `cap.read(frameRGB)`: OpenCV.js `VideoCapture` does `drawImage` of the
   video onto an internal canvas, then `getImageData` into the RGBA Mat.
3. `cvtColor` RGBA → gray, full frame.
4. Face detection (`detectFace`, `heartbeat.js:217`):
   `detectMultiScale(gray, faces, 1.1, 3, 0)` on the full 640x480 frame with
   no min/max size. It runs on every frame while no face is known, and once
   per `RESCAN_INTERVAL` (1 s) once a face is found. Between rescans the face
   rectangle is fixed; optical-flow tracking (`trackFace`) exists but is
   disabled. If a rescan finds no face, `invalidateFace` clears the whole
   signal buffer.
5. If there is a face: build a mask for the forehead region (x 30–70 %,
   y 10–25 % of the face box), take `cv.mean` of RGBA under the mask, and
   push `[R, G, B]`, `Date.now()` and a rescan flag into rolling buffers of
   `targetFps * windowSize + 1` = 181 samples.
6. Draw the face rectangle, paint `overlayMask` (plots and text from the last
   `rppg`) in red, then `cv.imshow` the frame to the canvas (`putImageData`).

### rppg (`heartbeat.js:326`)

Runs only once the buffer has 180 or more samples. It works on an N x 1
3-channel float Mat (N = 181):

1. `fps = N / (t_last - t_first)` from the `Date.now()` timestamps
   (`getFps`, `heartbeat.js:402`).
2. `denoise`: removes step discontinuities at samples flagged as rescans by
   subtracting the frame-to-frame jump from all later samples.
3. `standardize`: per-channel z-score.
4. `detrend`: smoothness-priors detrending (Tarvainen et al. 2002),
   `x ← (I − (I + λ² DᵀD)⁻¹) x`, where D is the (N−2) x N second-difference
   matrix. It builds dense N x N matrices and does a full LU inverse on every
   call. λ is passed as `fps`, so it changes slightly on every call.
5. `movingAverage`: 3 passes of a box blur with kernel `max(floor(fps/6), 2)`.
6. `selectGreen`: keep channel G only.
7. Draw the time-domain signal into `overlayMask`.
8. `timeToFrequency`: complex `cv.dft`, then the magnitude spectrum.
9. Band limits: bins for 42–240 BPM. `minMaxLoc` inside the band gives the
   peak bin k, and `bpm = k * fps / N * 60`. There is no windowing,
   zero-padding or peak interpolation, so the resolution is one bin:
   `60 * fps / N` ≈ 8.4 BPM at 25 fps, 10 BPM at 30 fps.
10. RMSSD of the last 10 BPM estimates, converted to intervals. This is
    variability between successive window estimates, not beat-to-beat HRV.
11. Draw the spectrum and the BPM/RMSSD text into `overlayMask`; record stats.

### Measurement readout

`Heartbeat.stats` keeps rolling windows (30 samples) of `performance.now()`
timings. `renderStats` in `index.js` shows mean ± sd.

| Readout | Definition |
| --- | --- |
| Frame rate | 1000 / mean interval between `processFrame` calls |
| new camera frames | Frame rate x fraction of reads whose `presentedFrames` changed, i.e. not a duplicate |
| estimator fps | `fps` used by `rppg`, plus the time span of the window |
| Update rate | 1000 / mean interval between successful estimates |
| capture to read | `cap.read` finish time − frame `captureTime` (from `requestVideoFrameCallback`; falls back to `presentationTime`) |
| frame processing | Duration of `processFrame` |
| estimate compute | Duration of `rppg` |
| capture to BPM | Estimate finish time − capture time of the newest sample |

"capture to BPM" is only the delay for the newest sample. Because each
estimate averages over the whole window, it effectively reflects the heart
rate about half a window (~3–3.5 s) earlier.

## Profiling

Run it with:

```
cd profile && npm install && node profile.mjs            # both scenarios, 30 s each
node profile.mjs --scenario face --seconds 60 --warmup 10 --headed
```

The harness serves the repo, launches Chrome with a fake 640x480 camera,
injects timing wrappers around every `Heartbeat` method and the OpenCV.js
calls they make (`cv.*`, `Mat.copyTo/setTo`, `detectMultiScale`,
`VideoCapture.read`), and records a CDP sampling CPU profile, long tasks,
heap sizes after forced GC, and a wasm heap-top probe (address of a fresh
4 MB `malloc`). Results go to `profile/results/<scenario>.json`, plus a
`.cpuprofile` you can open in DevTools.

The fake camera shows a test pattern, not a face, so there are two
scenarios:

- **face**: `detectFace` still runs the real cascade (same cost), but always
  reports a fixed face box. This exercises the full pipeline with the real
  code path: detection once per second, estimates at 4 Hz.
- **noface**: unmodified code with no face found, so detection runs on every
  frame. This is what a user sees before their face is detected.

The cascade's cost depends on image content, so re-profile with a real
webcam and face (`--headed` with a real device, removing the fake-device
flags) before relying on absolute detection numbers.

### Results (v0.1.0, 60 s per scenario)

Environment: Apple M1 Max (10 cores), macOS, Chrome 153.0.8010.54 headless,
OpenCV.js from the `3.4` docs URL (wasm, last-modified 2026-06-04),
Playwright 1.63.

**face scenario**: 25.4 frames/s processed of 30 targeted; main thread
35 % busy.

| Function | calls/s | mean ms | p95 ms | max ms | ms per s |
| --- | ---: | ---: | ---: | ---: | ---: |
| processFrame (total) | 25.4 | 11.74 | 5.90 | 236.9 | 297.8 |
| └ detectMultiScale | 1.0 | 212.71 | 225.5 | 228.8 | 209.2 |
| └ VideoCapture.read | 25.4 | 2.13 | 2.50 | 7.6 | 53.9 |
| └ imshow | 25.4 | 0.64 | 0.80 | 1.5 | 16.2 |
| └ cvtColor | 25.4 | 0.24 | 0.30 | 0.4 | 6.1 |
| └ mean (ROI) | 25.4 | 0.22 | 0.30 | 0.4 | 5.6 |
| └ Mat.setTo | 29.4 | 0.15 | 0.20 | 0.4 | 4.3 |
| rppg (total) | 4.0 | 8.80 | 9.40 | 10.1 | 35.2 |
| └ detrend | 4.0 | 8.03 | 8.50 | 8.8 | 32.1 |
| &nbsp;&nbsp;└ invert (181x181 LU) | 4.0 | 6.15 | 6.40 | 6.8 | 24.6 |
| &nbsp;&nbsp;└ gemm | 16.0 | 0.44 | 1.80 | 2.0 | 7.1 |
| └ everything else in rppg | 4.0 | < 0.8 | | | < 3 |

- Readout at end: 25.96 Hz frames (interval 38.5 ± 32.5 ms), 25.1 Hz new
  camera frames, 4.08 Hz updates (245 ± 94 ms), capture-to-read
  39.3 ± 6.8 ms, capture-to-BPM 94 ± 88 ms, estimator window 7.13 s at
  25.39 fps, bin width 8.42 BPM.
- Long tasks: 59 per minute totalling 12.7 s, one per detection.
- CPU self time: idle 64.6 %, `wasm-function[7310]` 20.2 % (the cascade;
  matches detectMultiScale time), `drawImage` 4.3 %, `wasm-function[1933]`
  2.4 % (matches `cv.invert`), `Module.imshow` 1.4 %, `getImageData` 0.9 %.
- Memory: JS heap after GC is flat (19.0 → 20.0 MB). **The wasm heap top
  grows 537 KB/s** (10.5 → 42.0 MB in 60 s); see the detrend leak below.

**noface scenario**: 4.68 frames/s; main thread ~100 % busy.

| Function | calls/s | mean ms | p95 ms | ms per s |
| --- | ---: | ---: | ---: | ---: |
| processFrame | 4.8 | 213.05 | 222.9 | 1012.0 |
| └ detectMultiScale | 4.8 | 209.29 | 219.0 | 994.1 |
| └ VideoCapture.read | 4.8 | 2.45 | 3.4 | 11.6 |
| └ imshow | 4.8 | 0.71 | 0.8 | 3.4 |

- 285 long tasks per minute (60.6 s total); CPU is 94.8 % in
  `wasm-function[7310]`.
- The page stays at ~4.7 fps and is barely responsive until a face is found.
  No wasm heap growth.

### Per-call wasm leak measurements

Each step was called directly 50 times on random 181-sample signals, and
the growth of the malloc top was measured:

| Step | Leaked per call |
| --- | ---: |
| `detrend` | 132,357 B |
| `denoise` (with one rescan) | 1,089 B |
| `selectGreen` + `drawTime` + `timeToFrequency` | 237 B |
| `processFrame` mask pattern | 58 B |
| `standardize`, `movingAverage` | 0 |

At 4 estimates per second the detrend leak is ~530 KB/s, which is the
whole observed growth. The build allows heap growth up to 2 GB, so the page
doesn't crash right away. The heap doubles from 128 MB after about 4
minutes, and would reach the 2 GB limit after roughly an hour.

## Bottlenecks, ranked

1. **Haar face detection on the full frame (~213 ms per call).** This is
   ~63 % of measured main-thread work with a face (209 of ~333 ms/s) and
   ~99 % without one. With a face, each rescan blocks the thread for ~213 ms
   once a second. That's consistent with processing running at 25.4 fps
   rather than 30, frame intervals have 32 ms sd,
   and latency has 88 ms sd. Without a face it caps the page at ~4.7 fps.
   Contributing causes in the code: it runs at full 640x480; no `minSize`
   (the constant `REL_MIN_FACE_SIZE = 0.4` at `heartbeat.js:5` is defined
   but unused); scale factor 1.1; single-threaded wasm on the main thread.
2. **Frame acquisition (`VideoCapture.read`, 2.1 ms/frame, 54 ms/s, ~16 %
   of measured main-thread work, the largest cost after detection).** `drawImage` then `getImageData` of a whole
   640x480 frame on a canvas without `willReadFrequently`. Chrome logs a
   warning about this. It allocates a new 1.2 MB `ImageData` every frame,
   although only the forehead ROI mean and a grayscale image for detection
   are needed.
3. **`detrend` (8 ms per estimate, 91 % of `rppg`), plus the 132 KB/call
   leak.** It builds a dense 181x181 system and does an O(N³) LU inversion
   every 250 ms, although the matrix depends only on N and λ. The leak
   (`heartbeat.js:463`): the `h.diag(k)` views are never deleted and keep the
   original (N−2) x N buffer alive after `gemm` reallocates `h`. Other
   un-deleted Mats: `MatVector.get` results in `detrend`, `planes` and
   `powerSpectrum` in `timeToFrequency`, `rowRange` views in `denoise`, and
   the placeholder `new cv.Mat()` in `processFrame` (`heartbeat.js:192`).
4. **Display (`imshow` 0.64 ms + `setTo` + `rectangle` per frame).** It
   round-trips the full RGBA frame back through a Mat to `putImageData` just
   to draw an overlay on the video.
5. **Timer-driven scheduling.** `setInterval(33.3 ms)` isn't tied to camera
   frames: some ticks re-read the same frame (duplicate samples go into the
   signal), and detection stalls cause dropped ticks. The actual sampling
   rate then differs from `targetFps`, so the 181-sample window spans 7.1 s
   instead of 6 s, and `fps` (and so λ, the kernel size and the BPM scaling)
   varies. Timestamps use `Date.now()` (1 ms resolution).
6. **Smaller per-frame work:** `lastFrameGray` copy and full-frame
   `cvtColor` every frame, even though gray is only needed for detection
   (1/s) and for the disabled tracker.

## Accuracy notes relevant to optimization

These aren't speed problems, but changes to the pipeline will interact
with them:

- BPM resolution is one DFT bin (8–10 BPM). There's no windowing,
  zero-padding or interpolation.
- `getFps` uses `N / (t_last − t_first)`; the unbiased rate is
  `(N − 1) / (t_last − t_first)` (~0.55 % high at N = 181).
- The detrend λ is set to the frame rate, so it changes every estimate. Any
  caching of the detrend operator needs λ and N to be fixed.
- Signal samples are taken from duplicate camera frames when the timer
  fires faster than the camera.
- "RMSSD" is computed from window-level BPM estimates, not beat intervals.

## Canonical optimization directions

Candidate approaches for the planning agent to evaluate against the
profile. Re-run `profile/profile.mjs` before and after each one.

- **Detection:** detect on a downscaled gray image (e.g. 160x120 or
  320x240) and scale the rectangle back up; pass `minSize` from
  `REL_MIN_FACE_SIZE`; restrict the search to around the last face; move
  detection off the main thread (Web Worker with its own OpenCV.js instance,
  frames sent as `ImageBitmap`/`VideoFrame`); or replace the Haar cascade
  with a modern detector (e.g. MediaPipe/BlazeFace via WASM/WebGPU).
- **Scheduling:** drive capture from `requestVideoFrameCallback` so there's
  exactly one sample per camera frame with its `captureTime`/`mediaTime`;
  use those timestamps (or `performance.now()`) instead of `Date.now()`;
  define the window by time, not sample count.
- **Acquisition:** `getContext('2d', {willReadFrequently: true})`, read only
  the ROI (`getImageData` on a sub-rectangle) plus a small downscaled frame
  for detection, or use WebCodecs `VideoFrame.copyTo`; reuse buffers.
- **Signal processing:** fix the Mat leaks (every `diag`/`rowRange`/`get`
  view needs `delete()`); replace the dense inverse with a banded
  (pentadiagonal) solve, O(N), or cache the operator for fixed N and λ. The
  whole rPPG chain on 181 x 3 floats is small enough to do in plain JS
  typed arrays without OpenCV.
- **Rendering:** draw the video with `drawImage` and overlay plots/text with
  Canvas 2D (or a second canvas) instead of `imshow` of a composited Mat.
- **Runtime:** pin and self-host a specific OpenCV.js build (the `3.4` docs
  URL is rebuilt over time), consider a SIMD/threaded build, or a custom
  build with only the modules used.

## Constraints

- **License:** GPL-3.0, inherited from heartbeat-js (Philipp Rouast holds
  most of the copyright). Derivative code must stay GPL-3.0. Relicensing
  (e.g. to MIT) needs his permission or a clean-room reimplementation.
- **Reference behavior:** tag `v0.1.0` is the baseline, and commit
  `10e89a7` is the unmodified import. Behavior changes to the estimator
  (window, λ, band, ROI) change the output and should be deliberate and
  measured, not side effects of speedups.
- The camera must be served from `localhost` or HTTPS.
