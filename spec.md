# cardiacbeats v2: speed and modernization spec

Sep 28, 2026 · @jaan

## Goal and non-goals

cardiacbeats v2 turns webcam video into two timestamped streams for Tone.js: a `beat` event per detected pulse and a continuous `bpm` value, with every stage measured and shown on screen. The pipeline must process every camera frame with no main-thread stalls, in Chrome and Firefox on desktop and Android, with no build step and no dependency that is not pinned and self-hosted.

**What fast means here**

1. A `beat` event reaches the Tone.js adapter within 300 ms of the pulse peak arriving at the camera on desktop, 400 ms on a mid-range phone. The floor is physical: camera capture latency (30–70 ms) plus the time to confirm a peak has passed (about a quarter pulse period, 150–250 ms). A predictor for the next beat cancels this for periodic sounds.
2. `bpm` updates on every camera frame (30 Hz), each update computed within 10 ms of its newest sample. v0.1.0 updates 4 times a second with 94 ± 88 ms of latency and 8.4 BPM resolution; v2 targets 0.5 BPM resolution and tracks a real change within two beats via inter-beat intervals.
3. Steady state has zero tasks longer than 50 ms on the main thread and drops no camera frames. v0.1.0 blocks for 213 ms once a second and processes 25 of 30 frames.
4. Memory is flat for an hour. v0.1.0 leaks 537 KB/s of wasm heap.
5. A face is found within 1 s of the camera starting and the first `bpm` arrives one window later.

**Non-goals**

- Clinical accuracy or true beat-to-beat HRV. The music needs a stable rate and well-timed beats, not a diagnosis.
- New product features beyond the metrics panel and the Tone.js adapter.
- A framework or bundler. Plain ES modules stay unless a kept approach cannot work without one.
- Silent changes to the v0.1.0 estimator. Every behavior change ships behind a flag and is measured against fixtures first (see Regression testing).
- iOS as a hard target. Chrome and Firefox on iOS run WebKit, so iOS gets best-effort support through the same capability checks, verified by the in-page self-test.

Open question: is the desktop `beat` latency budget of 300 ms acceptable for the intended musical mappings, or is the predicted-next-beat path required from day one?

## Baseline: v0.1.0

One Haar cascade call on the full 640x480 frame costs 213 ms and is 63 % of measured main-thread work with a face found, 99 % without one. Everything else per frame is under 3 ms, and the estimator leaks 132 KB of wasm heap per call. Numbers are from `profile/profile.mjs`, face scenario, 60 s, Apple M1 Max, Chrome 153 headless.

| Stage | Calls/s | ms per call | ms per s | Share of measured work | Direction |
| --- | --: | --: | --: | --: | --- |
| `detectMultiScale`, full frame, no `minSize` | 1.0 | 212.7 | 209 | 63 % | Downscale, `minSize`, worker, or replace the cascade |
| `VideoCapture.read`: `drawImage` + 1.2 MB `getImageData` | 25.4 | 2.13 | 54 | 16 % | Read only the ROI |
| `rppg` total (`detrend` 8.0 of 8.8 ms: dense 181x181 inverse) | 4.0 | 8.80 | 35 | 11 % | Banded solve in typed arrays |
| `imshow` + `setTo` + `rectangle` | 25.4 | 0.83 | 21 | 6 % | Show the `<video>`, overlay a canvas |
| `cvtColor` + `mean` + gray copy | 25.4 | 0.46 | 12 | 4 % | Drop per-frame gray |

**Everything that follows from it**

- 25.4 of 30 frames/s processed; frame interval 38.5 ± 32.5 ms; 59 long tasks per minute totalling 12.7 s, one per detection.
- Capture-to-BPM 94 ± 88 ms at a 4 Hz estimate cadence; the 181-sample window spans 7.13 s at 25.4 fps instead of 6 s, so the DFT bin is 8.42 BPM.
- `setInterval` is not tied to camera frames: duplicate frames enter the signal, and the detection stall drops ticks.
- Wasm heap grows 537 KB/s (the `detrend` leak times 4 calls/s); the 2 GB ceiling arrives after about an hour.
- Without a face the page runs at 4.7 fps with the main thread 100 % busy and 285 long tasks per minute.

The harness is Chrome-only and uses a test pattern, not a face, so detection cost is a stand-in. Section Regression testing adds Firefox and a synthetic face fixture.

## Target architecture

The main thread does one cheap thing per camera frame: read a 16x16 ROI and push one sample. Face detection runs in a worker at 5 Hz, the DSP runs every frame in typed arrays, and the host page consumes events. No stage copies the full frame.

&#91;embedded content: target architecture · main-thread path, detector worker, host page\]

The left column is the per-frame path in `requestVideoFrameCallback` order; the worker returns geometry stamped with its frame's `captureTime`, so the sampler applies it to the right frame and `face_age_ms` is exact. Three clocks meet at the bus: camera `captureTime`, `performance.now()` for every stage, and `AudioContext` time through `toAudioTime()`.

