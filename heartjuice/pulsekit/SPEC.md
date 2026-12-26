# pulsekit

*Your heart is the drummer's foot. Your face plays the rest.*

Read `../COMMON.md`, then `../../juice/COMMON.md`. Slug: `pulsekit`.
Face only. **The heart is the clock.** Built from `juice/facekit`.

## What the person meets

Their own face with the kit's pads on it, and a heart mark on their
chest. They raise their eyebrows: a snare, at once. They blink: a hat.
For ten seconds the heart mark fills. Then the kick drum comes in, on
their heartbeat, and stays: a bass line and a shaker fall in around it,
at their own tempo. Now the snare they play sits against a kick they are
not playing, and cannot stop. They stand up and sit down, and the whole
band speeds up with them.

## The heart's job

- **The kick is the heartbeat.** One kick on every beat, scheduled ahead
  on the predicted beat, tuned and shaped as a kick but with the
  two-part weight of a heart (a softer second thump about 0.3 of a beat
  later, well under the first, which fades as the rate rises). It is not
  playable by the face: the mouth no longer plays the kick.
- **The tempo is the heart rate.** The bed (bass on the bar, shaker on
  the off-beats, as in facekit) is sequenced on the heart's beats: a bar
  is four heartbeats, and its sixteen steps divide each beat interval in
  four, re-timed on every new prediction so the grid stretches with the
  heart and never jumps. There is no fixed tempo anywhere.
- **In the pocket means in time with your own pulse.** A face hit within
  45 ms of a sixteenth of the heart's grid gets facekit's pocket layer
  and lights its step; streaks work as before. Judge it on the camera's
  clock.
- **Rate is heard as more than speed.** Above the person's own resting
  rate (the median of the first 30 s of beats), the bed tightens: the
  shaker doubles, the bass adds its octave; below it, the bed opens
  into half-time with a longer room. Changes are made at bar lines, with
  a fill.
- Before the first beat: no kick and no bed, only the face's drums, dry.
  The first beat is a downbeat with a crash, and the bed enters on it.
  Coasting: the kick goes soft and round, the bed drops to the bass
  alone.

## Gestures

| Gesture | Recognised as | Answer |
|---|---|---|
| Raise the eyebrows | As facekit | Snare |
| Blink | As facekit (with the thresholds found on recordings) | Closed hi-hat |
| Wink | As facekit | Open hi-hat on that side |
| Smile | As facekit | Clap |
| Kiss | As facekit | Rim click |
| Open the mouth | `jawOpen`, continuous, above its rest | A filter on the bed and the kick's tail opens ("wah"): the mouth shapes the heart's sound, it does not trigger it. A fast pop also plays a tom, pitched by how wide |
| Turn the head a little | Yaw, as facekit, but only ±12° | Pan and tilt filter (large turns spoil the pulse: say so in the README, and show the heart dim when it happens) |

Lean is dropped as a control (it moves the face in the frame).

## Sound

The `fk_` SynthDefs renamed `pk_`, with:

- `pk_heart`: the kick as heartbeat, as above; `conf` makes an unsure
  beat rounder and quieter. No two alike. It ducks the bed and the room.
- `pk_tom`, `pk_crash` (the first beat, and a streak's start).
- The bed driven by beat predictions: every step is sent as a stamped
  bundle no more than one beat ahead, so a changing rate is followed
  within a beat.
- A fill at each change of feel (tight, plain, half-time).

## Looks

As facekit (bold pads on the face), the camera brighter. The heart mark
sits on the chest (below the chin, from the face's box) and beats; a
ring leaves it on every beat and crosses the face, and the bar of
sixteen lights along the bottom is fed by it: each beat, a pulse runs
from the heart down a thread to the bar's next quarter and lights it as
it lands. The rate is a number beside the heart. In the pocket: the
step's light and the pad throw rings in the heart's colour. The three
lights (FACE, PULSE; no HANDS) top left; the camera picker beside them.

## Done when

Beyond both common briefs:
- On a scripted beat stream at 60 BPM then 90 BPM, the kick lands on
  every beat (within 5 ms in the recording), the bed's steps divide each
  interval in four, and the step grid has no jump over 30 ms at the
  change.
- A hit injected on a heart sixteenth is in the pocket; 70 ms off, not.
- Before the first good window: no kick, no bed, face drums work.
- On `strong.y4m` through the fake camera: PULSE goes from filling to
  beating, the measured rate is 72 ± 3, and kicks are scheduled at it.
- A minute at rest on a recording of a real person: the kick and bed
  play, and no face drum but blinks.
