# cardiacbeats

Webcam heart rate in the browser from ME-rPPG alone, played as music: a
synthesized kick on every predicted beat, so you can check it
against your own pulse, and a slow harmony around it that your mouth,
eyes, hands and stillness shape (see [Sound](#sound)). Everything
runs on the device; no video or signal leaves it. It implements
`docs/realtime-poc-spec.md` from the BeatFormer repo, with ME-rPPG
(Wang et al. 2025, MIT) in place of BeatFormer since 2026-12-21, and
without POS since 2026-12-22; see [Model](#model).

```
node test/serve.mjs            # then http://localhost:8080/
```

Press START (camera and sound in one click). The pose and hand models load before START is
pressed, behind the face's. The pad comes in as soon as
the sound engine runs; the bells, the mouth and the gestures join as their
models are ready; the kick starts on the first 10 s window that passes the
gate (until then a line in the camera's corner counts down to that window),
and then never stops: without data the beat filter coasts on its last
rate (BEAT FILTER: COASTING) while its uncertainty grows.

It plays on in a background tab: there the camera's frames and the kicks
are clocked by a worker's timer, which browsers do not slow as they do the
page's own (frames are then stamped on arrival, less the camera's delay
last measured in sight). A phone that takes the camera from a hidden page
stops the pulse; the beat filter then coasts.

The page shows two pictures: the camera, and the [pulse map](#pulse-map).
Whatever you do is answered at once, in sound and as pixel art over the
camera, where it happens (`src/sprites.js`, on a 160×120 grid): a tear
falls from an eye that blinks, the mouth's outline lights up as it opens,
chevrons rise from raised brows and sink from a frown, the hands twinkle
(near the head) or send up arrows (raised), angles move out from a hand
whose fingers spread, the
picture's corners close in as you lean in, dust drifts when you move and
motes rise when you are still again, and each pinch pops with its count. The question mark opens everything else over
them: what each movement does to the sound, the buttons, the timeline, the
readout, the log and the link to the source. Desktop Chrome or
Edge. Deployed at <https://cardiacbeats.jaan.io/> (also
<https://cardiacbeats.pages.dev/>; Cloudflare Pages, one deployment behind
both):
`npm run deploy` uploads the committed files of `HEAD` (`git archive`), and
`_headers` sets the cross-origin isolation headers that the local server
also sets (ONNX Runtime needs them for threads). It needs
`npx wrangler login` once. With `git config core.hooksPath .githooks`
(once per clone), every push of `main` runs the Node tests and then deploys
(`.githooks/pre-push`).

Outside this repo: `cardiacbeats.jaan.io` is a custom domain on the
`cardiacbeats` Pages project, added through the Pages API (Wrangler has no
domains command), with a proxied CNAME `cardiacbeats` →
`cardiacbeats.pages.dev` in the `jaan.io` zone.

It started as a copy of [heartbeat-js](https://github.com/prouast/heartbeat-js)
by Philipp Rouast; see [Previous architecture](#previous-architecture) for
the version this replaced and how to restore it.

## The carotid test

Sit still facing the camera in even light, two fingers on your carotid.
Once STATUS reads GOOD (behind the question mark), press space (or the TAP
button) on every pulse you feel. The TAPS row shows tap − kick as mean ± sd in ms over the last 30
taps (positive means you felt the pulse after the kick), and the BPM of
your taps as a reference. Taps only measure; they do not move the kicks, so a
bias stays visible. Speed your heart up (stand, then sit) and watch the
BEAT FILTER rate and the kicks follow.

The kick marks the peak of ME-rPPG's (negated) rPPG signal. On PURE that
comes near the trough of the finger PPG, near the start of the pulse wave
(assuming PURE's PPG rises with blood volume). Your carotid is
closer to the heart than your face, so a small constant offset is
expected; the TAPS row measures it. Without a capture time from the browser
(CAMERA: FRAME TIMES reads RECEIVE or CALLBACK) the camera's delay adds to
it.

### Pinch sync

A pinch takes that offset out, with no keyboard: with two fingers of one
hand on your neck, pinch thumb and index of the other on each pulse you
feel. Each pinch is a tap: it pops on the video with its count, a crash
cymbal rings (slow to die away, on the side the hand is on), and the
camera's corner counts it too (PINCH 3 OF 8). From the 8th
pinch of a run on (pinches under 2 s apart), each sets the kicks' offset
from the beat to the median of the run's last 16, if they agree (robust sd
within 80 ms; the pop is then a larger burst, the corner says the kick is on
your pulse, and three notes climb); scattered pinches change nothing, and
the corner says they are too uneven.
The offset (at most ± 300 ms) is kept in `localStorage`; CLEAR THE PINCH CHANGE
clears it. A pinch is found by the shape of the gap between the two tips
over time, measured in 3-D (the hand model's world landmarks) in palm
sizes: it falls by at least 0.1 within 0.45 s, to under 0.42, and stops
falling; the next pinch needs it to rise by 0.07 first. In simulation every
pinch counts once at 2 to 6 a second, the tips opening to 0.35 or more
(0.3 or less is missed in part; a still hand whose reading jitters by 0.02
at 0.3 gives a false one every few seconds, which the index-finger rule
below is there for). So small pinches
count, however far the hand opens between them, and however it is turned.
The pinch is timed halfway between the last two falling frames (within
17 ms); the crash and the pop do not wait for that, and go as soon as the
gap is under 0.42 after its fall, a frame or more sooner. Only the index
finger counts: the thumb's tip must be nearer the index tip than any other
fingertip by 0.1 palm sizes, which a thumb on the middle finger, a fist and
the hand on the neck are not. Hands are followed from frame to frame by where they are, and
watched on every frame until 0.6 s after one was last seen (while it is, the
face worker misses about 2 % of its frames, which are interpolated). It is on the
camera's clock, as the face is, so the camera's delay cancels. The offset
removes a constant; it does not make noisy beats less noisy (TAPS: ± ms).
The levels are untested on real hands so far: the PINCH SYNC row shows the
gap as it is read (THUMB TO INDEX), to set them by.

Light from the front, even across the face, matters most.

SAVE THE SESSION downloads everything the pipeline saw (per frame ME-rPPG's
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
       ├─ eye aspect ratio per eye → blinks.js → a bell on each close
       ├─ mouth aspect ratio → the pad's filter
       ├─ the face box held steady (One Euro) → its own 36×36 crop →
       │    pulsemap.js: POS per cell → the pulse map
       └─ face mesh bounding box → 36×36 by area (cv2 INTER_AREA) → by a
            port, not through the page →
            model-worker: one ME-rPPG step per frame (ONNX, wasm, 1 thread,
            recurrent state) → one rPPG sample
              └─ window.js: exact 30 Hz grid, last 300 samples (restart,
                 with ME-rPPG's state, on a 0.2 s gap or 0.5 s without a face)
                 ├─ every sample: beats.js → a stream beat
                 └─ every 1 s: the window → signal.js: detrend, band-pass,
                    chirp-z HR, SNR, peaks
  fusion.js: quality gate, stream offset, match rate and sds learned online
  beatfilter.js: Kalman filter over beats → kick clock ─► conductor.js:
       the kick, chords (harmony.js) and arpeggio of each beat ─► sound.js:
       SuperSonic (synth/cardiacbeats.scd)
camera frame, every one (every other where a pose takes over 17 ms)
  └─ pose-worker: MediaPipe pose landmarker (lite), picture motion ─►
       gestures.js ─► conductor.js
camera frame, every one while a hand is in sight (else every other)
  └─ hand-worker: MediaPipe hand landmarker ─► pinch.js ─► a tap, and
       the kicks' offset (taps.js)
```

The video is read once per frame; the pose and hand workers get clones of
that picture (handing a frame to the workers takes 0.6 ms).

| File | Role |
| --- | --- |
| `index.html`, `style.css` | The page: the camera and the pulse map; the rest behind the question mark. Black and white, thin rules, the pulse in red |
| `src/main.js` | Browser glue: camera, workers, sound, blinks, readout, controls |
| `src/pipeline.js` | The signal path from samples to kicks, recordable and replayable (pure) |
| `src/capture.js` | Frame clock: one callback per camera frame with its capture time |
| `src/face-worker.js` | Landmarks, eye and mouth openness, ME-rPPG's crop per frame |
| `src/roi.js` | ME-rPPG's face box and area resize; the steady box for the picture (pure) |
| `src/pulsemap.js` | The pulse map: POS per cell of the crop, and its picture (pure) |
| `src/window.js` | Resampling to 30 Hz and the 300-sample window (pure) |
| `src/model-worker.js` | ME-rPPG on ONNX Runtime Web, one step per frame, in order |
| `src/merppg.js` | ME-rPPG's step: crop, frame interval and recurrent state in, one sample out; restarts on a gap (pure) |
| `src/dsp.js` | Smoothness-priors detrend (pure) |
| `src/beats.js` | Streaming beat detection on ME-rPPG's output: band-pass, peaks, cosine-fit timing (pure) |
| `src/signal.js` | HR, SNR and peaks of a window, as BeatFormer's `evaluate.py` (pure) |
| `src/fusion.js` | Gate, and window and stream beats into the filter, each with its sd (pure) |
| `src/beatfilter.js` | Kalman filter over beat numbers for late and out-of-order beats, and the kick clock (pure) |
| `src/blinks.js` | Blink and wink detection from each eye's openness (pure) |
| `src/taps.js` | Tap scoring, and the kicks' offset from runs of pinches (pure) |
| `src/hand-worker.js` | Hands per frame: their pinches, and how far the fingers are spread |
| `src/pinch.js` | A pinch from the gap between thumb and index tips, timed between frames; fingers apart (pure) |
| `icons.mjs` | The icon and the picture of a shared link (`favicon.svg`, `favicon.png`, `apple-touch-icon.png`, `og.png`): a pixel-art heart, its shadow red, with the sprites' glint. `npm run icons` |
| `src/pose-worker.js` | Shoulders and hands from small frames, and how much of the picture moves |
| `src/gestures.js` | Hands near the head, raised; fingers apart; leaning; motion, as smooth controls, and the moment each begins (pure) |
| `src/harmony.js` | Keys, modes, chords and voice leading (pure) |
| `src/conductor.js` | What the music does on each beat; tension and release (pure) |
| `src/sound.js` | SuperCollider's engine (SuperSonic): events stamped with the time they should be heard |
| `src/view.js` | Drawing |
| `src/sprites.js` | The pixel art over the camera: tears, the mouth, chevrons, sparks, pops with their count |
| `synth/` | `cardiacbeats.scd`, the SynthDefs, and `defs/`, compiled by `npm run synths` (needs SuperCollider 3.14; not needed to run the page) |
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

### Pulse map

The second picture is the face as a 36×36 crop in grey, red where the
skin's colour follows the pulse. It is POS (Wang et al. 2017) on every
cell: each colour over its running mean, the projections G − B and
G + B − 2R band-passed, combined as POS does. A cell's weight is its
regression on the whole face's pulse over the last 3 s (1 on average,
0 where nothing pulses: eyes, hair, background); the tint is the weight
times the pulse's level now, so the skin reddens on each beat. It shows
what an rPPG method works from, not ME-rPPG's own computation, and it takes
no part in the beat timing. Only cells inside the face's outline (the
mesh's face oval) are tinted: a wall's light flickers with the room's and
with the camera's exposure. The signal is mostly in green (blood absorbs
it most); red is only the colour it is drawn in. A moving head changes
every cell far more than the pulse does, so the map means something on a
still face only.

Against flicker, each cell's weight is averaged with its neighbours
(3×3), weights under a quarter of the face's average draw nothing, and the
tint rises in 60 ms and falls in 200 ms, like a peak meter: a beat shows
within two frames and fades over the rest of it.

The crop for the map comes from the face box held steady by a One Euro
filter (0.4 Hz at rest, faster with speed), so the picture does not jump
and each cell stays on the same skin.
ME-rPPG still gets the unsmoothed box, as it was trained.

### Speed

Per frame on an M1 in Firefox: face landmarker 17 ms, ME-rPPG 7.5 ms, in
separate workers. Neither model nor its runtime was changed. The crop goes
from the face worker to the model worker by a port, without waiting for the
page's drawing, and the area resize uses flat typed arrays (1.45 → 0.37 ms
for a 300×380 box in Node, same arithmetic, same output). Kicks are
predicted 400 ms ahead, so none of this moves them: a constant offset is
physiology and the camera's timestamps ([Pinch sync](#pinch-sync)), and
scatter is signal quality.

### Blinks and eyebrows

The face landmarker's blendshape scores (0.5 ms a frame more) give each
eye's openness, unsmoothed, every frame. `blinks.js` measures how much of
its openness of the last 100 ms an eye has lost: the onset of the blink. A
blink is judged on both eyes' mean, and rings at once when the two eyes
fall alike (the lesser fall at least 0.75 of the greater). A wink is one eye
closing while the other keeps still or narrows along with it, as most
people's does: a close whose falls are not alike is held one frame, and is
a blink if the other eye has then fallen 0.65 of the first's, else a wink
(before, an eye that narrowed 0.4 as far made it a blink). Looking down is too slow to
fire. A blink rings a bell at once; a wink rings a lower or higher chord
tone on its own side.

Checked on 24 PURE recordings (10 people, 30 to 40 s each: still, talking,
moving, turning the head) with 188 blinks, against the eye aspect ratio
used before. The blinks are those both signals found, plus ten added by eye
from the frames; unclear cases are left out:

| | Blinks found | False blinks and winks | Blinks taken for winks |
| --- | --- | --- | --- |
| Eye aspect ratio | 184 | 10 | 1 |
| Blendshapes, both eyes together | 185 | 3 | 0 |

Real winks are tested on synthetic traces only: nobody winks in PURE. The
table is from before the held frame for uneven closes, and has not been
run again.

Eyebrows are measured against your own resting face, learned in the first
seconds (the scores rest anywhere from 0 to 0.8, by person). A blink drags
the scores along, so they are held for the first 0.4 s of a closure. Eyes
that stay closed are followed again, less the step the lids put into the
scores, so the eyebrows work with the eyes shut.

### Mouth

The mouth's aspect ratio is the gap between the inner lips (landmarks 13
and 14) over the mouth's width (corners 61 and 291), from the same
landmarks. From 0.03 to 0.6 it opens the pad's filter, every frame.

### Sound

SuperSonic 0.107.1 (SuperCollider's scsynth in an AudioWorklet) plays the
SynthDefs of `synth/cardiacbeats.scd`. The kick is always exactly the beat
filter's, plus the pinch sync's constant offset: nothing quantizes it. All
else hangs from it. Before the first kick the pad holds its opening chord;
three notes climb the chord into the first kick.

| You | The sound |
| --- | --- |
| Heartbeat | The kick, tuned to the chord's root or fifth (49–69 Hz), its knock two and three octaves above, low-passed at 900 Hz; it ducks the pad (10 dB, more below 220 Hz) and the hall. Rounder and quieter while the beat filter is unsure |
| Mouth | A resonant low-pass on the pad and formants from "oo" to "ah"; the resonance rises while it moves (+20 dB above 2 kHz fully open) |
| Blink, wink | A short plucked chime on a chord tone, mostly dry |
| Pinch | A crash cymbal: six square waves at an 808's ratios and noise, a little crunch (a copy held at 9 kHz, soft-clipped), a low-pass closing as it rings for about 5 s |
| Eyebrows raised, frowning | Three quick notes climb the chord as they go up; brighter harmony and pad while raised, darker and warmer in a frown |
| Hands near the head | Brighter modes (towards lydian), faster chords, more arpeggio |
| Hands raised | Higher voices, a longer hall with an octave shimmer |
| Fingers apart | Wider voicings, stereo and arpeggio range (the mean gap between neighbouring fingertips, index to little finger, of the widest hand: from 0.24 palm sizes, side by side, to 0.5; its notes at 0.37, when gaps show) |
| Leaning in | Drier, warmer, closer; quartal chords |
| Moving | Chords every 2 beats instead of 8, a denser arpeggio, more detuning |
| Heart speeding up, slowing | The key moves up or down by fifths; brighter or darker, the hall longer as it slows |
| Stillness after moving | Tension built over about 12 s lets go: the harmony comes home, the hall opens, bells rise |

Each hand answers on its own: a second hand by the head, raised, or with
its fingers going apart gets its own notes and its own sprites while the
first is held, as each hand's pinches do.

Each of these also answers the moment it begins: the gesture's own short
figure from the chord (two bright notes for hands by the head, a run to
the top for hands up, the chord's two ends far left and right for fingers
apart, one low note for leaning in, three quick notes for moving, two
falling dark ones for a frown). The chord itself turns at that moment
too, gliding in 0.35 s, chosen from where the gestures are going, not from
their smoothed values (at most every 0.4 s; sooner than that, on the very
next kick).

How soon: the answer is sent as the worker's result arrives, not on the
next display frame, and its first note is played as soon as the output
allows. From a frame's capture to the face worker's result is the camera's
own delay plus about 15 ms (TIMING: CAPTURE TO FACE), nearly all of it the
landmarker (13.8 of 14.3 ms; a picture half the size is no quicker).
Hands are seen on every frame by the pose model (every other, where a pose
takes over 17 ms) and, once one is in sight, on every frame by the hand
model (every other until then); in 8 runs that cost the face worker no
frames. The sound's buffer is the smallest the browser has (Chrome: 140
frames, not 279; its measured output latency in the sound test fell from
170 to 25 ms, headless; Firefox gives the same either way). The eyebrows' notes go on the frame their
score crosses its level, not when a smoothed value does. The continuous
controls follow in 0.12 to 0.3 s (gestures.js) and the synths' own lags are
0.2 to 0.4 s; the pad's settings are sent 30 times a second.

The landmarkers stay on the CPU: on the GPU the face model took 20 ms a
frame here, not 14 (headless Chromium, M1), and 55 ms where WebGL is
software.

Chords are stacked from the key's mode (maj9, min9, 6/9, 9sus, add9,
quartal). Four voices glide to the next chord by the shortest way, without
minor ninths. At rest the key still wanders, by a random walk.

The master follows petrograph's chain: compressor (−14 dB, 3.5:1, 20 dB
knee, 3.8/180 ms), a small room (17.4 ms predelay, its EQ), tape (head
bump, tanh, top roll-off), then a limiter instead of loudnorm, near −16
LUFS. For phones and laptops it adds harmonics of the lowest band, keeps
the low end in the centre, and the kick has a knock and a click.

Timing: `getOutputTimestamp` maps the beat to audio time, and the limiter's
6 ms of look-ahead is taken off. Recorded from the engine in Chrome
(`test/sound.mjs`), kicks start within 0.4 ms of the time asked for on
average, each within 2 ms of the others. A speaker's own delay beyond what
the browser reports (Bluetooth) is not included; the TAPS row shows it.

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
npm test                                      # Node: golden vectors, ME-rPPG parity, crop, window, filter, fusion, blinks, harmony, gestures, pulse map, pinch, sync
node test/browser.mjs --mbps 30               # the same on a slow line, as a first visit
node test/sound.mjs                           # the sound engine in Chrome, recorded: kick timing, loudness, peaks (needs ffmpeg)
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
eight seeded eye traces (blinks, winks, winks the other eye narrows with, looking down, glasses, 15 Hz, a
lost face, blendshape scores). `browser.mjs` runs the page on Chrome's
fake camera and checks the HR, the kicks, the model time (about 8–12 ms
per frame on an M1 Max, headless), the pulse map, that the hand worker runs and, on the blink variant, the blinks and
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
(Apache-2.0), the pose landmarker lite and hand landmarker models (Apache-2.0), ONNX Runtime
Web 1.30.0 (MIT), SuperSonic 0.107.1 (AGPL-3.0-or-later, Sam Aaron; includes
SuperCollider's scsynth, GPL). With SuperSonic the page as a whole is under
AGPL terms: whoever uses the site must be offered its source.
`test/fixtures/video/portrait.jpg` is CC0.