**Module layout, no build step:** `cardiacbeats.js` (engine, `EventTarget`), `capture.js` (rVFC clock and ROI sampler), `detector-worker.js` with `detectors/blaze.js`, `detectors/yunet.js`, `detectors/haar.js`, `dsp.js` (pure functions on typed arrays), `beats.js` (peak picker and predictor), `metrics.js`, `panel.js`, `tone-adapter.js`, `vendor/<name>@<version>/`.

## Feasibility: modern replacements for the OpenCV pieces

Every OpenCV.js piece has a portable replacement that works in Chrome and Firefox on desktop and Android today. The detector moves to [MediaPipe Face Detector](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector) (BlazeFace short-range: 128x128 input, 6 keypoints, 2.94 ms per frame on a Pixel 6 CPU per Google's benchmark), capture moves to `requestVideoFrameCallback`, and the signal chain moves to typed arrays. OpenCV.js becomes optional: the only reason to keep a pinned 4.x or 5.0 build is YuNet as a fallback detector. Checked 2026-09-28.

| OpenCV.js piece today | Candidate | Why | Verdict |
| --- | --- | --- | --- |
| Haar `detectMultiScale`, 213 ms | MediaPipe Tasks `FaceDetector` in a Web Worker ([web guide](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector/web_js), `@mediapipe/tasks-vision`, Apache-2.0) | Runs on WASM CPU everywhere; GPU delegate optional; keypoints place the forehead ROI without a landmark model | Primary |
|  | OpenCV `FaceDetectorYN` (YuNet) in OpenCV.js 4.x+ ([OpenCV's own web sample](https://github.com/opencv/opencv/blob/master/samples/dnn/js_face_recognition.html) runs it at 320x320) | Keeps OpenCV; small ONNX model; needs a recent build ([TechStark/opencv-js](https://github.com/TechStark/opencv-js/releases) ships 4.13 and 5.0 wasm) | Fallback if MediaPipe fails on a target browser |
|  | Shape Detection `FaceDetector` ([web.dev](https://web.dev/shape-detection)) | Still behind a Chrome flag, absent in Firefox | Rejected |
|  | Haar on a 160x120 gray image with `minSize` | No new dependency; 16x fewer pixels | First cheap step, then last-resort fallback |
| `VideoCapture.read` (1.2 MB `getImageData` per frame) | `requestVideoFrameCallback` + `drawImage` of the ROI into a 16x16 canvas + `getImageData` with `willReadFrequently` | One sample per camera frame, with `captureTime`; reads 1 KB not 1.2 MB | Primary |
|  | WebCodecs `VideoFrame.copyTo` | Chrome and Firefox desktop only; no WebCodecs in Firefox for Android | Optional Chrome fast path, behind a capability check |
|  | `MediaStreamTrackProcessor` | Not in Firefox; Safari 18 has it worker-only; Chrome's is a non-standard main-thread version | Rejected |
| `cv.Mat` pipeline: dense 181x181 inverse, `cv.dft` | Float64Array DSP: pentadiagonal solve for smoothness priors (O(N)), radix-2 FFT with Hann window and zero-padding | 8.0 ms to under 0.1 ms; sub-BPM resolution; no leaks by construction | Primary |
| `imshow` of a composited Mat | Visible `<video>` element + transparent overlay `<canvas>` | No per-frame copy of the video | Primary |
| OpenCV.js 3.4 from the docs URL (rebuilt over time) | None; or a pinned, self-hosted `@techstark/opencv-js` 4.13 / 5.0 build only if YuNet is kept ([OpenCV 5.0.0 shipped 2026-06-06](https://opencv.org/opencv-5/)) | Reproducible builds; SIMD builds exist | Drop unless a fallback needs it |
| GPU compute | WebGPU | Firefox ships it on Windows and Apple-silicon macOS only; Linux is Nightly, Android is behind a flag ([status wiki](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)) | Not a dependency; this pipeline is tiny compute |

**Platform APIs the plan relies on or avoids**

| API | Chrome desktop / Android | Firefox desktop | Firefox Android | WebKit (iOS Chrome, Firefox, Safari) | Use in v2 |
| --- | --- | --- | --- | --- | --- |
| `requestVideoFrameCallback` ([caniuse](https://caniuse.com/mdn-api_htmlvideoelement_requestvideoframecallback), [Firefox bug 1919367](https://bugzilla.mozilla.org/show_bug.cgi?id=1919367)) | 83+ | 132+ | 132+ | 15.4+ | Frame clock; `requestAnimationFrame` fallback |
| WebCodecs `VideoFrame` ([caniuse](https://caniuse.com/webcodecs), [web-features](https://web-platform-dx.github.io/web-features-explorer/features/webcodecs)) | 94+ | 130+ | No | 26+ | Optional fast path only |
| `MediaStreamTrackProcessor` ([caniuse](https://caniuse.com/mdn-api_mediastreamtrackprocessor), [web-features](https://web-platform-dx.github.io/web-features-explorer/features/insertable-streams)) | Non-standard | No | No | 18+, workers only | Avoid |
| Shape Detection `FaceDetector` | Flag only | No | No | No | Avoid |
| WebGPU | 113+ / 121+ | 141+ Windows, 145+ Apple silicon, Linux Nightly | Flag | 26+ | Avoid as a dependency |
| OffscreenCanvas in workers, WASM SIMD | Yes | Yes | Yes | Yes (Baseline since 2023) | Detector worker |
| Web Worker + `createImageBitmap(video)` transfer | Yes | Yes | Yes | Yes | Send frames to the detector |

Tone.js is at [15.x on npm](https://www.npmjs.com/package/tone) (MIT); the adapter targets its `Tone.getTransport()` / `Tone.getContext()` API.

To measure before choosing (numbers vary by build): download size of `@mediapipe/tasks-vision` wasm + model versus a pinned OpenCV.js with dnn, and cold-start time to first detection on the target phone. Both are startup metrics in the harness.

## Approach ladder

Twelve independent experiments, ordered so each is measurable on its own and the cheap, behavior-preserving ones land first. Each lives behind a URL flag (`?detector=`, `?capture=`, `?dsp=`, `?render=`, `?worker=`) so the human can A/B any of them live; a kept approach flips its flag default, a discarded one is deleted with its numbers recorded in the ledger. Expected gains are against the v0.1.0 baseline above; the keep criterion is what the harness must show in both Chrome and Firefox.

| # | Approach | What changes | Expected effect | Behavior change? | Keep if |
| --- | --- | --- | --- | --- | --- |
| A1 | Fix the Mat leaks | `delete()` every `diag`/`rowRange`/`get` view; delete `planes`, `powerSpectrum`, the placeholder Mat | Wasm heap flat instead of +537 KB/s | None | Heap growth 0 over 10 min; outputs bit-identical on signal fixtures |
| A2 | Frame clock from `requestVideoFrameCallback` | Sample once per camera frame with `metadata.captureTime`; window defined by time (6.0 s), not 181 samples; `performance.now()` everywhere | 30 samples/s, 0 duplicates; window 6.0 s not 7.1 s | Yes: no duplicate samples; `fps` becomes stable | BPM on video fixtures within 1 bin of baseline; duplicate rate 0 |
| A3 | ROI-only capture | `drawImage` of the forehead ROI into a 16x16 `willReadFrequently` canvas; mean from 256 pixels (two-step downscale or imageSmoothingQuality high if one step under-samples); drop per-frame `cvtColor` and `lastFrameGray` | Read 2.13 ms to under 0.2 ms; frame task under 1 ms | Mean over bilinear-downscaled pixels, not all pixels | ROI mean within 0.5 % of full-pixel mean on fixtures; frame p95 under 2 ms |
| A4 | Cheaper Haar | Detect on a 160x120 gray image with `minSize` from `REL_MIN_FACE_SIZE`; search near the last box; rescan at 5 Hz | 213 ms to roughly 15 to 40 ms per detection | Box rounding to 4 px | Box IoU at least 0.7 versus baseline on fixtures; recall unchanged |
| A5 | Detector in a Web Worker | Own OpenCV.js or MediaPipe instance; frames sent as `ImageBitmap` at 5 Hz; box returned with its frame's `captureTime` | Main-thread long tasks to 0 | None | Long tasks 0 per minute in steady state; detection age under 250 ms p95 |
| A6 | BlazeFace via MediaPipe | Replace Haar with `FaceDetector` (short-range, 128x128); ROI from the eye keypoints (forehead) and optionally cheeks | 2 to 10 ms per detection on CPU wasm; rotation tolerance | Different box geometry; ROI recomputed from keypoints | Detection recall at least baseline on fixtures; ROI mean signal-to-noise not lower; download size recorded |
| A7 | DSP in typed arrays | Pentadiagonal solve replaces the dense inverse; Hann window, 4x zero-pad, parabolic peak interpolation; estimate every frame | `rppg` 8.8 ms to under 0.2 ms; cadence 4 Hz to 30 Hz; resolution 8.4 to about 0.5 BPM | Yes (flagged): interpolation and windowing | Detrended signal within 1e-4 of the dense solve on signal fixtures; BPM error on synthetic fixtures at most 1 BPM |
| A8 | Beat detector | 2nd-order Butterworth band-pass 0.7 to 4 Hz on the pulse wave; adaptive-threshold peak picking with one-sample confirmation; emits `beat` with peak `captureTime`, IBI, confidence | First `beat` stream; BPM tracks a change within two beats | New output | Peak timing error sd at most 50 ms and false beats at most 2 % on synthetic video fixtures |
| A9 | Render without `imshow` | Show the `<video>` element; draw box, ROI, plots on a transparent overlay canvas | 0.8 ms per frame to about 0.1 ms; no 640x480 `putImageData` on phones | None | Frame p95 lower; visual check by the human |
| A10 | Drop OpenCV.js | Remove the script when A6 and A7 are kept | Roughly 8 MB less download; seconds off cold start; over 100 MB less memory (measure) | None if A6/A7 kept | Time-to-first-BPM lower on desktop and phone; all fixtures pass |
| A11 | Chrominance method (POS or CHROM) | Replace green-only with [POS](https://doi.org/10.1109/TBME.2016.2609282) or [CHROM](https://doi.org/10.1109/TBME.2013.2266196) on the RGB means | Robustness to motion and lighting | Yes (flagged) | BPM error on recorded fixtures lower than green-only; otherwise discard |
| A12 | Predicted next beat | Phase-locked predictor from the last 4 IBIs; adapter schedules audio at the predicted time | Audible events land on the beat instead of 250 ms late | New output | Prediction error sd at most 60 ms on synthetic fixtures at steady rate |

**Order and dependencies.** A1, A2, A3, A9 first (no behavior change, quick wins), then A7, then A4 as the cheap detector fix, then A5 and A6 together (the worker is where the new detector goes), then A10, A8, A12, and A11 last. A11 and A12 need the ground-truth fixtures from Regression testing.

**Held in reserve, try only if a keep criterion above fails on a phone:** WebCodecs `VideoFrame.copyTo` capture (Chrome only), a WebGL mipmap reduction for the ROI mean, a SIMD/threaded OpenCV.js build (needs COOP/COEP headers), and MediaPipe's GPU delegate.

## Latency and metrics

Every stage is timed in one clock, `performance.now()` milliseconds, from the camera's `captureTime` to the moment the Tone.js adapter is called, and every metric below is shown live on the page and asserted in the harness. Budgets are p95 unless stated; desktop is a laptop-class machine, phone a mid-range Android from the last three years.

**Clock rules.** Sample time is `metadata.captureTime` from `requestVideoFrameCallback` (fallback `receiveTime`, then the callback's `now`). Never `Date.now()`. Serve `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` so `performance.now()` keeps microsecond precision in Firefox and Chrome; without isolation Firefox rounds to about 1 ms, which hides sub-millisecond stage timings. Audio time is mapped once per second via `AudioContext.getOutputTimestamp()`, giving `audioTime = contextTime + (t − performanceTime) / 1000`.

| Metric | Definition | Desktop budget | Phone budget |
| --- | --- | --- | --- |
| `camera_hz` | New camera frames per second (rVFC callbacks with a changed `presentedFrames`) | ≥ 29 | ≥ 24 |
| `frame_drops` | Gaps in `presentedFrames` per minute | 0 | ≤ 5 |
| `capture_to_frame_ms` | Callback `now` − `captureTime`; the camera and compositor pipeline | report (flag > 80) | report (flag > 120) |
| `sample_ms` | ROI draw + read + mean | ≤ 0.5 | ≤ 1.5 |
| `frame_task_ms` | Whole per-frame callback (p50 / p95 / max) | p95 ≤ 2, max ≤ 16 | p95 ≤ 6, max ≤ 33 |
| `long_tasks_per_min` | Tasks over 50 ms (`PerformanceObserver` `longtask` in Chrome; portable proxy: frame tasks over 50 ms) | 0 | 0 |
| `detect_ms` | Detector inference, measured in the worker | ≤ 10 | ≤ 30 |
| `detect_hz` | Detections per second | ≥ 5 | ≥ 3 |
| `face_age_ms` | Now − `captureTime` of the last accepted box | ≤ 250 | ≤ 400 |
| `dsp_ms` | One estimate: detrend, filter, spectrum, peak | ≤ 0.3 | ≤ 1 |
| `estimate_hz` | `bpm` updates per second | 30 | ≥ 20 |
| `capture_to_bpm_ms` | `bpm` emit time − `captureTime` of its newest sample | ≤ 50 | ≤ 80 |
| `beat_latency_ms` | `beat` emit time − `captureTime` of the detected peak | ≤ 300 | ≤ 400 |
| `beat_pred_err_ms` | Predicted next beat − detected beat (A12), sd over 30 beats | ≤ 60 | ≤ 60 |
| `window_s`, `sample_hz` | Actual window span and effective sample rate | 6.0 ± 0.1, 30 ± 0.5 | 6.0 ± 0.1, camera rate ± 0.5 |
| `bpm_resolution` | Bin width after zero-padding and peak interpolation | ≤ 0.5 BPM | ≤ 0.5 BPM |
| `snr_db` | Spectral peak over band mean; `bpm` is marked unreliable below 3 dB | report | report |
| `heap_mb` | JS heap (Chrome `performance.memory`, CDP in the harness) and wasm heap if OpenCV is loaded | growth ≤ 1 MB per 10 min | same |
| `audio_out_ms` | `AudioContext.baseLatency + outputLatency` | report | report |
| `t_first_frame_s`, `t_face_s`, `t_first_bpm_s`, `download_kb` | Cold start from page load | ≤ 2, ≤ 1 after camera, ≤ 6.5, report | ≤ 4, ≤ 1.5, ≤ 6.5, report |

**Two latencies to keep separate on screen.** `capture_to_bpm_ms` is the pipeline delay; the spectral `bpm` also carries an inherent delay of half the window (about 3 s) because it averages six seconds of signal. The panel shows both, labelled, and shows the IBI-based rate beside the spectral one so the musician can pick which drives the music.

**Measurement mechanics.** Each metric keeps a 150-sample ring buffer of `performance.now()` differences; p50/p95/max come from a sorted copy every 250 ms. Text updates at 4 Hz; the waveform, spectrum and latency strip redraw on every frame. The panel's own draw time is a metric (`render_ms`, budget 1 ms) so the display cannot hide its own cost.

## Metrics display and visual style

Black on white (inverted in dark mode), one system monospace font at exactly two sizes, 2 px solid borders, and no color: a metric over budget inverts its cell. Nothing is downloaded for the look, no webfont, no icon, no image, and the whole panel is plain DOM plus three `<canvas>` elements.

```css
:root { --bg: #fff; --fg: #000; --s: 12px; --l: 24px; --b: 2px; }
@media (prefers-color-scheme: dark) { :root { --bg: #000; --fg: #fff; } }
html { background: var(--bg); color: var(--fg);
       font: var(--s)/1.25 ui-monospace, Menlo, Consolas, monospace; }
.l    { font-size: var(--l); font-variant-numeric: tabular-nums; }
.box  { border: var(--b) solid var(--fg); }
.over { background: var(--fg); color: var(--bg); }
```

**Forbidden:** `border-radius`, `box-shadow`, gradients, `transition`/`animation`, opacity, any third font size, any color other than `--fg`/`--bg`, any framework or CSS reset beyond `box-sizing`. Boxes share edges (no gaps); labels are uppercase in the small size; numbers use the large size with tabular figures so they do not jitter.

**Layout, one column, max 640 px wide, full width on phones**

1. Header strip: `CARDIACBEATS` (large) left; active flags and short commit hash (small) right; two boxed buttons `START` and `SELFTEST`. `START` is the user gesture that opens the camera and calls `Tone.start()`.
2. Video: the `<video playsinline muted>` element at 4:3, overlay canvas on top drawing the face box, the ROI box, and a 12 px square in a corner that inverts for 100 ms on every `beat`.
3. Big numbers, four boxes (2x2 on phones): spectral BPM, IBI BPM, SNR dB, beat latency ms; each with its small label above and its small budget or state below (`UNRELIABLE` when SNR is under 3 dB, `NO FACE` when `face_age_ms` is over budget).
4. Metrics table, small size, one row per metric in the Latency and metrics table, grouped capture / detect / dsp / output / memory / startup: label, p50, p95, max, budget, and a bar `<div>` whose width is p95 over budget capped at 100 %, class `over` when past it. On phones the p50 and max columns hide.
5. Waveform canvas: the last 6 s of the filtered pulse wave as a 1 px line, right edge is now, a 1 px vertical tick per detected beat, and a tick per predicted beat drawn below the baseline.
6. Spectrum canvas: magnitude from 42 to 240 BPM, the interpolated peak as a 2 px vertical line, small labels at 60, 120, 180.
7. Latency strip canvas: the last 60 s of `frame_task_ms` p95, `capture_to_bpm_ms` and `beat_latency_ms` as three 1 px lines with a 1 px horizontal rule at each budget and the metric name at the right end. This is the chart the human watches while switching flags.
8. Event log: a `<pre>` with the last 12 lines: face found or lost, flag changed, self-test results, `beat` count per minute.

**Rendering rules.** Text nodes are created once and updated with `textContent` at 4 Hz. Canvases are sized to `devicePixelRatio`, have fixed CSS heights (no layout on redraw), and share one `requestAnimationFrame` loop. The panel is off by default when embedded (`new HeartRateEngine({ panel: false })`) so the Tone.js host pays nothing for it.

Wireframe of the panel; the callouts match the numbered list, grey slots stand for live values, and the shaded table row stands for an over-budget cell, which the real panel inverts.

&#91;embedded content: metrics panel wireframe · 8 zones, one column\]

## Tone.js integration

The engine is a zero-dependency ES module that emits `bpm`, `beat`, `face` and `metrics` events on an `EventTarget`; Tone.js is touched only in a separate `tone-adapter.js`, so the engine stays testable without audio and the adapter stays under 60 lines. Every event carries `performance.now()` timestamps and the engine converts them to `AudioContext` time on request.

```js
import { HeartRateEngine } from './cardiacbeats.js';
import * as Tone from 'tone';

const hr = new HeartRateEngine({ video, detector: 'auto', windowS: 6, method: 'green', panel: true });
await Tone.start();                       // same user gesture as the camera
await hr.start(await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, frameRate: 30 } }));

// Continuous: rate drives the transport (or any Signal / Param).
hr.addEventListener('bpm', ({ detail: d }) => {
  // d = { bpm, bpmIbi, snrDb, reliable, tCapture, tEmit, windowS }
  if (d.reliable) Tone.getTransport().bpm.rampTo(d.bpmIbi ?? d.bpm, 0.5);
});

// Discrete: one event per pulse, plus the prediction for the next one.
hr.addEventListener('beat', ({ detail: d }) => {
  // d = { tPeak, tEmit, ibiMs, bpmInstant, confidence, tNextPredicted }
  kick.triggerAttackRelease('C1', '16n', hr.toAudioTime(d.tNextPredicted)); // lands on the beat
  // or react immediately, accepting beat_latency_ms: kick.triggerAttackRelease('C1', '16n', Tone.now());
});
```

**Clock mapping.** `hr.toAudioTime(t)` samples `Tone.getContext().rawContext.getOutputTimestamp()` once per second and returns `contextTime + (t − performanceTime) / 1000`; where `getOutputTimestamp` is missing it falls back to `currentTime + (t − performance.now()) / 1000`. A scheduled time already in the past is clamped to `Tone.now()` and counted in `beat_late_count`.

**Two mapping styles the adapter ships as examples**

- Rate: `Tone.getTransport().bpm`, an LFO frequency of `bpm / 60` Hz, or a filter cutoff mapped from a 50 to 120 BPM range. Ramp over 0.3 to 0.5 s; use `bpmIbi` for fast response and `bpm` (spectral) for stability.
- Beats: trigger a sample or envelope on `tNextPredicted` (on the beat, needs A12) or on `beat` arrival (200 to 300 ms after the pulse, no prediction). The panel's `beat_pred_err_ms` tells the musician how trustworthy the prediction is right now.

**Audio latency settings.** Create the context with `latencyHint: 'interactive'` and set `Tone.getContext().lookAhead = 0.02` for the interactive mode; the panel shows `audio_out_ms` so the total pulse-to-sound path can be read as `beat_latency_ms + audio_out_ms`.

**Engine contract.** `start(stream)`, `stop()`, `setFlags({ detector, capture, dsp, method })` hot-swaps a stage without dropping the buffer, `metrics()` returns the current snapshot, `selfTest()` runs the fixture suite in-page and resolves with pass/fail per test. Events are dispatched in `tEmit` order, `beat` is never emitted twice within 250 ms, and `bpm` carries `reliable: false` rather than being suppressed so the adapter decides what to hold.

## Regression testing

Three tiers of committed fixtures with known outputs make every optimization additive: signal traces with golden outputs from the unmodified v0.1.0 estimator, synthetic face videos with a known heart rate rendered deterministically in the browser, and a few real recordings with a pulse-oximeter reading. All three run in Chrome and Firefox from one harness, and tiers 1 and 2 also run inside the page so the human can press `SELFTEST` on a phone.

| Tier | Fixture | Ground truth | Assertion |
| --- | --- | --- | --- |
| 1 Signal | `sine_055`, `sine_072`, `sine_100`, `sine_150`: 30 fps RGB means, pulse 0.5 % of DC, noise 0.2 %, 3 % drift, one rescan step at sample 90; seeded PRNG, generator committed | Analytic BPM and beat phase | Reference mode: detrended G within 1e-4 of the v0.1.0 golden, same BPM bin. New mode: BPM error ≤ 1.0; beat timing sd ≤ 50 ms, false or missed ≤ 2 % |
| 1 Signal | `noise_only`, `changing_rate` (72 → 96 BPM over 20 s), `irregular_ibi` (± 10 %) | Analytic | `reliable=false` on ≥ 95 % of noise estimates; tracks within 3 BPM after 2 beats (IBI) and 3 s (spectral) |
| 1 Signal | 5 traces dumped from v0.1.0's buffers on a real face | v0.1.0 golden output | Reference mode bit-for-bit within float32 tolerance |
| 2 Video | Synthetic face: a CC0 portrait at 640x480 whose skin polygon has its green channel multiplied by `1 + 0.01·sin(2πft)` (a `weak` variant at 0.003), slow luminance drift; variants `motion` (± 4 px at 0.2 Hz), `appears_at_5s`, `noface`; frames drawn by index onto a canvas, delivered with `canvas.captureStream(30)`, also exported to `.y4m` | Face rectangle, BPM, beat times from the phase | Face within 1 s and the ROI at least 95 % inside the skin polygon (detector-agnostic); BPM within 2 of truth from window + 1 s onward; beat sd ≤ 50 ms after the third beat; `noface` never emits `reliable=true`; frame drops 0; all budgets in Latency and metrics |
| 3 Real | Three 15 s webm clips, ≤ 2 MB each, recorded by the human: still, talking, low light; sidecar JSON with oximeter BPM and conditions | Oximeter reading | Mean BPM over the last 10 s within 5 of the reading, in every browser |

**Golden outputs are made once.** `test/make-golden.mjs` runs the tag `v0.1.0` `rppg` against a pinned copy of the 3.4 `opencv.js` under Node, writes `expected` into each tier-1 file, and is never re-run without a ledger entry saying why. The v0.1.0 code path stays in the repo as `dsp=opencv` until A10 removes it, and `dsp=js&compat=1` (dense-equivalent detrend, no windowing) must keep matching the goldens forever; only the flagged new mode may differ.

**Determinism rules for the engine.** No `Date.now()`, no `Math.random()`, no dependence on wall-clock cadence: the DSP is a pure function of `(t[], rgb[][])`, so the same fixture yields byte-identical output in every browser. Detector output is not deterministic across engines, so tier-2 asserts where the ROI lands rather than exact boxes.

**Harness.** `profile/profile.mjs` grows into `test/harness.mjs --browser chromium|firefox --fixture <name> --flags detector=blaze,dsp=js --seconds 60 --budgets budgets/desktop.json`. Playwright drives both browsers; fixtures are injected through `hr.start(stream)` with `captureStream`, which works identically everywhere; Chrome additionally runs the `.y4m` through `--use-fake-device-for-media-stream --use-file-for-fake-video-capture` once per run to cover the real `getUserMedia` path (Firefox's fake camera cannot load a file). Chrome sessions also record a CDP CPU profile and heap sizes; Firefox reports the in-page metrics only. The run writes `results/<date>-<browser>-<flags>.json` and exits non-zero on any failed assertion or budget.

**In-page self-test.** `?selftest=1` or the `SELFTEST` button runs all of tier 1 and the `strong` tier-2 fixture for 12 s, prints one `PASS`/`FAIL` line per test to the event log, and offers the metrics JSON for copying into the ledger. This is the mobile test: Android Chrome, Android Firefox and iOS Safari get a manual `SELFTEST` before anything merges to `main`.

**Where budgets are asserted.** Absolute budgets are asserted on the designated dev machine and phone; CI (GitHub Actions, Chrome and Firefox headless on Linux) asserts correctness plus no more than 20 % regression on `frame_task_ms`, `detect_ms` and `dsp_ms` against the committed `results/baseline.json`, since CI runners are slow and noisy.

## Experiment protocol

One branch per approach, one stage in flight at a time, numbers from both browsers and a phone in the ledger before any merge, and `main` always runnable so the human can test at any moment. The ledger below is the single record of what was tried; a discarded approach leaves a row and no code.

1. Baseline: run the harness on `main` in Chrome and Firefox and `SELFTEST` on the phone; commit `results/baseline.json`.
2. Branch `exp/A<n>-<slug>` from `main`. Implement behind the approach's flag, default off.
3. If the approach changes behavior (A2, A7, A8, A11, A12), the fixture and its expected values land in the branch before the code does.
4. Run the harness with the flag off and on in both browsers, run `SELFTEST` on the phone, and paste the numbers into the row.
5. Decide against the keep criterion in the Approach ladder. Kept: flag default on, merge, update `results/baseline.json`. Discarded: record the numbers and the reason, delete the branch and every line it added, including the flag.
6. Human checkpoint after every kept approach: open `main` on desktop Chrome, desktop Firefox and the phone, press `SELFTEST`, watch the latency strip for 60 s, and initial the row.
7. Never run two experiments on the same stage (capture, detect, dsp, render) at once; different stages may run in parallel branches.
8. Stop when every budget passes in both browsers and on the phone. Approaches still pending stay in reserve.

**Discard rules.** Any one of: under 5 % improvement on its target metric in both browsers; a fixture failure not fixed inside the branch; a break in any target browser; more than 500 KB added download without meeting its expected effect; a new runtime dependency without a reason in the row.

**Serving.** `test/serve.mjs` serves the repo with the COOP/COEP headers (needed for microsecond timers and any threaded wasm); a static host without header control, such as GitHub Pages, still runs the demo but with millisecond timer precision, which the panel notes in the header strip.

| # | Approach | Date | Chrome (before → after) | Firefox (before → after) | Phone | Fixtures | Decision | Initials |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | Baseline on `main` |  |  |  |  |  | Pending |  |
| A1 | Fix the Mat leaks |  |  |  |  |  | Pending |  |
| A2 | Frame clock from rVFC |  |  |  |  |  | Pending |  |
| A3 | ROI-only capture |  |  |  |  |  | Pending |  |
| A9 | Render without imshow |  |  |  |  |  | Pending |  |
| A7 | DSP in typed arrays |  |  |  |  |  | Pending |  |
| A4 | Cheaper Haar |  |  |  |  |  | Pending |  |
| A5 | Detector in a worker |  |  |  |  |  | Pending |  |
| A6 | BlazeFace via MediaPipe |  |  |  |  |  | Pending |  |
| A10 | Drop OpenCV.js |  |  |  |  |  | Pending |  |
| A8 | Beat detector |  |  |  |  |  | Pending |  |
| A12 | Predicted next beat |  |  |  |  |  | Pending |  |
| A11 | Chrominance method |  |  |  |  |  | Pending |  |

## Constraints and licensing

The project stays GPL-3.0 because it derives from heartbeat-js, and every dependency below is compatible with being distributed inside a GPL-3.0 project; nothing here is legal advice, and relicensing remains a question for Philipp Rouast or a clean-room rewrite.

| Component | License | Note |
| --- | --- | --- |
| cardiacbeats (heartbeat-js port) | GPL-3.0 | Derivative code stays GPL-3.0; the typed-array DSP rewritten from the papers reduces but does not remove the derivation unless done clean-room |
| MediaPipe Tasks (`@mediapipe/tasks-vision`) and BlazeFace models | Apache-2.0 | Pin the version; self-host the wasm and the `.tflite` |
| OpenCV.js 4.x / 5.0 (if kept for YuNet) | Apache-2.0 | Self-host a pinned build; the 3.4 docs URL is rebuilt over time |
| YuNet model (opencv\_zoo) | MIT |  |
| Haar cascade XML | Intel license in the file header | Already shipped |
| Tone.js | MIT | Adapter only; never imported by the engine |
| Fixtures: CC0 portrait, the human's own recordings | CC0 / owner's consent | Real clips need the recorded person's written OK to be committed |

**Behavioral constraints.** Tag `v0.1.0` is the reference and commit `10e89a7` the unmodified import. Window length, λ, band limits and ROI geometry change only behind a flag with a fixture that shows the effect. The reference path (`dsp=opencv`, then `dsp=js&compat=1`) must reproduce the goldens for as long as the repo exists.

**Runtime constraints.** Camera access needs `localhost` or HTTPS; iOS needs `playsinline` and a user gesture, and the same gesture must call `Tone.start()`. No build step: ES modules loaded directly, dependencies vendored under `vendor/<name>@<version>/` with `integrity` hashes. Threaded wasm, if ever tried, needs the COOP/COEP headers from `test/serve.mjs` and SharedArrayBuffer, which also means the page cannot embed cross-origin iframes without CORP headers.

**Platform constraints.** Firefox for Android has no WebCodecs and WebGPU only behind a flag, so neither may be required; MediaPipe must be verified there first (A6's keep criterion). Chrome and Firefox on iOS are WebKit, so a WebKit failure of a kept approach is reported, not treated as a merge blocker.

## Sources

Baseline numbers and code structure are from the attached `architecture.md` (tag `v0.1.0`). Pages opened for the feasibility section, 2026-09-28:

- [MediaPipe Face Detector: task overview, models and Pixel 6 benchmark](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector)
- [MediaPipe Face Detector: web and JavaScript guide](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector/web_js)
- [OpenCV `js_face_recognition.html` sample using `cv.FaceDetectorYN`](https://github.com/opencv/opencv/blob/master/samples/dnn/js_face_recognition.html)
- [OpenCV 5.0 release post](https://opencv.org/opencv-5/) and [OpenCV change logs](https://github.com/opencv/opencv/wiki/OpenCV-Change-Logs)
- [TechStark/opencv-js releases (pinned 4.13 and 5.0 wasm builds)](https://github.com/TechStark/opencv-js/releases)
- [caniuse: `requestVideoFrameCallback`](https://caniuse.com/mdn-api_htmlvideoelement_requestvideoframecallback) and [Firefox bug 1919367: ship rVFC in 132](https://bugzilla.mozilla.org/show_bug.cgi?id=1919367)
- [caniuse: WebCodecs](https://caniuse.com/webcodecs), [caniuse: `VideoFrame`](https://caniuse.com/mdn-api_videoframe), [web-features: WebCodecs](https://web-platform-dx.github.io/web-features-explorer/features/webcodecs)
- [caniuse: `MediaStreamTrackProcessor`](https://caniuse.com/mdn-api_mediastreamtrackprocessor), [web-features: insertable streams](https://web-platform-dx.github.io/web-features-explorer/features/insertable-streams), [Mozilla WebRTC blog on MSTP and VideoTrackGenerator](https://blog.mozilla.org/webrtc/unbundling-mediastreamtrackprocessor-and-videotrackgenerator/)
- [web.dev: Shape Detection API](https://web.dev/shape-detection)
- [gpuweb: WebGPU implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)
- [Tone.js on npm](https://www.npmjs.com/package/tone)
- Algorithms: Tarvainen et al. 2002, smoothness priors detrending ([doi:10.1109/10.979357](https://doi.org/10.1109/10.979357)); de Haan and Jeanne 2013, CHROM ([doi:10.1109/TBME.2013.2266196](https://doi.org/10.1109/TBME.2013.2266196)); Wang et al. 2017, POS ([doi:10.1109/TBME.2016.2609282](https://doi.org/10.1109/TBME.2016.2609282))
