# heartsling

*Pinch, pull, and let go on your heartbeat.* A rubber band between your
fingers, a spark on its end, five chimes to shoot it through, and your own
pulse, read from your face, to aim by.

## Run

From the repository's root:

```
node test/serve.mjs --port 8104
# http://localhost:8104/heartjuice/heartsling/                            camera, your pulse
# http://localhost:8104/heartjuice/heartsling/?input=pointer              the mouse, a simulated pulse
# http://localhost:8104/heartjuice/heartsling/?input=pointer&heart=camera the mouse, your pulse
# ?heart=66 simulates one at that rate; in the console, __heart({bpm: 90})
```

SynthDefs (only after changing `synth/heartsling.scd`):
`/Applications/SuperCollider.app/Contents/MacOS/sclang heartjuice/heartsling/synth/heartsling.scd`

## Test

```
node --test heartjuice/heartsling/test/*.test.mjs       # heart, hands, flight, mapping, face
node heartjuice/heartsling/test/page.mjs [--part pointer|camera|picker|phone] [--shots <dir>]
node heartjuice/heartsling/test/sound.mjs [--part sounds|joins|heart|play|busy|rest|bed] [--out <dir>]   # needs ffmpeg
node heartjuice/heartsling/test/steady.mjs [--video <y4m> --bpm 82]   # 75 s: does the beat stay with the heart?
node heartjuice/heartsling/test/looks.mjs [--only fast|slow|visit]   # are the hands looked at often enough? Nothing else running
node heartjuice/heartsling/test/hand-video.mjs <in.y4m> <out.y4m> [--place outer|face|edge|visit] [--palm 0.17]   # draws a playing hand into a recording
node heartjuice/heartsling/test/page.mjs --person <y4m>                                  # how the pulse and the hands fare in it
```

`page.mjs --part camera` needs `test/fixtures/video/strong.y4m`
(`node test/make-y4m.mjs`). Run it and `sound.mjs --part joins` with
nothing else going on: they measure frames and milliseconds.

## The heart's job

**Let go on the beat.** While a band is held, each beat thumps, swells
and dips the creak, thickens the band and turns it red, sends a light
along a thread from the heart to the spark, and closes a ring on it.

| Released | Shot |
|---|---|
| within 70 ms of a beat | heartshot: chest-deep snap with a chord in it, red spark 18 % faster that keeps its speed for three bounces, chimes an octave up |
| within 140 ms | near: a fifth over the snap, a pink tail, 6 % faster |
| otherwise | plain |

Heartshots in a row: 2 the chimes' reward starts a step up; 3 a rising
run at the burst, and the chimes glow and hum on every beat; 4 and on the
spark splits in two at its first bounce. A plain shot ends the row.

**Settle.** Rest is the median rate of the first 30 s of beats. Each 3 BPM
the last 15 s lie from it is a level, −2 to 2, reached over eight beats.

| Level | Hall | Chimes | Gravity, launch speed |
|---|---|---|---|
| −2 calm | 5.7 s, darker | a low octave under them | × 0.57, × 0.83 |
| 0 | 3 s | as in twang | × 1 |
| 2 quick | 1.6 s, brighter | as in twang | × 1.74, × 1.21 |

## Gesture → sound

| You | You hear | You see |
|---|---|---|
| pinch | a tick with a rubbery bip | a spark, a pin where you pinched |
| pull (3 palm widths is full; less for a hand so near that it would leave the picture) | a creak rising from E2 to E4 | the band thins; dots show the way |
| let go | crack, falling whip, thump, whoosh | the band whips back, the spark flies |
| let go without a pull | plip | the spark drops |
| hand out of sight for 0.3 s | a sigh | the band sags |
| *a chime, an edge, the end* | it rings; a boing; small bells | as in twang |

## The four states

| | Heart on the chest | Sound |
|---|---|---|
| looking | white outline | – |
| reading | fills, with a ring and the seconds left | a faint breath rising an octave |
| beating | full, kicks; the rate beside it | lub-dub on every beat |
| from memory | hollow, dashed, still kicking; the rate dimmed | softer and rounder |

Before the first good window there are no beats at all. A simulated pulse
is always labelled SIMULATED PULSE.

## How it works

```
camera ─► the root's face-worker ─► the root's model-worker ─► pulse.js (the root's pipeline.js) ─► beats, known ahead
   │                                                                                                    ▼
   └────► hand-worker ─► hands.js (pinch, pull, release) ─► judged by heart.js ─► flight.js ─► mapping.js ─► sound.js
                                                                                      └─► view.js
sounds ─► MIX + SEND;  SEND ─► sl_verb ─► MIX;  sl_snap ─► KEY (ducks sl_verb)
MIX ─► sl_master ─► limiter at −3 dBFS
```

