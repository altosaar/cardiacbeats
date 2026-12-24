# cardiacbeats

Webcam heart rate in the browser from ME-rPPG alone, with a
kick drum (Tone.js) and a flash on every predicted beat, so you can check
it against your own pulse, a closed hi-hat on every blink and a jump tone
when the mouth opens. Everything
runs on the device; no video or signal leaves it. It implements
`docs/realtime-poc-spec.md` from the BeatFormer repo, with ME-rPPG
(Wang et al. 2025, MIT) in place of BeatFormer since 2026-12-21, and
without POS since 2026-12-22; see [Model](#model).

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

The kick marks the peak of ME-rPPG's (negated) rPPG signal. On PURE that
comes near the trough of the finger PPG, near the start of the pulse wave
(assuming PURE's PPG rises with blood volume). Your carotid is
closer to the heart than your face, so a small constant offset is
expected; the TAPS row measures it.

Light from the front, even across the face, matters most.

SAVE SESSION downloads everything the pipeline saw (per frame ME-rPPG's
output with its arrival time; taps, kicks; about 3 kB per second, no
video).
`node test/replay.mjs session.json` replays it offline through
`src/pipeline.js`, the same code the page runs (kicks within about 15 ms
of the live run: the display loop's frame times are not recorded), prints
a timeline every 5 s and scores the kicks against your taps;
`--filter hrvMs=20,driftMs=4` tries other beat filter settings on the same
session. Sessions saved with POS (version 2) replay on ME-rPPG alone, so
their kicks differ from the live ones.

## How it works

```
camera frame (capture.js: rVFC, capture time)
  └─ face-worker: MediaPipe face landmarker (IMAGE mode, every frame)
       ├─ eye aspect ratio per eye → blinks.js → hi-hat on each close
       ├─ mouth aspect ratio → a jump tone each time the mouth opens
       └─ face mesh bounding box → 36×36 by area (cv2 INTER_AREA) →
            model-worker: one ME-rPPG step per frame (ONNX, wasm, 1 thread,
            recurrent state) → one rPPG sample
              └─ window.js: exact 30 Hz grid, last 300 samples (restart,
                 with ME-rPPG's state, on a 0.2 s gap or 0.5 s without a face)
                 ├─ every sample: beats.js → a stream beat
                 └─ every 1 s: the window → signal.js: detrend, band-pass,
                    chirp-z HR, SNR, peaks
  fusion.js: quality gate, stream offset, match rate and sds learned online
  beatfilter.js: Kalman filter over beats → kick clock → audio.js kick + flash
```

| File | Role |
| --- | --- |
| `index.html`, `style.css` | The page: one font size, black and white, dark |
| `src/main.js` | Browser glue: camera, workers, sound, blinks, readout, controls |
| `src/pipeline.js` | The signal path from samples to kicks, recordable and replayable (pure) |
| `src/capture.js` | Frame clock: one callback per camera frame with its capture time |
| `src/face-worker.js` | Landmarks, eye and mouth openness, ME-rPPG's crop per frame |
| `src/roi.js` | ME-rPPG's face box and area resize (pure) |
| `src/window.js` | Resampling to 30 Hz and the 300-sample window (pure) |
| `src/model-worker.js` | ME-rPPG on ONNX Runtime Web, one step per frame, in order |
| `src/merppg.js` | ME-rPPG's step: crop, frame interval and recurrent state in, one sample out; restarts on a gap (pure) |
| `src/dsp.js` | Smoothness-priors detrend (pure) |
| `src/beats.js` | Streaming beat detection on ME-rPPG's output: band-pass, peaks, cosine-fit timing (pure) |
| `src/signal.js` | HR, SNR and peaks of a window, as BeatFormer's `evaluate.py` (pure) |
| `src/fusion.js` | Gate, and window and stream beats into the filter, each with its sd (pure) |
| `src/beatfilter.js` | Kalman filter over beat numbers for late and out-of-order beats, and the kick clock (pure) |
| `src/blinks.js` | Blink and wink detection from each eye's openness (pure) |
| `src/taps.js` | Tap scoring (pure) |
| `src/audio.js`, `src/view.js` | Kick, hi-hat and jump; drawing |
| `models/merppg/` | ME-rPPG: `model.onnx`, its initial state (`state.bin`, `state-layout.json`) and `LICENSE` |
| `tools/` | `import-merppg.mjs` (models/merppg/ from an ME-rPPG checkout), `golden-merppg.py` (test vectors); not deployed |
| `vendor/` | Pinned, self-hosted dependencies, hashed in `vendor/manifest.json` |

### Beat timing

Both kinds of beat come from ME-rPPG's output. The peaks of its
band-passed 10 s window are the cleanest beat times, but they come 0.5–3 s
late: the window is analysed once a second, and its last half second is
too close to its edge for the zero-phase band-pass. The same output,
streamed through `beats.js` (a causal band-pass, peaks timed by a cosine
fit), gives beats 0.2 s after the pulse, noisier. `fusion.js` feeds both
to `beatfilter.js`:

- Each good window replaces all of its earlier beat times, so every beat
  is timed by the latest window that saw it. Peaks in the window's last
  3 s get the edge sd, learned online as the scatter of a young peak
  against the same beat re-timed deep in a later window (4–9 s old);
  deeper peaks get 10 ms.
- Stream beats are shifted by their median offset from the window's
  interior peaks, and their sd is their robust scatter about them
  (1.4826 × MAD). They count only while the last window passed the gate
  and at least 80 % of the stream's last 30 judged beats were within
  150 ms of a window peak; a window that rules the stream out takes back
  the stream beats it covers: spurious peaks are outliers, not noise a
  larger sd absorbs.
- The window's HR is a weak prior on the period (± 2 BPM), and the period
  is kept within ± 30 % of it.
- While the last window failed the quality gate, or before the first one,
  every sd is 3× larger, so the stream alone starts the kicks and the next
  good window pulls them back. Only good windows set the rate prior and
  teach the offset, the match rate and the sds.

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
jitter, the stream ± 45 ms, the window ± 8 ms inside and ± 25 ms at its
edge) the kicks are 1–11 ± 43–61 ms from the true beats (seeds 1–3), with
0–2 % of beats left without a kick within 150 ms. With the stream at
± 80 ms it is 2 %; with 40 % spurious stream peaks the match rate (57–67 %)
turns the stream off and it is 0 %, where the first version of this
filter missed 77–92 %, as in a real session with long gaps in the kicks.
With exact beat times the filter reaches ± 17 ms, the 15 ms jitter, so
what remains comes from the timing noise of the newest beats.

On real faces, the page's modules run offline on ME-rPPG's output for
PURE's 12 test sessions and MMPD's 660 videos (from the BeatFormer repo's
preprocessing), kicks scored against the PPG's beats after each session's
median offset (from 20 s on; a beat is missed without a kick within
150 ms, which the PPG's own beat-to-beat variation already makes common):

| Beats missed, kick sd (median session) | Window alone | Window + stream |
| --- | --- | --- |
| PURE, 12 sessions | 23.4 %, 75 ms | 21.3 %, 69 ms |
| MMPD, 130 sessions passing the gate ≥ 50 % of the time | 36.3 %, 77 ms | 33.2 %, 74 ms |
| MMPD, all 660 | 46.5 %, 80 ms | 45.7 %, 81 ms |

The stream's beats matched the window's 93–100 % of the time (session
medians), so the match rate seldom turns it off. A POS stream in its place
(roughly the design before; its own gate approximated) missed 56.5 % on
PURE and 38.2 % on the 130 MMPD sessions.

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

### Model

ME-rPPG (Wang et al. 2025, github.com/KegangWangCCNU/ME-rPPG, commit
3241df8, MIT) replaced BeatFormer on 2026-12-21: its license allows deployment, it
streams (one 36×36 crop in, one sample out per frame, about 8 ms in
headless Chrome on an M1 Max instead of BeatFormer's 300 ms per window),
and it was more accurate in the BeatFormer repo's benchmark
(`scripts/compare_streaming.py`, the same detrend + band-pass + chirp-z HR
for every method; ME-rPPG trained on RLAP, BeatFormer on PURE):

| Video-level HR MAE (BPM) | POS | BeatFormer | ME-rPPG | FacePhys |
| --- | --- | --- | --- | --- |
| PURE, subjects 09–10 (12 videos) | 0.33 | 4.50 | 0.52 | 0.58 |
| MMPD, all 660 videos | 13.05 | 10.19 | 6.74 | 7.36 |

FacePhys was about as accurate, but its license does not allow
deployment.

On the page itself, with PURE sessions played through Chrome's fake camera
(local only; PURE is not redistributable), 60 s each, ME-rPPG alone: on
10-01 (78 BPM) ME-rPPG reads 78.5 BPM (BeatFormer 77.7) and the beat filter
tracks at 83 BPM (it follows the latest beats; the window averages 10 s);
on 09-01 (45 BPM) ME-rPPG reads 45.1 BPM at 8.9 dB and the beat filter
tracks at 46.0, where BeatFormer read 90 (an octave error) and failed the
gate.

The synthetic face of the browser test (a still portrait with its green
channel modulated) is a weak input for ME-rPPG: it finds the 72 BPM, but
at about 0 dB SNR (BeatFormer: 12 dB), so many windows fail the gate.

POS was dropped on 2026-12-22: as a second opinion in the gate and as the
source of the freshest beats it added nothing ME-rPPG's own signal does
not give. Measured with ME-rPPG offline (Python, on the BeatFormer repo's
preprocessed PURE and MMPD; 10 s windows every 5 s, correct when within
3 BPM of the PPG):

| Quality gate | PURE test sessions: pass / correct | MMPD: pass / correct |
| --- | --- | --- |
| SNR ≥ 0 dB and within 3 BPM of POS (before) | 95.5 % / 99.3 % | 24.2 % / 96.5 % |
| SNR ≥ 1 dB (now) | 93.5 % / 100 % | 21.6 % / 96.8 % |
| SNR ≥ 0 dB alone | 96.1 % / 98.6 % | 29.3 % / 94.5 % |

On MMPD, walking and skin types 5–6 pass least. Without a gate, 96 % of
PURE's windows and 59 % of MMPD's are correct.

Sign: ME-rPPG's output and POS's are 108–119° apart at the heart rate on
clean windows of PURE and MMPD's stationary videos. `merppg.js` negates
the output, which puts its peaks near the trough of PURE's finger PPG
(the kick's phase above).

### Deviations from the spec

- Exposure and white balance are locked after 1.5 s where the camera allows
  it; most laptop cameras in Chrome on macOS do not, and the readout says so.

## Testing

```
npm install                                   # Playwright, for the browser test only
npm test                                      # Node: golden vectors, ME-rPPG parity, crop, window, filter, fusion, blinks
node test/make-y4m.mjs [--variant blink]      # the synthetic face as a fake-camera video (about 200 MB, not committed)
node test/browser.mjs [--variant blink]       # the page in Chrome on that video
node test/verify-vendor.mjs                   # vendored files against their hashes
```

The Node tests check the signal path against BeatFormer's
`export/golden_synthetic.json` (detrend and band-pass within 1e-6 of
scipy, HR within 0.1 BPM), and ME-rPPG against
`test/fixtures/golden_merppg.json` (`tools/golden-merppg.py`): the 36×36
area resize within 1e-6 of cv2, and 120 steps on the vendored ONNX Runtime
Web within 1e-3 relative of ONNX Runtime in Python, at fixed and at
jittered frame intervals. The beat filter and fusion
run on the simulated heart, including a poor stream; the blink detector runs on
seven seeded eye traces (blinks, winks, looking down, glasses, 15 Hz, a
lost face, blendshape scores). `browser.mjs` runs the page on Chrome's
fake camera and checks the HR, the kicks, the model time (about 8–12 ms
per frame on an M1 Max, headless) and, on the blink variant, the blinks and
winks.

## Previous architecture

Commit `9ce77ee` is the last one with BeatFormer (BeatFormer-SCL trained
on all 59 PURE sessions, per-frame mean colours → rPPG over 10 s windows,
once a second, about 300 ms per window); sessions saved there (version 1)
replay only there. Commit `bcaa5ef` is the last one with POS beside
ME-rPPG (POS's skin means from a 96×96 masked crop, its beats streamed,
and the gate requiring agreement within 3 BPM).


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

`models/merppg/` is ME-rPPG (MIT, "Copyright (c) 2025 汪汪"; see
`models/merppg/LICENSE`), from github.com/KegangWangCCNU/ME-rPPG commit
3241df8, trained by its authors on RLAP; the state is converted from
`state.json` by `tools/import-merppg.mjs`.

Vendored: MediaPipe Tasks Vision 1.0.1 and the face landmarker model
(Apache-2.0), ONNX Runtime Web 1.30.0 (MIT), Tone.js 15.1.22 (MIT).
`test/fixtures/video/portrait.jpg` is CC0.
