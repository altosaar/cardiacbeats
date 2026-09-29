# cardiacbeats

Video-based pulse rate monitoring (rPPG) in the browser, as timestamped
streams for music: a `beat` event per detected pulse, a continuous `bpm`,
a `tick` stream from a beat clock that keeps going through dropouts, and a
`blink` event per blink or wink, with every stage measured and shown on
screen.

It started as a copy of [heartbeat-js](https://github.com/prouast/heartbeat-js)
by Philipp Rouast (tag `v0.1.0`); `spec.md` is the v2 plan and its ledger,
`spec-v2.1-beatclock.md` the beat clock addendum, `architecture.md` the
analysis of v0.1.0.

## Running locally

```
node test/serve.mjs          # http://localhost:8080/, with COOP/COEP headers
```

Press START (camera and audio in one gesture) or SELFTEST (no camera
needed). Any static server works too, but without the cross-origin
isolation headers `performance.now()` is coarser and the header says so.
`localhost` counts as a secure context, so the camera works over plain HTTP.

Deployed at <https://cardiacbeats.pages.dev/> (Cloudflare Pages).
`npm run deploy` uploads the committed files of `HEAD` (`git archive`,
without `results/`), and `_headers` sets the same isolation headers as the
local server. It needs `npx wrangler login` once.

URL flags, for A/B comparisons while watching the latency strip:

| Flag | Values | Default |
| --- | --- | --- |
| `detector` | `auto` (BlazeFace, else Haar), `blaze`, `haar` | `auto` |
| `worker` | `0` runs the detector on the main thread (Haar only: MediaPipe's loader needs a worker, so `auto` falls back) | `1` |
| `method` | `green`, `pos`, `chrom` (A11, pending real recordings) | `green` |
| `compat` | `1` runs the v0.1.0 estimator (one-bin resolution) | off |
| `selftest` | `1` runs the self-test on load | off |
| `clock` | `raw` (reliable peaks as measured, v2), `hold`, `ema`, `kalman` (v2.1 beat clock) | `kalman` |
| `trackdelay` | Track Delay in ms, −300 to +300, negative is early; else the last value set on this browser | `0` |
| `unreliable` | `0`: the clock ignores unreliable beats (by default it uses them, at 80 ms sd) | on |
| `blink` | `ear` (eye aspect ratio), `shape` (the landmarker's eyeBlink scores), `0` (off): blinks play a closed hi-hat (A16, pending a real face) | `ear` |
| `record` | `1` keeps whole-run percentiles (the harness sets it) | off |

## Using the engine

```js
import {HeartRateEngine} from './cardiacbeats.js';
import {connectTone} from './tone-adapter.js';

const hr = new HeartRateEngine({video, clock: 'kalman'}); // flags as above, trackDelayMs for trackdelay
await Tone.start();                               // same user gesture as the camera
await hr.start(await navigator.mediaDevices.getUserMedia({video: {width: 640, height: 480, frameRate: 30}}));
connectTone(hr, Tone);                            // transport follows the rate, a kick on each tick

hr.addEventListener('bpm', ({detail: d}) => {});  // {bpm, bpmIbi, snrDb, reliable, tCapture, tEmit, windowS, wave, spectrum}
hr.addEventListener('beat', ({detail: d}) => {}); // {tPeak, tEmit, ibiMs, bpmInstant, confidence, tNextPredicted, reliable}
hr.addEventListener('face', ({detail: d}) => {}); // {found, tCapture, box, keypoints, rois}
hr.addEventListener('tick', ({detail: d}) => {}); // {n, tTick, tPlay, bpm, sigmaBpm, sigmaPhaseMs, locked, source}
hr.addEventListener('clock', ({detail: d}) => {});// a measurement the clock accepted, with its belief before and after
hr.setFlags({clock: 'ema', trackDelayMs: -120});  // hot-swap; the clock keeps its phase and rate
hr.toAudioTime(d.tNextPredicted);                 // performance.now() ms to AudioContext seconds
hr.metrics();                                     // the live metrics snapshot
await hr.selfTest();                              // {results, metrics}
```

All times are `performance.now()` milliseconds; samples are stamped with
the camera's `captureTime`. A `tick` arrives at most 350 ms before its
`tTick`, never twice for one index `n` and never within 250 ms of the last;
schedule audio at `tPlay` (`tTick` plus the Track Delay). With `clock:
'raw'` the ticks are the reliable peaks themselves, after the fact, and the
Tone adapter keeps playing v2's `tNextPredicted` instead. The engine has no dependencies and never
imports Tone.js; `tone-adapter.js` is the only module that touches it.

## How it works

Per camera frame (`requestVideoFrameCallback`) the main thread copies the
forehead ROI out of the frame (WebCodecs `VideoFrame.copyTo`, or a small
canvas where WebCodecs is missing), pushes one sample, estimates the rate
and feeds the beat detector: 0.9 ms at p95 in Chrome and 1.1 ms in Firefox
on an M1 Max. Face
detection runs in a module worker at about 6 Hz and answers with geometry
stamped with its frame's capture time. The beat clock (`beatclock.js`)
takes every `beat` and `bpm`, advances once per frame, face or not, and
commits ticks ahead of time: `kalman` is a two-state filter on phase and
rate whose uncertainty grows while it coasts; `hold` and `ema` are the same
loop with fixed gains. For blinks, MediaPipe's face landmarker runs in a
second worker on every frame (15–19 ms per frame, off the main thread),
and `blinks.js` fires on the first frame an eye closes fast, against that
eye's own open baseline: about 50 ms after the lid starts to move.

| File | Role |
| --- | --- |
| `cardiacbeats.js` | `HeartRateEngine`: frame loop, detector client, events, audio clock, self-test |
| `capture.js` | Frame clock (rVFC, rAF fallback) and ROI sampler |
| `detector-worker.js`, `detectors/` | BlazeFace (MediaPipe Tasks, CPU wasm) and the Haar cascade fallback |
| `dsp.js` | Estimator on typed arrays: detrend (banded solve), Hann, spectrum, SNR; POS/CHROM |
| `beats.js` | Band-pass, peak picking, beat timing, next-beat prediction |
| `beatclock.js`, `tickstats.js` | Beat clock (`raw`, `hold`, `ema`, `kalman`) and its metrics |
| `blinks.js`, `detectors/landmarker.js` | Blink and wink detector, and the face landmarker that feeds it each eye's openness |
| `metrics.js`, `budgets/` | Metric rings, rates and budgets |
| `panel.js`, `panel-clock.js`, `panel.css` | The metrics panel; zone 9 is the beat clock (tabs, belief, tracking, phase strip, Track Delay by slider or by tapping along with your pulse) |
| `proto/` | The beat clock on a simulated heart, with clicks to tune the Track Delay by ear (`/proto/`) |
| `tone-adapter.js` | Tone.js mapping (transport rate, instrument on each beat, closed hi-hat on each blink) |
| `vendor/` | Pinned, self-hosted dependencies, hashed in `vendor/manifest.json` |

## Testing

```
npm install                                   # Playwright, for the harness only
node test/tier1.mjs                           # signal fixtures in Node
node test/harness.mjs --browser chrome --fixture strong --seconds 60
node test/harness.mjs --browser firefox --fixture tier1
node test/make-y4m.mjs && node test/harness.mjs --browser chrome --fixture camera
node test/harness.mjs --browser chrome --fixture flicker --flags clock=kalman
node test/harness.mjs --browser chrome --fixture blink --flags blink=ear
node test/beatclock-sim.mjs                   # the four clocks on the simulator (300 s, 60 % reliable, seed 7)
node test/verify-vendor.mjs
```

- Tier 1: `test/fixtures/signal/` traces from a seeded generator, with
  goldens from the unmodified v0.1.0 estimator (`test/make-golden.mjs`,
  run once). The compat mode must keep matching them. The `dropout_*`
  traces switch the pulse off; every clock replays each trace's events
  (`test/clock-checks.js`). Seven seeded eye traces (`test/fixtures/eyes.js`)
  check blinks, winks and looking down (`test/blink-checks.js`).
- Tier 2: a synthetic face video (`test/fixtures/synthetic-face.js`, CC0
  portrait) with a known pulse, in variants `strong`, `weak`, `motion`,
  `appears_at_5s`, `noface`, `flicker` (pulse off for 8 s twice), `blink`
  (lids painted over the eyes every 3 s), plus
  `camera` for Chrome's fake camera.
- Tier 3: real recordings with a pulse-oximeter reading. Not recorded yet.

The harness runs Chrome or Firefox, asserts the fixture's expectations and
the budgets in `budgets/desktop.json`, and writes `results/*.json`. Use
`--ref <commit>` to measure an older commit on today's fixtures. SELFTEST
runs tier 1 and the strong tier-2 fixture inside the page, which is the
test for phones.

## License

GPL-3.0, inherited from heartbeat-js. See [LICENSE](LICENSE).

Vendored: OpenCV.js 3.4.20 and MediaPipe Tasks Vision 1.0.1 with the
BlazeFace short-range model (Apache-2.0), Tone.js 15.1.22 (MIT).
`haarcascade_frontalface_alt.xml` carries its own Intel license in the
file header. `test/fixtures/video/portrait.jpg` is CC0.