The root's pipeline is guarded in `pulse.js` (`SteadyPipeline`), as windows
that fail its gate still steer its beat filter: failed windows are ignored,
the rate keeps within 4 % of the median of the last five good windows' and
changes more slowly, a first beat less than 200 ms ahead is skipped, and
beats are committed the output's measured latency earlier (Bluetooth: 170
to 300 ms).

Imported from the root unchanged: `face-worker.js`, `model-worker.js`,
`pipeline.js` and what they use, `capture.js`. A gesture's sound is sent at
once; a beat's is stamped with the moment it lands. A stamped message never
names a band: it speaks to the group of bands and to nodes that are always
there, so letting go in between breaks nothing.

Every frame goes to the face and the hands. The hand worker always takes the
newest one as soon as it is free. When the face worker already has two
frames to do, the next is dropped, and the hands give way too, but never
twice running. The models look at a picture of 480 lines.
On-beat light is kept small, since the screen lights the face it reads.

### Timing against the heart

- The release is timed on the camera's clock, where the gap between the
  tips crossed 0.4 palm sizes, between two frames. Beats are on the same
  clock, so the camera's delay cancels in the judgement.
- The thump is stamped to be *heard* on the beat: the output latency the
  browser reports is taken off. A wireless headset that reports none, or
  too little, makes it late by that much.
- The ring is drawn 16 ms ahead, for the frame it takes to show.
- What remains: the snap answers when the hand is *seen* to open, one
  camera delay and one look of the hand model later (a look takes 40 to
  45 ms with a hand in view; a real camera adds its own). So the snap of a perfect shot
  comes a little after the thump. The verdict does not suffer from it.
- The beat is the peak of ME-rPPG's wave, which is blood reaching the face,
  not the heart's own contraction.

## Measured

Headless Chrome on an M1 Max, 25 December 2026, with other work running
on it (load 20 to 80).

| | |
|---|---|
| thump: onset against its stamped time | −2.6 to −1.0 ms, at 60 and at 90 |
| from 60 to 90 a minute | followed from one interval to the next (1000, 667 ms) |
| the ring's breath | at its top 10 ms before the beat, −29 dBFS there |
| ring on `strong.y4m` (72 a minute) | 71.0 a minute; beats sent 385 ms ahead or more, none late |
| release scripted on a predicted beat | heartshot, 0 ms off |
| hand message to sound sent | 0.07 to 0.12 ms on average, 2.9 ms at most, once, under load |
| snap: send to onset | 0 to 4.5 ms; band silent within 22 ms; longest gap 0.4 ms |
| 20 s of playing at 72 | −14.3 LUFS, true peak −1.9 dBFS |
| two hands without a pause | −11.1 LUFS, true peak −2.1 dBFS, highest sample −3.0 |
| the heart alone, no hand up | −32.7 LUFS; without a pulse, silence |
| the screen's light over a beat | changes by 0.8 % of white |

### Are the hands seen?

Hands drawn into face 10, load 4 to 10. "Before" is what the owner played
and found unreliable: a frame went to the hands only if the face worker was
idle just then. "Slow face" holds that worker's answers back to 36 ms a
frame, as on a slower machine; without it a frame takes 16 ms here.

| | Looks a second, before | after | Shots flown, before | after |
|---|---|---|---|---|
| hand in the outer third | 15 | 24 | 10 of 10 | 10 of 10 |
| the same, slow face | **1.7** | 23 | **0 of 6** | 6 of 6 |
| hand near the camera (palm 0.17) | 15 | 23 | 10 of 10 | 10 of 10 |
| hand drifting half out of the picture | 16 | 26 | 5 of 10 | 6 of 10 |
| no hand in sight | 16 | 30 | – | – |

- In an earlier slow-face run the old code did not look once in 40 s.
- A hand is found in every look while it is whole in the picture, and in
  63 % of looks when it drifts half out: that is still a weak spot, and the
  page then says so.
- The face loses 0 of 432 frames; with the slow face 7 to 9 % (it cannot
  keep up with 30 a second itself), and at 45 ms a frame 26 %.
- No hand is found, and nothing caught, in 20 s of either face alone.
- With a hand in view a look takes 39 ms, so some 25 a second is the most.

### How the pulse reading holds while playing

Two recorded faces (PURE 09-01 and 10-01), and a drawn hand, which the
real hand model follows, making a shot every 2.4 s in the outer third:

