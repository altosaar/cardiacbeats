# twang

*Pinch the air, pull back, let go.* A rubber band between your fingers, a
spark on the end of it, and five chimes to shoot it through.

## Run

From the repository's root:

```
node test/serve.mjs --port 8104
# http://localhost:8104/juice/twang/                 the camera
# http://localhost:8104/juice/twang/?input=pointer   the mouse or fingers on the glass
```

SynthDefs (only after changing `synth/twang.scd`):
`/Applications/SuperCollider.app/Contents/MacOS/sclang juice/twang/synth/twang.scd`

## Test

```
node --test juice/twang/test/*.test.mjs        # gestures, flight, mapping
node juice/twang/test/sound.mjs [--out <dir>]  # the engine recorded in Chrome, about 70 s; needs ffmpeg
node juice/twang/test/page.mjs [--shots <dir>] # the page: mouse, injected hands, fake camera, phone
node juice/twang/test/page.mjs --person test/fixtures/video/pure09-01.y4m   # false triggers on a still person
```

`sound.mjs --part sounds|joins|play|busy|rest` runs one part. Run `joins`
with nothing else going on: it measures milliseconds.

## Gesture → sound

| You | You hear | You see |
|---|---|---|
| bring thumb and index near | – | the tips light up and join |
| pinch | a tick (E6) with a rubbery bip | a spark, a ring, a pin where you pinched |
| pull | a creak rising from E2 to E4, louder the faster you pull | the band thins and shivers; from 0.3 palms, dots show the way |
| hold past 3.2 palms | a 14 Hz tremolo | the band turns white, the edges glow |
| hold there 1.5 s | a high ting, then a shimmer on the creak | everything turns gold: overcharged |
| let go | crack, falling whip, thump; then the spark's whoosh | the band whips past the pin, a ring, a trail |
| let go without a pull | plip | the spark drops |
| hand out of sight for 0.3 s | a falling sigh | the band sags |
| *spark meets a chime* | it rings; each further chime of one spark adds a partial | it swings, rings outward, and colours the spark |
| *spark meets an edge* | a boing, one scale step lower each time | a squash and a few particles |
| *spark ends* | 6 to 10 tiny bells; after 3 or more chimes a rising run of as many | a burst, larger the more it did |
| *all five chimes* | a strummed chord into a 7 s hall | every chime blooms in turn |

START is answered by the five chimes, softly. With nothing done for a
moment, a ghost hand shows the gesture.

## How it works

```
camera ─► hand-worker.js ─┐
pointer.js, __inject ─────┴► hands.js (pinch, pull, release) ─► mapping.js ─► sound.js ─► SuperSonic
display frame ─► flight.js (sparks at a fixed 240 Hz) ─────────┴► view.js

sounds ─► MIX + SEND;  SEND ─► tw_verb ─► MIX;  tw_snap ─► KEY (ducks tw_verb 4 dB)
MIX ─► tw_master (30 Hz high-pass, mono lows, compressor, soft clip, limiter at −3 dBFS)
```

`game.js` joins hands and flight. `synthetic.js` makes up a hand's 21
landmarks, so the pointer and the tests take the same path as the camera.
The release sends the band's end, the snap and the whoosh in one bundle.
At most 26 struck sounds ring; a further one fades the oldest in 5 ms.

## Measured

Headless Chrome on an M1 Max, 25 December 2026.

| | |
|---|---|
| hand message to sound sent | 0.06 to 0.14 ms on average, 1.3 ms at most |
| snap: send to onset in the engine's output | 0 to 4 ms over 8 shots (the clock reading is good to about ±2 ms) |
| every other struck sound | within 5 ms (`tw_run` waits 70 ms by design) |
| band silent after the release | within 27 ms; longest silence between creak and snap 1.4 ms |
| 20 s performance, a shot every 2.4 s | −17.7 LUFS (−18.7 above 250 Hz), true peak −2.2 dBFS |
| two hands without a pause, 6 sparks | −11.5 LUFS, true peak −1.9 dBFS, highest sample −3.0 dBFS |
| nobody acting | silence |
| hand model | 22 to 30 ms a frame |
| still person on video, no hand in view | 0 triggers in 40 s |
| made-up open hand with jitter | 0 triggers in 60 s |
| random shots | 19 % ring three or more chimes, 2.5 % all five |

The onsets are those of the engine's output. The browser and the speakers
come after it: headless Chrome reports 168 ms of output latency, which
says nothing about a real sound card; the "?" panel shows yours.

## Not tested

No real hand has played this. The videos here have no hands in them, so
these rest on made-up landmarks and on what the root app found:

- whether real pinches read below 0.25 and real releases above 0.4
- false triggers from a real hand that rests, talks or passes a face
- how a full stretch fits in the picture, close to a laptop
- hands lost through motion blur in a fast pull or flick
- the feel, and the sound as heard: it was tuned by measurement only

## Deviations from the spec

- The gap between the tips is in palm *sizes* (the larger of the palm's
  length and width), as in the root app. In palm widths, touching tips
  read about 0.27 or more, and the 0.25 threshold would miss them. The
  pull is in palm widths, as written.
- A pinch also needs the index tip to be nearer the thumb than the other
  tips by 0.1, so a fist catches nothing.
- A hand unseen for 0.15 to 0.3 s that comes back open slackens the band:
  the release was not seen, so nothing is fired.
- Launch speed is proportional to the pull, but never under 16 % of a full
  one. A pull of 0.3 would otherwise start below the speed at which sparks
  burst.
- A chime already rung by a spark rings again but does not count again.
- The "fifth" added on B4 is a fourth (E): F sharp is not in the scale.
- The rising run is a SynthDef of its own, `tw_run`.
- The limiter's ceiling is −3 dBFS, to hold the true peak under −1.
- Added: the five chimes on START, and a ting when a band is overcharged.
- Without a camera, or if it is refused, the pointer takes over by itself.
