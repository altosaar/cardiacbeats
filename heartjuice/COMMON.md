# heartjuice: the common brief

Four instruments played with the face or the hands, **in which the
player's own heartbeat, read from their face by the camera, does
something they can hear, in real time.** Each gives the heart a different
job: the clock, the trigger, the modulator, the goal.

This is the second round. The first round is `juice/` (deployed, frozen:
do not edit it). `juice/COMMON.md` still holds for everything this file
does not change: read it again. Where they differ, this file wins; where
a `SPEC.md` differs from both, the `SPEC.md` wins.

## What changed, and why

1. **The heart is in every scenario, and it is the point.** The first
   round left out the remote photoplethysmography (rPPG) at the centre of
   the original page. Now the pulse is read exactly as the root page reads
   it, and a person must be able to tell, by ear alone, that their heart
   is doing something: if their heart speeds up, the music changes with
   it, and they can hear which part is theirs.
2. **It must be obvious that the camera sees you.** The first round
   worked, but its owner had the wrong camera selected and could not tell.
   So: a camera picker, a camera picture bright enough to recognise
   yourself in, and a constant, wordless sign for each thing the page is
   reading (face, hands, pulse).
3. **The wait for the pulse is used, not endured.** The first beat comes
   about 10 s after the face is found. Those seconds teach the gesture.

## Where you work

- `heartjuice/<slug>/` and nothing else. Start by copying what is worth
  keeping from your first-round folder in `juice/`; leave `juice/` as it
  is. Same rules as before: no git writes, no deploy, no subagents, no
  packages, your own port for a dev server, port 0 in tests.
- You may now **import the root's heart path directly** rather than copy
  it (`../../../src/...` from your `src/`): `face-worker.js` (it already
  sends ME-rPPG's crop to the model worker through a port, and returns
  the blendshape scores, the mouth and the points), `model-worker.js`,
  `pipeline.js` (`sample()` per model output, `advance(now)` per display
  frame gives the beats to schedule, `filter.state(now)` gives the rate
  and how sure the next beat is), `capture.js`, `hand-worker.js`. Read
  `src/main.js` again for how they are wired: the face worker and the
  model worker joined by a `MessageChannel`, the exposure lock, the
  background-tab ticks, `waiting()` and `status()`. Do not edit anything
  in the root. If you need a blendshape or a landmark that
  `face-worker.js` does not send, write your own worker that still feeds
  the model worker the same crop (`roi.js`), and say so in the README.
- The face landmarker and the hand landmarker both run per frame where a
  scenario uses hands. Keep the face worker's frames first: the pulse
  needs every frame; hands can skip frames (as the root does).

## The heart, in every scenario

**Four states, each of them seen and heard:**

| State | When | What the person gets |
|---|---|---|
| Looking | No face in the picture | The heart mark is an empty outline; one line: "Show your face". The gestures still play |
| Reading | A face, the first 10 s window filling (and after a restart) | The heart mark fills like a ring over the seconds left; a quiet rising tone or texture that says "listening"; and the gesture lesson (below) |
| Beating | A window has passed the gate | Every beat is heard and seen; the heart's job in this scenario is on |
| Coasting | No good data for now (face hidden, too much movement, poor light) | The beats go on at the last rate, as the root does, visibly "from memory": the heart mark hollow but still pulsing, the sound of the beat softer and rounder (`conf`), and one line on how to get it back ("Hold still, face a light") |

- **Never fake a pulse.** Before the first good window there are no
  beats: the heart's part of the music is silent or visibly waiting, and
  everything else plays. In `?input=pointer` and in tests a simulated
  pulse may run (`?heart=72`, `window.__heart({bpm})`), and then the
  screen says SIMULATED PULSE where the rate is shown, always.
- **The beat is always perceivable once it exists**: one sound on every
  beat that is plainly a heartbeat (each spec says which), scheduled
  ahead to land on the predicted beat, as the root's kick is (bundles
  stamped with their time; `src/sound.js`'s `at`). Its level and
  roundness follow how sure the beat filter is.