| | Good windows | Rate read | Median SNR | Beating after the first beat | Face frames lost |
|---|---|---|---|---|---|
| face 10 alone | 21 of 21 | 82–89 | 7.8 dB | 100 % | 1 of 916 |
| face 10, hand beside it | 15 of 15 | 82–89 | 7.6 dB | 100 % | 1 of 757 |
| face 10, hand across it every 6 s | 16 of 16 | 82–89 | 6.1 dB | 100 % | 1 of 761 |
| face 09 alone | 33 of 33 | 44–47 | 6.6 dB | 100 % | 392 of 1267, before the fix below |
| face 09, hand beside it | 16 of 16 | 45–47 | 6.6 dB | 100 % | 1 of 760 |
| the same at 1280×720, load 30 | 21 of 21 | 44–47 | 7.6 dB | 100 % | 29 of 932 |

A hand beside the face costs the reading nothing here. What did cost it was
the hand *model*: before the face was given precedence, on an overloaded
machine, up to 30 % of its frames were lost, and the ten seconds started
over once or twice in 40 s. The rate shown wavers by several beats in the
first ten seconds after the first beat. Both faces are still ones; face 09
is below the 55–90 a minute the root has validated.

The table was measured before the guards below and before the hands got
every frame. Both faces with a hand beside them were run again after both
changes: 18 of 18 windows good, 82–89 and 44–47, SNR 7.6 and 6.2 dB, 1 and 0
of 848 frames lost, 12 catches and 12 launches each.

### Does the beat stay with the heart?

`strong.y4m`, a drawn face at 72 a minute, 75 s live; 14 to 20 of its 63
windows fail the gate:

| | Beat rate | Outside 72 ± 5 | From beat to beat | First beat known |
|---|---|---|---|---|
| root's pipeline as it is | 67–107 | 58 of 92 | 59–120 | 385 ms ahead |
| with the guards | 69–76 | 0 of 81 | 63–87 (20 of 80 outside) | 569 ms ahead, at 169 ms of latency |

The rate is steady; single beats are less so, as each is moved toward the
pulse. **How near the beats are to the pulse** limits the game more than the
player's timing: replayed on 80 s of ME-rPPG's output, 64 % of beats lay
within 70 ms of where the pulse was read some seconds later on face 10
(60 % without the guards), 41 % on face 09 (43 %), and 25 % within 70 ms of
the drawn face's true beat (20 %). A heartshot means letting go on the beat
you hear and see, which is the predicted one; it is often, not always, the
heart's own.

## Not tested

- No real person has played it: whether one can feel or hear their beat
  well enough to hit 70 ms, and whether the climb is within reach.
- A real hand moves its owner: shoulders and head sway with it, and its
  shadow falls on the face. The drawn hand does neither.
- Going from memory and back with a real camera: only on a made-up signal.
- Standing up to quicken the heart: only simulated rates.
- Whether a real pinch reads under the 0.25 palm sizes that catch, at an angle,
  in poor light or blurred by movement. The threshold is twang's, which
  its owner played with success. The drawn hand is made to read 0.15 to 0.2;
  an earlier drawing read 0.2 to 0.65, so launches counted on it meant little.
- Hands on the owner's machine: its face worker's time per frame is not known.
  The panel behind the question mark shows it, and the looks for hands.
- Real cameras: exposure lock, two real devices, unplugging one.
- The sound by ear: it was tuned by measurement only.

## Deviations and choices

- A full pull is shortened, down to 1.2 palm widths, so that the whole hand is
  still in the picture at its end; the mouse keeps its own.
- A band is held for 0.3 s while its hand is unseen, or its tips are outside
  the picture; back open after more than 0.15 s, it slackens and nothing flies.
- Hands are detected from a confidence of 0.4 (twang: 0.5).
- A near shot neither climbs nor ends a row of heartshots; a drop does nothing.
- No `sl_ring` or `sl_hum` per band: one of each is always there, silent.
- `sl_ring` is one tone for all bands, panned to the last one caught.
- Added: `sl_first` (the first beat), `sl_listen` (the breath while reading).
- The rate shown is the mean of the last six beats, as single ones waver.
- Settling learns only from beats read just now, never from those from
  memory; a level holds until the rate is 0.6 of a step from it.
- Strain begins at 2.4 palm widths (twang's 3.2 of 4, on the shorter pull).
- The face's outline is an ellipse from the few points the root's worker
  sends, so that worker could be used unchanged.
- Without a camera a simulated pulse of 72 begins after 6 s, labelled.
- As the root, beats once found go on from memory even if the face is gone
  for good.
