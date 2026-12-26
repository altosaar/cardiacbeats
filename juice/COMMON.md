# Scenarios: the common brief

Four small instruments, each played with the face or the hands in front of
a webcam, each built by its own session from its own `SPEC.md`. This file is
what they share. Where a `SPEC.md` and this file differ, the `SPEC.md` wins.

The aim of every scenario: **a person who has read nothing makes a
satisfying sound within five seconds, understands why it happened, and
wants to do it again.** The gesture is easy, the mapping is one a person
could say in a sentence ("touch a string and it rings"), and the sound
answers at once.

## Where you work

- Your scenario is `juice/<slug>/` and nothing else. Do not create,
  edit or delete any file outside it (not the root `src/`, `test/`,
  `README.md`, `package.json`, `vendor/`, nor another scenario).
- No git writes at all: no add, commit, stash, checkout, push. No deploy.
  Other sessions are working in this repository at the same moment.
- No subagents. No new npm packages, no downloads, no CDN: the page has no
  build step and loads only files in this repository.
- Use only the port given in your task for a dev server
  (`node test/serve.mjs --port <port>`, from the repo root, then
  `http://localhost:<port>/juice/<slug>/`). In tests, use port 0
  (`serve(root)` from `test/serve.mjs` picks a free one).

Layout:

```
juice/<slug>/
  SPEC.md            given; do not rewrite it (add a "Deviations" section at its end if you must depart from it)
  README.md          what it is, how to run and test it, the gesture → sound table, the signal flow, measured numbers
  index.html, style.css
  src/               ES modules; pure logic apart from DOM, worker and engine code
  synth/<slug>.scd   every SynthDef, commented;  synth/defs/*.scsyndef  compiled
  test/              node --test unit tests, plus a browser sound test
```

## What is already here (read it; reuse by copying)

The root app is a working example of everything you need. Read these
before you design, and copy and adapt what helps into your own `src/`
(do not import from the root `src/`, so that your folder stands alone;
import `vendor/` by relative URL, `../../../vendor/...` from your `src/`):

- `src/sound.js`: SuperSonic (SuperCollider's scsynth as WebAssembly in an
  AudioWorklet) set up for the lowest latency: the `AudioContext` made
  inside the click (`latencyHint: 0`, 48 kHz), preloading the engine's
  files, retries, groups in order (voices → fx → reverb → master), and
  OSC bundles stamped with the time they should be heard.
- `synth/cardiacbeats.scd`: SynthDef style, the bus plan, a feedback delay
  network reverb built without `LocalIn`/`LocalOut`, a ducker and a
  mastering chain. Build with
  `/Applications/SuperCollider.app/Contents/MacOS/sclang synth/<slug>.scd`
  (the script must end with `0.exit`).
- `src/hand-worker.js`, `src/pinch.js`: MediaPipe hand landmarker in a
  worker, hands followed between frames, pinches found from 3-D landmarks
  in palm sizes with hysteresis.
- `src/face-worker.js`, `src/blinks.js`, `src/gestures.js`: the face
  landmarker with blendshape scores (ignore the rPPG and pulse-map parts:
  you do not need the heart-rate model).
- `src/capture.js`: camera frames with capture times
  (`requestVideoFrameCallback`), sent to workers as `ImageBitmap`s.
- `src/sprites.js`, `src/view.js`: drawing over the mirrored video.
- `test/serve.mjs` (cross-origin isolation headers; SuperSonic needs them),
  `test/sound.mjs` (the engine's output recorded sample by sample in
  headless Chrome with Playwright, which is in the root `node_modules`),
  `test/browser.mjs` (the page on a fake camera).
- `vendor/`: `tasks-vision@1.0.1`, `face_landmarker@1`,
  `hand_landmarker@1`, `supersonic@0.107.1`. Nothing else is available.

Known limits of SuperSonic: SynthDefs must not use `LocalBuf`, `LocalIn`
or `LocalOut` (feed back through private buses with `InFeedback`); there
is no audio input; buffers and samples are not set up here, so synthesize
everything. If a UGen fails to load in the engine, replace it; confirm
that every SynthDef loads in the browser test.

## The interaction

1. **One page, one START button.** The click makes the `AudioContext` and
   asks for the camera. Under it, one line on what to do, and the note that
   no video leaves the device. The video is mirrored, fills the stage, and
   everything is drawn over it where the gesture happens.
2. **Something sounds within the first five seconds**, and the page shows
   how: a short, looping, wordless hint at the gesture (a ghost hand, an
   arrow, a pulsing target) that appears when the person has done nothing
   for a few seconds and goes away the moment they act. Teach by showing,
   not by text.
3. **Every recognised action is acknowledged, every time, in at least two
   channels at once**: a sound and a picture, at the place of the action.
   Never an action without an answer.
4. **Anticipation, action, follow-through.** Before the action: a quiet
   cue that something is about to be possible (a target brightens as the
   finger nears it). At the action: a sharp transient. After: a tail that
   decays, in sound (reverb, ring) and picture (particles, wobble).
5. **Dynamics follow the body.** A faster or larger gesture is louder and
   brighter; a gentle one is soft. Continuous gestures control continuous
   sound without steps or zipper noise.
