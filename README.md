# cardiacbeats

Webcam heart rate in the browser from BeatFormer and POS together, with a
kick drum (Tone.js) and a flash on every predicted beat, so you can check
it against your own pulse, a closed hi-hat on every blink and a jump tone
when the mouth opens. Everything
runs on the device; no video or signal leaves it. It implements
`docs/realtime-poc-spec.md` from the BeatFormer repo.

```
node test/serve.mjs            # then http://localhost:8080/
```

Press START (camera and sound in one click). Kicks start after a few beats
and then never stop: without data the beat filter coasts on its last rate
(BEAT FILTER: COASTING) while its uncertainty grows. Desktop Chrome or
Edge. Deployed at <https://cardiacbeats.pages.dev/> (Cloudflare Pages):
`npm run deploy` uploads the committed files of `HEAD` (`git archive`), and
`_headers` sets the cross-origin isolation headers that the local server
also sets (ONNX Runtime needs them for threads). It needs
`npx wrangler login` once.

It started as a copy of [heartbeat-js](https://github.com/prouast/heartbeat-js)
by Philipp Rouast; see [Previous architecture](#previous-architecture) for
the version this replaced and how to restore it.

## The carotid test

Sit still facing the camera in even light, two fingers on your carotid.
Once STATUS reads GOOD, press space (or the TAP button) on every pulse you
feel. The TAPS row shows tap − kick as mean ± sd in ms over the last 30
taps (positive means you felt the pulse after the kick), and the BPM of
your taps as a reference. It only measures; nothing moves the kicks, so a
bias stays visible. Speed your heart up (stand, then sit) and watch the
BEAT FILTER rate and the kicks follow.

The kick marks the peak of BeatFormer's rPPG signal. On PURE that comes
about one frame after the trough of the finger PPG, near the start of the
pulse wave (assuming PURE's PPG rises with blood volume). Your carotid is
closer to the heart than your face, so a small constant offset is
expected; the TAPS row measures it.

Light from the front, even across the face, matters most: a single lamp
above the face leaves POS's SNR below 0 dB, and the page then times beats
from BeatFormer alone.

SAVE SESSION downloads everything the pipeline saw (per-frame means with
their arrival times, taps, kicks; about 4 kB per second, no video).
`node test/replay.mjs session.json` replays it offline through
`src/pipeline.js`, the same code the page runs (kicks within about 15 ms
of the live run: the display loop's frame times are not recorded), prints
a timeline every 5 s and scores the kicks against your taps;
`--filter hrvMs=20,driftMs=4` tries other beat filter settings on the same
session.

## How it works

```
camera frame (capture.js: rVFC, capture time)
  └─ face-worker: MediaPipe face landmarker (IMAGE mode, every frame)
       ├─ eye aspect ratio per eye → blinks.js → hi-hat on each close
       ├─ mouth aspect ratio → a jump tone each time the mouth opens
       └─ 5-frame causal median → crop box ×1.2 → skin mask (face polygons
          minus lips and eyes) → 96×96 → model means (min-max floor, all
          pixels), POS means (skin pixels)
            └─ window.js: exact 30 Hz grid, last 300 samples (restart on a
               0.2 s gap or 0.5 s without a face)
                 ├─ every sample: POS (dsp.js) → beats.js → a POS beat
                 └─ every 1 s: model-worker (BeatFormer ONNX, wasm, 4 threads)
                    and POS over the window → signal.js: detrend,
                    band-pass, chirp-z HR, SNR, peaks
  fusion.js: quality gate, POS offset and per-source sd learned online
  beatfilter.js: Kalman filter over beats → kick clock → audio.js kick + flash
```

| File | Role |
| --- | --- |
| `index.html`, `style.css` | The page: one font size, black and white, dark |
| `src/main.js` | Browser glue: camera, workers, sound, blinks, readout, controls |
| `src/pipeline.js` | The signal path from samples to kicks, recordable and replayable (pure) |
| `src/capture.js` | Frame clock: one callback per camera frame with its capture time |
| `src/face-worker.js` | Landmarks, eye and mouth openness, masked crop and means per frame |
| `src/roi.js` | Crop box, mask polygons, landmark smoothing, frame means (pure) |
| `src/window.js` | Resampling to 30 Hz and the 300-sample window (pure) |
| `src/model-worker.js` | BeatFormer on ONNX Runtime Web |
| `src/dsp.js` | Smoothness-priors detrend and POS, windowed and streaming (pure) |
| `src/beats.js` | Streaming beat detection on POS: band-pass, peaks, cosine-fit timing (pure) |
| `src/signal.js` | HR, SNR and peaks of a window, as BeatFormer's `evaluate.py` (pure) |
| `src/fusion.js` | Gate, and BeatFormer and POS beats into the filter, each with its sd (pure) |
| `src/beatfilter.js` | Kalman filter over beat numbers for late and out-of-order beats, and the kick clock (pure) |
| `src/blinks.js` | Blink and wink detection from each eye's openness (pure) |
| `src/taps.js` | Tap scoring (pure) |
| `src/audio.js`, `src/view.js` | Kick, hi-hat and jump; drawing |
| `models/beatformer_means.onnx` | BeatFormer-SCL, means → rPPG (from BeatFormer's `export/`) |
| `vendor/` | Pinned, self-hosted dependencies, hashed in `vendor/manifest.json` |

### Beat timing

BeatFormer's peaks are the cleanest beat times, but they come 0.5–3 s late:
the model sees a 10 s window once a second, and the last half second of
the window is too close to its edge. POS beats from the streaming detector
come 0.2 s after the pulse but are noisier. `fusion.js` feeds both to
`beatfilter.js`:

- Each good window replaces all of BeatFormer's earlier beat times, so
  every beat is timed by the latest window that saw it. Peaks in the
  window's last 3 s get the edge sd, learned online as the scatter of a
  young peak against the same beat re-timed deep in a later window (4–9 s
  old); deeper peaks get 10 ms.
- POS beats are shifted by their median offset from BeatFormer's interior
  peaks, and their sd is their robust scatter about them (1.4826 × MAD).
  They count only while POS's own window has SNR ≥ 0 dB, and a bad window
  takes back the POS beats it covers: spurious POS peaks are outliers, not
  noise a larger sd absorbs.
- The window's HR is a weak prior on the period (± 2 BPM), and the period
  is kept within ± 30 % of it.
- While the last window failed the quality gate, or before the first one,
  BeatFormer's and POS's sds are 3× larger, so POS alone starts the kicks
  and the next good window pulls them back. Only good windows set the rate
  prior and teach the offset and the sds.

The filter's state is the latest beat's time, the period and the period's
change per beat (decaying 2 % per beat). It runs again over the last 12 s
of beats whenever one arrives, so a late beat counts as if it had come on
time. Measurements of the same beat are merged by inverse variance; each
measurement is matched to the nearest predicted beat, the current one
included, so a spurious peak cannot take a beat's place. Updates are
robust (Huber): beyond 2 sd a measurement's variance grows with its
innovation, so its pull stays bounded; a hard gate made reruns flip
between hypotheses. The starting period comes from the oldest beats'
intervals, not the lagging spectral rate.

The kicks are a clock of their own: each comes one predicted period after
the last, moved 70 % of the way to the filter's nearest beat (at most a
quarter period). A jump in the estimate is followed over a few beats; a
kick is never skipped or doubled, and once there is a rate the kicks never
stop (the filter coasts, its sd growing). Kicks are committed 400 ms
ahead and scheduled through `getOutputTimestamp`, so output latency is
included.

On the simulated heart in `test/sim.js` (65 → 88 BPM, 15 ms beat-to-beat
jitter, POS ± 45 ms, BeatFormer ± 8 ms inside the window and ± 25 ms at its
edge) the kicks are −2 to 14 ± 41–61 ms from the true beats (seeds 1–5),
with 0–2 % of beats left without a kick within 150 ms. With POS at ± 80 ms
it is 0–3 %; with 40 % spurious POS peaks (POS SNR < 0) 0 %, where the
first version of this filter missed 77–92 %, as in a real session with
long gaps in the kicks. With exact beat times the filter reaches ± 17 ms,
the 15 ms jitter, so what remains comes from the timing noise of the
newest beats. The real numbers depend on how noisy real POS and
BeatFormer peaks are, which the carotid test measures.

### Blinks

The face worker computes each eye's aspect ratio (Soukupová & Čech 2016)
from the same landmarks, unsmoothed, every frame. `blinks.js` divides it by
that eye's own open baseline and fires on the first frame an eye loses a
good part of its openness of the last 100 ms: the onset of the blink, about
50 ms after the lid starts to move. Looking down closes the eyes too slowly
to fire. A blink plays a closed hi-hat at once; a wink is pitched by side.

### Mouth

The mouth's aspect ratio is the gap between the inner lips (landmarks 13
and 14) over the mouth's width (corners 61 and 291), from the same
landmarks. The jump (the Jump sound of the Cinevva Tone.js game-audio
tutorial's demo: C4, E4, G4 50 ms apart on a sine synth) plays once when it rises
above 0.3, and can play again only after it falls below 0.15, so one
opening is one tone. The MOUTH row shows the ratio live, for tuning the
thresholds in `src/main.js`.

### Measured for this page (in the BeatFormer repo, on PURE)

- Polarity and lag: on 60 windows (sessions 01–10, `-01`), BeatFormer and
  POS correlate positively in 59 of them, and BeatFormer leads POS by about
  half a frame (17 ms; the subjects-01–08 model led by 2 frames). Both
  anti-correlate with the finger PPG: BeatFormer peaks about 1.5 frames
  after its trough, POS about 2. The page learns the offset online, so a
  retrained model needs no change as long as its sign matches POS's.
- Quality gate (spec §4.8, open item 2): on 745 windows (all 59 sessions,
  10 s every 5 s), SNR ≥ 0 dB plus agreement within 3 BPM passes 81 % of
  windows, and 99.0 % of those are within 3 BPM of the PPG. The model was
  trained on all of them, so this is optimistic.
- Accuracy, 10 s windows within 3 BPM of the PPG: 84.8 % of the 745 (the
  subjects-01–08 model: 85.2 %); on subjects 09–10, 70.8 % (73.4 % for the
  subjects-01–08 model, for which they were held out). The larger training
  set did not improve PURE accuracy, and no PURE session is held out from
  it any more.

### Deviations from the spec

- The mask polygons use the frame's smoothed landmarks mapped into the
  crop, rather than landmarks detected again on the crop (that would double
  the 14–17 ms per frame). The box keeps the size of the first face of the
  window, as the reference does.
- The crop is masked at full resolution, then resized with the canvas's
  bilinear filter, with antialiased polygon edges; cv2 fills without
  antialiasing. Not yet compared with `browser_means()` on a recorded video
  (spec open item 3).
- Exposure and white balance are locked after 1.5 s where the camera allows
  it; most laptop cameras in Chrome on macOS do not, and the readout says so.

## Testing

```
npm install                                   # Playwright, for the browser test only
npm test                                      # Node: golden vectors, ONNX parity, window, filter, fusion, blinks
node test/make-y4m.mjs [--variant blink]      # the synthetic face as a fake-camera video (about 200 MB, not committed)
node test/browser.mjs [--variant blink]       # the page in Chrome on that video
node test/verify-vendor.mjs                   # vendored files against their hashes
```

The Node tests check the pipeline against BeatFormer's
`export/golden_synthetic.json`: detrend and band-pass within 1e-6 of
scipy, HR within 0.1 BPM, and the vendored ONNX Runtime Web within 1.4e-3
relative of the exported model (spec: 5e-3). The beat filter and fusion
run on the simulated heart, including poor POS; the blink detector runs on
seven seeded eye traces (blinks, winks, looking down, glasses, 15 Hz, a
lost face, blendshape scores). `browser.mjs` runs the page on Chrome's
fake camera and checks the HR, the kicks, the model time (about 300 ms per
window on an M1 Max, headless) and, on the blink variant, the blinks and
winks.

## Previous architecture

Commit `ceb6271` (2026-09-29) is the last one with the previous
architecture, v2 of the heartbeat-js port, with its plan in `spec.md` and
the beat clock addendum in `spec-v2.1-beatclock.md`. It had:

- `cardiacbeats.js`, a `HeartRateEngine` emitting `beat`, `bpm`, `tick`,
  `face` and `blink` events: the green channel (or `?method=pos|chrom`) of a
  forehead ROI read per frame with WebCodecs, a spectral estimator in
  `dsp.js` (Hann window, refined spectrum, SNR; `?compat=1` reproduced
  v0.1.0), and `beats.js` on that signal.
- `beatclock.js`, a two-state Kalman beat clock (`?clock=raw|hold|ema|kalman`)
  with a Track Delay (`?trackdelay`, a slider, tap-along to set it), and
  `tickstats.js`.
- Face detection in a worker: BlazeFace (MediaPipe) with a Haar cascade
  fallback on OpenCV.js 3.4.20 (`detectors/`, `detector-worker.js`); the
  face landmarker in a second worker for blinks.
- The metrics panel (`panel.js`, `panel-clock.js`, `metrics.js`,
  `budgets/`), `tone-adapter.js`, the beat clock simulator (`proto/`), and
  the Playwright harness with signal and synthetic-face fixtures
  (`test/harness.mjs`, `test/tier1.mjs`, `results/`). `architecture.md`
  analysed v0.1.0.

It was replaced because BeatFormer's beats come up to 3 s late, which the
beat clock handled badly (on the simulated heart its kicks were 29 ± 51 ms
late from inputs unbiased to 0 ± 24 ms), and because the green-channel
forehead estimator is weaker than BeatFormer and POS on the whole face.
To look at it or run it again:

```
git worktree add ../cardiacbeats-v2 ceb6271   # alongside this one
cd ../cardiacbeats-v2 && node test/serve.mjs
```

or `git checkout ceb6271 -- .` to bring its files back into this tree.
Tag `v0.1.0` is the original heartbeat-js baseline.

## License

GPL-3.0, inherited from heartbeat-js. See [LICENSE](LICENSE).

`models/beatformer_means.onnx` is BeatFormer-SCL (code MIT, Comas et al.,
arXiv 2507.14885) trained label-free on all 59 PURE sessions
(`runs/scl_all/checkpoints/last.pt`, exported by `scripts/export_onnx.py`,
BeatFormer commit 7c56a12). It replaced the model trained on subjects
01–08 (`runs/scl_toolbox`). PURE is licensed for research only; check its
terms before relying on the deployed copy.

Vendored: MediaPipe Tasks Vision 1.0.1 and the face landmarker model
(Apache-2.0), ONNX Runtime Web 1.30.0 (MIT), Tone.js 15.1.22 (MIT).
`test/fixtures/video/portrait.jpg` is CC0.