- **Show the wire.** The person must see their heart reach the thing it
  moves: a heart mark that beats where the chest or the face is, the
  rate as a number beside it, and on every beat something that travels
  from the heart to what it drives (a pulse of light along a thread, a
  ring, a wave), arriving on the beat. Anticipation comes free: the
  next beat is predicted, so the travel starts before it.
- **Let them test it.** In the "?" panel, and worth a hint on screen
  after a minute: "Stand up and sit down, and listen to it speed up."
  The rate's change must be audible within a few beats in the scenario's
  own terms (tempo, pitch, density).
- **Protect the reading.** A moving head and a covered face spoil the
  pulse. Design the gestures so the face stays in sight and fairly
  still: hands play beside the face, not across it; no head tilts or
  nods as controls; mouth, brows and eyes are fine. When a hand covers
  the face, show it (the heart mark dims as the pulse coasts) rather
  than forbid it.
- **Timing against the heart is judged on the camera's clock.** A
  gesture and a beat both come from camera frames with capture times,
  so the camera's delay cancels (see `src/hand-worker.js`). Where a
  person plays against the beat they *hear*, take the output's latency
  into account as `sound.js` does, and say in the README what you
  assumed.

## Being seen

- **A camera picker.** After permission, list the video inputs
  (`enumerateDevices`) in a small control on the stage (not hidden in the
  "?" panel), with the camera in use named; changing it switches at once
  and is remembered (`localStorage`). If only one camera exists, show its
  name without a menu.
- **A picture you recognise yourself in.** The camera at no less than 70 %
  brightness, mirrored. Draw over it; do not black it out.
- **Three lights, always on stage**: FACE, HANDS (where the scenario
  uses them) and PULSE, as small marks that are off, on, or (pulse)
  filling, beating or coasting. Beside them, drawn on the person: the
  face's outline when a face is found, a skeleton or fingertip dots on
  each hand that is found. If a model is still loading, its light says so.
  A person must never wonder whether they are being seen.
- **When something needed is missing for 3 s**, say what to do in one
  short line near the lights ("Raise a hand into the picture", "Show your
  face", "Too dark: face a light").

## The first ten seconds teach

While the heart is being read, the page shows the gesture (the looping
wordless hint of the first round) and answers every try in full. By the
time the first beat lands, the person already knows how to play, and the
first beat is an event: a mark on screen, a fuller sound, the heart's job
switching on in front of them.

## Juice, reread

From the note this project follows (garden.bradwoods.io/notes/design/juice):

- "Maximum output for minimum input": a small movement, a large and
  layered answer.
- Juice the moment-to-moment, not the rare. The heartbeat happens about
  once a second for as long as the page is open: it is the most frequent
  event there is, so it deserves the best-made sound and picture, and
  must never tire (vary it from beat to beat).
- A toy before a game: it must be a pleasure with no goal at all. Where
  a spec has a goal, missing it costs nothing.
- The world acknowledges the player every time they act, and every time
  their heart does.
- Redundant feedback: sound and picture together, at the place it
  happens.
- Teach without interrupting: at moments of waiting, by showing.
- Ask how the person should feel. Here: that the music is alive because
  they are.

## Tests and proof, added to the first round's

- The page on the fake camera with `test/fixtures/video/strong.y4m` (a
  synthetic face at 72 BPM; `node test/make-y4m.mjs` makes it if it is
  missing; `test/browser.mjs` shows how): the lights come on, the heart
  goes from Reading to Beating, the beat sound is scheduled within a few
  ms of the predicted beats, and the heart's job in the scenario happens
  (each spec says what to check).
- Unit tests of the heart's job on a scripted beat stream: at 60 and at
  90 BPM, a rate that changes, beats that stop (coasting) and return.
- The sound test: the beat sound lands within 5 ms of its stamped time;
  twenty seconds of playing with a pulse stay in the loudness range.
- The camera picker: with two fake devices or a stubbed
  `enumerateDevices`, choosing one switches the stream and is remembered.
- Screenshots of each heart state, read by you.
- The README says what was measured, what a real person has not yet
  tried, and how sure the pulse reading is in this scenario's posture
  (hands up, mouth moving), measured on the recordings you have.

## Done

As before: one message to the parent with `hc send`, then stay available.
