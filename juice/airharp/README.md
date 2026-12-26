# airharp

*Touch a string in the air and it rings.* Eight strings of light hang over
your mirrored picture. Draw a finger through one and it sounds, loud if you
were fast, soft if you were slow; sweep a hand across and you have a
glissando. The brief is in [SPEC.md](SPEC.md) and [../COMMON.md](../COMMON.md).

## Run and test

From the repository's root:

```
node test/serve.mjs --port 8101        # then http://localhost:8101/juice/airharp/
node --test juice/airharp/test/*.test.mjs     # gestures and mapping, 3 s
node juice/airharp/test/sound.mjs             # the engine recorded in Chrome, 2 min [--wavs dir]
node juice/airharp/test/page.mjs              # the page on a fake camera [--gpu] [--still s] [--shots dir] [--video y4m]
/Applications/SuperCollider.app/Contents/MacOS/sclang juice/airharp/synth/airharp.scd   # builds synth/defs/
```

- `?input=pointer`: the pointer is a fingertip, its button a pinch (on a
  touch screen a touch is a fingertip and cannot pinch). Without a camera,
  or without leave to use it, the page goes there by itself.
- Keys 1 to 8 pluck, with any input. `?delegate=cpu` keeps the hand model
  off the graphics card.
- `window.__inject({landmarks, worldLandmarks, t, width, height})` takes
  what the hand worker sends, through the same path. `handAt` and `message`
  in `src/pointer.js` make such hands.

## Gesture → sound

| You | You hear | You see |
|---|---|---|
| Draw a fingertip through a string | `ah_string`: a pluck; faster is louder and brighter | It shakes from where you touched it, a ring; hard ones throw sparks |
| Cross it near an end, or in the middle | Thin and nasal, or full | The shake starts there |
| Come near a string | `ah_hover`: air at its pitch, two octaves up, at −40 dBFS | It brightens and leans to you |
| Sweep over five strings or more in 0.7 s | `ah_bloom`: their notes swell an octave up, five sparks climb the scale. A second sweep within 2 s is a fifth higher, a third an octave | A wave of gold crosses the strings |
| Hold an open palm still for 0.25 s over ringing strings | They stop, with `ah_thud`; if nothing else rings, the room stops too | A blue veil; they fall still |
| Pinch a string, pull, let go | `ah_bow` creaks up a semitone; then the hardest pluck, with a snap | It bends to your fingers, then flies back |

## How it works

```
camera frame ─► hand-worker.js (21 landmarks a hand) ─┐
pointer.js ───────────────────────────────────────────┼─► main.js ─► harp.js ─► mapping.js ─► sound.js
window.__inject ──────────────────────────────────────┘  stage units  events      └─► view.js, vibration.js

ah_string ─► ah_body (soundboard) ─┬─► mix ─► ah_master ─► speakers
ah_hover, ah_bow, ah_thud, ah_bloom┤     ▲
                                   └─► send ─► ah_verb
```

`src/harp.js` holds every rule. The ones that matter:

- **All lengths are in palm widths**, on the picture as shown.
- **A pluck is found in the frame of the crossing**, on raw positions, by
  the segment from the last frame to this one. A tip must have been 0.15
  palm widths from the string, and after a crossing must be again.
- **Trembling is not playing.** The crossing must stand out from how the
  tip trembled just before (a jump of 8 standard deviations, at least 0.1
  palm widths), or be a drift steadier than chance; or go from 0.17 on one
  side to 0.17 on the other within 0.17 s, which may tell a frame later.
- **Only fingers that are out play.** The dots of folded ones are faint.
- A hand unseen for up to 80 ms is the same hand; after that it is lost,
  what it held is let go in silence, and it comes back as a new one.

The hand model must keep up with the camera. The worker tries the graphics
card and keeps it if it is quick; on the processor a one-hand model follows
a lone hand, and the two-hand model looks for a second every 0.7 s.

## Measured

On an M1 Max, headless Chrome, other work running beside it.

| | |
|---|---|
| Worker's message to sound command | 0.15 to 0.22 ms on average, worst 0.7 (one run 3.0) |
| Sound command to sound leaving the engine | 6 to 10 ms, 3 of them the limiter's look-ahead |
| Hand model, one hand in sight | 16 ms a frame on the GPU, 18 to 20 on the CPU (39 before the one-hand model); two hands on the CPU 35, so some frames are skipped |
| Camera's frame to the page (no hand in sight) | 17 to 25 ms GPU, 31 to 37 ms CPU |
| Drawing | 0.5 ms a frame |
| Soft (velocity 0.15) and hard (0.95) pluck of A3 | 18 dB apart; centroid 303 and 697 Hz, 1.2 octaves |
| Tuning | all strings within 6 cents |
| Damped string | peak −75 dBFS from 100 ms on, with thud and hall |
| 20 s of playing | −16.1 LUFS, true peak −1.4 dBTP, highest sample −2.0 dBFS, no DC |
| Twenty of the hardest plucks in 0.4 s | peak −2.0 dBFS, level within 4 dB |
| Nobody playing | digital silence |

False triggers:

- Simulated still hands (pointing, open, pinching), 180 minutes at each
  level of trembling: none at 0.01, 0.02 and 0.03 palm widths (standard
  deviation, independent in every frame), 0.07 plucks a minute at 0.05.
- The real model read a still drawn hand to 0.001 to 0.002 palm widths.
- Two videos of a real person sitting still, no hands up, 60 s each: none.

Found, of simulated plucks at 0.5 to 8 palm widths a second: 99 % or more
with trembling of 0.01; with 0.02, 88 % or more from 0.8 up, 62 % at 0.5.
Back and forth on one string at 1 to 5 Hz: 94 % or more.

## Not tested on a real person

No real hand has played this. The model was tried on drawn hands (emoji):
it found open, pointing and nearly pinching ones, and sweeps, damping and
which fingers are out came out right. So these want a real try first:

- the pinch levels (`PINCH_ON`, `PINCH_OFF`): the "?" panel shows the gap;
- fast sweeps, where a camera's blur may lose the hand for a few frames;
- the velocity curve (`FULL_SPEED`), and how it sounds: the sound was
  measured, not heard;
- the delay of real speakers and cameras; Firefox, Safari and phones.

## Deviations

- **A folded finger does not play.** The spec has all five tips play; with
  a pointing hand the curled ones would pluck strings nobody aimed at.
- **The fingers of a hand passing over a string make one strum**: a tip that
  follows another within 190 ms, carried by the hand, does not pluck again.
  Otherwise an open hand's sweep is up to five interleaved glissandi.
  Fingers that move on their own, or a slow hand's, each pluck.
- **A tip after a crossing must get 0.15 palm widths away** before it can
  pluck that string again, beside the spec's 70 ms.
- **A palm over strings that do not ring is silent**: no thud for nothing.
- **Damping the last ringing string also empties the hall**, or its tail
  would keep the string from being under −60 dBFS within 100 ms.
- **The position notch is a comb on the string's output**, not on its
  excitation. The string is linear, so the partials are the same.
- **`ah_bloom` begins with a quiet breath**, so that it is heard at once.
- **Strings crossed in one frame sound together**, since nothing may be
  scheduled ahead: a very fast sweep is a few small chords.
- **A second sweep a fifth up brings in C♯**: D major, not its pentatonic.
