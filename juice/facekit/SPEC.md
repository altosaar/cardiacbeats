# facekit

*Your face is a drum kit.*

Read `../COMMON.md` first. Slug: `facekit`. Face only. Discrete, rhythmic.

## What the person meets

Their mirrored face, with five soft pads drawn on it: one on the mouth,
one over the brows, one at each eye, one at the cheeks. They open their
mouth and a kick drum lands, hard, as the mouth pad flashes and the
picture bumps. They raise their eyebrows: a snare. They blink: a hi-hat.
Within ten seconds they are beatboxing without making a sound of their
own.

## Gestures

Each drum is the face movement that looks like its sound.

| Gesture | Recognised as (blendshape scores, 0–1) | Drum |
|---|---|---|
| Pop the mouth open | `jawOpen` rises through 0.30 at 1.5/s or faster; re-arms under 0.15 | Kick ("boh") |
| Raise the eyebrows | `browInnerUp` or the outer pair rises through 0.45; re-arms under 0.25 | Snare (surprise) |
| Blink | Both `eyeBlink` scores over 0.55 within 60 ms of each other; re-arms under 0.3 | Closed hi-hat ("ts") |
| Wink | One eye over 0.6 while the other stays under 0.35 for 90 ms | Open hi-hat, on that side; opening the eye chokes it |
| Smile | `mouthSmileLeft` + `Right` mean rises through 0.5; re-arms under 0.3 | Clap |
| Kiss | `mouthPucker` rises through 0.55; re-arms under 0.35 | Rim click, a high woody "tok" |
| Turn the head | Yaw from the transformation matrix, ±25° | The whole kit pans with it, and a filter leans: left is darker, right is brighter |
| Lean in | Face height in the frame | The room gets smaller and drier, the kit closer and punchier |

Thresholds are starting points: tune them, and set each one relative to
that person's resting face (a running baseline over the last seconds of
stillness), since resting brows and mouths differ. Velocity is the rate
of the score's rise over the last two or three frames, mapped to a level
range of 14 dB. A natural blink is a quiet hat, a deliberate one a loud
hat: that is a feature. Refractory time per drum: 90 ms. Movements must
not cross-trigger: a wide-open mouth lifts the brows a little, a smile
narrows the eyes; test for it and suppress the weaker of two events in
the same 50 ms when it is a known companion.

## The groove

Hits always sound the instant they are recognised: nothing is ever
delayed to a grid.

After the first hit, a quiet bed comes in at 96 BPM, so the playing has
something to lock to: a soft shaker on the off-beats and a round bass
note on the bar (A minor pentatonic, changing every two bars: A, C, D, C),
well under the drums and ducked by the kick. It fades out after 8 s
without a hit.

The reward for playing in time: a hit within 45 ms of a sixteenth note of
the bed is "in the pocket". It gets an extra layer (the kick a sub drop
and a longer tail, the snare a bright reverb burst, the hat a shimmer),
its pad throws a ring, and a row of sixteen small lights at the bottom of
the screen (the bar) lights at that step. Four in the pocket in a row
start a streak: the bass moves up an octave and gains a fifth above it,
the lights turn gold, and each pocket hit rises one scale degree in a
small bell that plays with it. A streak ends after a whole bar without a
pocket hit, with no penalty sound. Off-grid hits are never worse than
plain: still full, still answered.

## Sound

SynthDefs, prefix `fk_`. Synthesized drums that hit like a produced kit:

- `fk_kick`: a 2 ms click, a pitch sweep from about 180 Hz to 48 Hz in
  60 ms, a body of 250 ms, saturation for harmonics that a laptop plays.
  Its envelope ducks the bed and the reverb (6 dB).
- `fk_snare`: two detuned drum modes (185 and 330 Hz, 120 ms), band-limited
  noise for the wires (180 ms, brighter with velocity), a 1 ms crack.
- `fk_hat`: six square waves at inharmonic ratios through band- and
  high-pass, 45 ms closed. `fk_openhat`: the same at 600 ms with a `gate`
  that chokes it in 25 ms.
- `fk_clap`: four noise bursts 9 ms apart (randomised by a millisecond or
  two) then a 200 ms tail, band-passed near 1.2 kHz, into the room.
- `fk_rim`: a 1.7 kHz and a 480 Hz resonance struck by a click, 60 ms.
- `fk_pocket`: the reward layers, one def with a `kind` argument, or
  several.
- `fk_bell`: the streak's rising note.
- `fk_shaker`, `fk_bass`: the bed, sequenced from the page with bundles
  stamped ahead of time (this is the one place to schedule ahead).
- `fk_room`: a small bright drum room (0.6 s) whose size and level follow
  the lean; `fk_bus`: drum-bus glue (a compressor at 4:1 with a 10 ms
  attack so the transients pass, and parallel saturation);
  `fk_master`: as in the common brief, with the yaw's tilt filter before
  it.

Round-robin and variation matter most here: no two hits of a drum alike
(pitch within ±1.5 %, noise colour, 1 dB of level, a millisecond of
flam on the clap).

## Looks

Bold and chunky: five translucent pads in five saturated colours pinned
to the face landmarks, each labelled with its drum's icon (drawn, not
emoji). A hit scales its pad up by 30 % and back with an overshoot in
180 ms, flashes it white for one frame, and throws a few chunky particles
outward. The kick bumps the whole picture down 6 px and back (not with
reduced motion). The bar of sixteen lights runs along the bottom once
the bed plays, with a playhead. The streak colours everything gold. The
idle hint: the mouth pad pulses and opens a drawn mouth, then the brows.

## Pointer input

`?input=pointer`: keys F (kick), J (snare), H (hat), G (open hat, held),
K (clap), L (rim), with the hold time before release setting the
velocity for a tap as 0.5 plus a random spread; the mouse's x is the yaw
and the wheel is the lean. A drawn face stands in for the camera so the
pads have somewhere to sit.

## Done when

Beyond the common brief:
- Synthetic blendshape traces of each movement, with 0.03 of noise, give
  one hit each and no companion hits; a talking mouth (jaw moving at
  under 1/s) gives no kicks.
- Hits injected on the bed's grid score as in the pocket; at 70 ms off
  they do not; four in a row start the streak, and a silent bar ends it.
- The kick's recorded onset is within 5 ms of the send, and its spectrum
  has energy within 12 dB of its peak somewhere above 200 Hz.
- Sixteen hits a second across all drums for 5 s stays under the ceiling.