6. **Juice the frequent things most.** The moment-to-moment action gets
   the richest feedback; rarer events (a combo, a full sweep, a held note)
   get an escalating reward, and never the other way round. A toy first:
   no score, no failure state, no instructions required.
7. **A "?" panel** lists gesture → sound in plain sentences, and holds a
   debug readout (frames per second, model time per frame, gesture to
   sound-command time in ms, the live gesture values).
8. **Without a camera it still plays**: `?input=pointer` drives the same
   gesture code from the mouse or touch (and keys where the spec says so),
   and `window.__inject(...)` feeds synthetic landmarks through the same
   path as the worker's output. This is how you and the tests play it; a
   person sees the same feedback either way.

## Gestures: recognised well or not at all

- Work in units of the body (palm widths, face heights), never pixels, so
  distance from the camera does not matter. Use 3-D world landmarks or
  blendshape scores where they are steadier than 2-D ones.
- Smooth continuous values with a One Euro filter (low lag when moving,
  steady when still). Discrete events need hysteresis (separate on and off
  levels), a refractory time, and a velocity estimate from the last frames.
- Detect in the frame the evidence arrives; send the sound in the same
  task. Between-frame motion matters at 30 frames a second: test the
  segment between the last and this position, not only the points.
- A lost hand or face ends held sounds gracefully (a release, not a cut)
  and never fires an event on reappearing.
- False triggers cost more than misses. State in the README what a still
  person in frame triggers per minute (the aim: nothing).

## Sound: SuperCollider, engineered

Timing and feel:
- A gesture's sound is sent the moment it is recognised (no scheduling
  ahead, no quantising that delays it). Everything the page adds between
  the worker's message and `sonic.send` stays under 2 ms; measure it and
  show it in the readout.
- Every struck sound begins with a transient in its first milliseconds
  (a click, a noise burst, a pitch sweep), so it reads as "now" even when
  its body swells in later. Attacks of at least 1 ms and releases, so
  nothing clicks; `doneAction: 2` on every one-shot.
- Layer: transient + body + tail, each with its own envelope. Send part
  of it to one shared reverb, with a short predelay so the dry attack
  stays in front.
- Never the same sound twice: vary pitch by a few cents, level by a
  decibel, the transient's colour and the pan from hit to hit, and
  round-robin where it helps. Map velocity to level and to brightness.
- Pan follows the place on the (mirrored) screen, at most about 0.7 wide.
- Everything is in one key and scale per scenario, so nothing a person
  does can sound wrong. Rewards go up in pitch as they escalate.
- Continuous controls reach the synth through `Lag`/`VarLag` (20–60 ms),
  sent on every frame they change.

Mix:
- A bus plan as in the root: sources → mix bus and reverb send → reverb →
  master. Low end kept mono and high-passed at about 30 Hz; sources
  high-passed where they have no business; a compressor that glues, then
  a look-ahead limiter with a ceiling of −1.5 dBFS or lower.
- Laptop speakers play nothing below about 200 Hz: every low sound
  carries harmonics that are audible there.
- Headroom: twenty of the busiest gesture at once must neither clip nor
  pump badly. Cap the number of simultaneous voices (steal the oldest or
  quietest, with a 5 ms fade).
- Loudness: a typical performance at about −18 to −14 LUFS integrated,
  true peak under −1 dBFS, no DC, nothing sounding when nobody acts
  unless the spec asks for a bed (and then quiet, below −30 LUFS).
- The page fades the output when it is hidden and back when it is shown.

## Looks

Each spec names its own look. Shared rules: dark stage, the camera
dimmed enough that the drawing reads, drawing on a canvas over the video
at the display's frame rate (not the camera's), motion eased (fast out,
slow settle), a few strong colours, large shapes that read at arm's
length, `prefers-reduced-motion` respected (no shake, fewer particles).

## Tests and proof

- `node --test juice/<slug>/test/*.test.mjs` passes: gesture logic on
  synthetic landmark sequences (true events found once; jitter on a still
  pose finds none; fast motion between frames is not skipped), and the
  mapping from gesture to sound parameters.
- A browser sound test (`node juice/<slug>/test/sound.mjs`), after
  `test/sound.mjs`: every SynthDef loads; each gesture's sound starts
  within 10 ms of being sent (measured in the recording); a scripted
  performance of 20 s through `__inject` has no sample over the ceiling,
  no DC, no clicks at note ends, and its loudness is in range (ffmpeg's
  `ebur128` if ffmpeg is installed; RMS otherwise).
- A page test on the fake camera or `?input=pointer`: START works, no
  console errors, an injected gesture produces both a sound command and a
  drawing.
- Look at it: take screenshots at the key moments with Playwright and
  read them; fix what looks wrong. Listen by measurement: render each
  sound to a WAV, check its spectrum and envelope against what the spec
  says it should be.
- The README records what you measured (latency, loudness, false
  triggers) and what you could not test without a real person.

## Done

When all of the above passes, send one message to the parent session with
`hc send <parent> "..."` (the address is in your task): what works, the
measured numbers, what is untested on a real face or hand, and any
deviation from the spec. Then stop and stay available.
