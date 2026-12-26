# heartsong

Open your mouth and a voice sings. Your pulse is in it.

A webcam instrument for the face and one hand. The player's own heartbeat,
read from the colour of their face, is inside everything they hear. It is
made from [juice/aah](../../juice/aah/). The brief is in [SPEC.md](SPEC.md),
[../COMMON.md](../COMMON.md) and [../../juice/COMMON.md](../../juice/COMMON.md).

```
node test/serve.mjs --port 8103      # from the repository root
```

- <http://localhost:8103/heartjuice/heartsong/>: with the camera
- `?input=pointer`: with the mouse or a finger, on a drawn face and hand, and a simulated pulse
- `?heart=72`: a simulated pulse with the camera (`0`: none is ever found)

Wherever the pulse is simulated the page says SIMULATED PULSE.

## What the heart does

| It moves | How |
|---|---|
| The drone | +4 dB and an opening filter on each beat, with a "lub-dub" |
| The voice | Louder (3.8 dB before the compressor), brighter, its first formant sharper |
| The vibrato | Four cycles to a beat, starting on it |
| The echo | Comes back exactly one beat later, and again, 6 dB softer each time |
| The hall | 2.5 dB more goes into it on each beat |
| The harmony | Over 6 % faster than at rest for three beats: A and D take the place of the fifth, the voice hardens, the hall shortens. Over 6 % slower: a low C and an E join, the hall lengthens. Each fades in over four beats |

The resting rate is the median of the first 30 s of beats.

| State | Seen | Heard |
|---|---|---|
| Looking | An empty dashed heart; "Show your face" | Nothing of the heart; the ladder still ticks |
| Reading | The heart and a ring fill over 10 s; ghost lips and a ghost hand take turns | A thin tone climbs the scale; the voice sings plainly, without vibrato or echo |
| Beating | A full heart, the rate, the wave across the stage, a light that runs to the lips and lands on the beat | Everything above; the first beat arrives with a chord |
| Coasting | A hollow heart, still beating, "from memory"; what would help | The same, falling over some beats to a third of its depth |

A face away for 15 s ends the beats; whoever comes back is read anew.

## Gesture → sound

| Gesture | Sound |
|---|---|
| Open the mouth | "h", then the voice; its loudness and brightness follow the mouth |
| Round the lips / smile | "oo" / "ee" |
| Raise a hand in the outer third of the picture, either side | The note follows the index fingertip over seven rungs, C4 to D5, with a tick for each step. Without a hand it stays |
| Raise the eyebrows | Two more singers |
| Hold a note for four heartbeats | The bloom, growing for six more beats, with a bell on each |
| Shut the mouth | "m", and the echo goes on |

With the pointer: the button opens the mouth (the wheel says how wide),
height is the fingertip's, left is "oo", right "ee", shift raises the
eyebrows, the up and down arrow keys change the simulated heart by 3 BPM.

`window.__inject(x, t)` takes a pose (`{jaw, smile, pucker, brow, blink}`), the
face worker's own format, or `null`; `x.hand` is a fingertip `{x, y}` in shares
of the stage, or `null`. `window.__heart({bpm, good, face, readS})` puts a
simulated pulse in place of the real one.

## How it works

```
camera ─► face-worker.js ─┬─► gestures.js (Singer) ───────────► mapping.js ─► sound.js ─► scsynth
                          └─► root's model-worker.js ─► heart.js ──┘  (beats stamped,
camera ─► hand-worker.js ───► gestures.js (the ladder)                 up to 400 ms ahead)
                                          view.js draws all of it
```

- **From the root**, imported as it is: `model-worker.js`, `pipeline.js`,
  `roi.js`, `capture.js`, `beats.js` (the gate).
- **`face-worker.js` is our own**, because the root's sends neither the lip
  scores nor the lips' outline. It cuts the same crop with the same code.
- **Every frame goes to both workers.** Each takes the newest one when it is
  free. The hand gives way only when the face has two frames to do already, and
  never twice running, so it gets at least every other frame. An earlier rule
  rested the hand whenever the face worker was busy; on a slow machine that is
  nearly always, and the hand was looked for 2.5 times a second.
- **The HAND light** is dashed and says "looking" until a hand is found; the
  readout under "?" has the looks per second.
- **`so_pulse`** gets each beat as a stamped bundle and writes the pulse wave,
  the running count of beats (the vibrato's phase) and the depth to control
  buses, which the other synths read. A wave that comes early starts from
  where the last one is, so nothing steps.
- **Nothing large gets brighter on a beat**: a flashing screen would light the
  face, and the camera would read it as a pulse.
- **Clocks.** Beats are timed on the camera's frames and mapped to the output
  with `getOutputTimestamp`, so the output's reported latency is taken out.
  Held beats are counted against the predicted times, not the heard ones.

Build the SynthDefs with
`/Applications/SuperCollider.app/Contents/MacOS/sclang heartjuice/heartsong/synth/heartsong.scd`.

## Tests

```
node --test 'heartjuice/heartsong/test/*.test.mjs'   # gestures, heart, mapping
node heartjuice/heartsong/test/sound.mjs             # the sound, recorded in Chrome (needs ffmpeg)
node heartjuice/heartsong/test/page.mjs              # pointer, strong.y4m, two cameras, a recorded person
node heartjuice/heartsong/test/looks.mjs             # how often the hand is looked for (uses heartsling's drawn hand)
node heartjuice/heartsong/test/singing.mjs           # the reading while a mouth opens (needs the PURE recordings)
```

Run them one at a time, with nothing else running: a busy machine changes what
they measure.

## Measured

In headless Chrome on a Mac that other work kept busy, December 2026.

| | |
|---|---|
| A held "ah" swells on each beat, 60 / 90 BPM | 2.7 to 3.6 / 2.9 to 3.3 dB, at its height 50 ms after the beat |
| Vibrato, 60 / 90 BPM | 4.00 / 6.00 Hz, ±30 cents |
| A short note comes back after, 60 / 90 BPM | 0.998 / 0.664 s; 4, 10, 16, 22 dB down |
| No pulse | swell 0.14 dB at most, no echo, drone flat within 0.2 dB, −31.2 LUFS |
| 60 to 90 BPM and back | all of it within three beats, no click; level +0.5 dB on average over the first three beats, single changes up to 1 dB (2.7 dB once, in an earlier run) |
| The heartbeat against its stamp | within 3 ms, 12 beats |
| On `strong.y4m` (72 BPM) | shown 74, thumps at 72.7, heard within 3 ms of the predicted beats |
| Face frames lost, a hand looked for in every frame | 0 of 360 |
| 20 s played, with a pulse | −16.8 LUFS, −4.2 dBTP; above 250 Hz −17.0 |
| Only the heart and its drone | about −28 LUFS |
| Face to sound command / to sound | 0.02 ms (0.5 at most) / 4 to 9 ms, and the output's latency |
| Capture to sound command | about 30 ms |
| A recorded person at rest, 40 s | nothing triggered |
| The stage's brightness, a beat's height against its foot | under 1 % of full brightness |

The swell is the difference between the highest and lowest 20 ms of the
averaged beat. Noise alone makes that larger than zero, so "no pulse" is
measured as the level's movement at the heart's rate, over 38 s.

**Looks for the hand, a second** (`looks.mjs`, load 5 to 7):

| | Before | Now | Face frames lost, now |
|---|---|---|---|
| A drawn hand in sight | 30.0 | 30.0 | 0 of 360 |
| The same, the face worker taking 36 ms a frame | 2.5 | 27.3 | 32 of 360, as before: 36 ms is longer than a frame |
| The same at 1280×720, the face worker taking 25 ms | 30.0 | 30.0 | 0 of 360 |
| The hand gone for 3 s at a time | 12.7 | 29.8 | 0 of 360 |
| A recorded person, no hand | 8.5 | 30.0 | 0 of 360 |
| `strong.y4m`, no hand | 6.6 | 26.1 | 0 of 360 |

The drawn hand is alone on a grey picture, so a real face and a hand have not
been in the same picture; the slowed face worker stands in for the face's work.

**How the reading holds while a mouth opens.** Not known from a real singer.
With the pulse model's input disturbed as an opening mouth might, 2 s of every
3, on two recorded people at rest: beating 100 % of the time, every window
passes the gate, the signal is about 1 dB weaker, and the rate's range moves by
less than 1 BPM. The beats move by 20 ms (median) for one person and by 99 ms
for the other, whose heart beats at 45. So the rate should hold; the moment of
the beat is less sure.

**A weak spot.** `strong.y4m`'s own signal fades for some seconds in each loop,
and then the beats' rate has read up to 80 for a while, though the rate on
screen stays right.

## Bluetooth, and other slow outputs

Beats are predicted, so they can be sent early: 400 ms, and the output's
latency as the browser reports it. With 168 and 300 ms more latency they still
left 385 ms or more ahead and landed within 5 ms of their stamps
(`sound.mjs --only bluetooth`, which moves the browser's report). Much of the
testing ran on an output that reported 170 ms.

- **The heart stays on time**: thump, swell, vibrato and echo.
- **Gestures do not**: the voice, the ticks and the "m" are heard as much later
  as the output is slow. Nothing can be sent before the mouth opens. Use the
  laptop's speakers or a cable to play it well.
- **When the output changes in the middle**, the next beat may come late, once.
  The new latency is known after about half a second.
- **It relies on what the browser reports.** If a headphone reports too little,
  everything is late by the rest. No microphone has checked this.

## Not tested on a real person

- Singing, talking or raising a hand while the pulse is read: no recording of
  that exists here. Neither has a real hand been before the hand model.
- Whether the heart is felt as one's own, and whether standing up and sitting
  down moves the rate enough, and soon enough, to be heard.
- Whether lips reach "oo" and "ee" easily; whether an arm tires at the ladder.
- Dim rooms, dark skin, beards, glasses, other cameras, phones, Safari, Firefox.

## Deviations

- **No composite of a person singing.** The spec asks for one, or a new
  recording. Editing a real person's face to open its mouth would be a
  doctored picture of them, so the recordings are left as they are and only
  the pulse model's 36×36 input is disturbed (`test/singing.mjs`): the face box
  15 % longer, a flat dark patch for the mouth. A real jaw also moves the
  cheeks and the head, which this leaves out.
- **Failed windows do not steer the beats.** In the root their peaks still
  count, a little, and on `strong.y4m` they took a heart of 72 to 105, which
  here would be heard as excitement. The beats coast instead, and stay within
  6 % of the last good window's rate.
- **The rate on screen and the harmony follow the ten-second window**, which
  trails a change by about 5 s. The beats themselves react sooner.
- **The bed is louder than −30 LUFS once there is a heart**, so that the beat
  is always heard. Without one the drone keeps under it.
- **The hall and the echo keep low while the voice sings.** The hall's swaying
  lines gave a held note random swells of ±2 dB, which hid the heart's.
- **"The fifth sharpens"** is G3 giving way to A3 and D4, which stay in the
  scale; a raised fifth would clash with every G and A sung.
- **A hand that drops fast steps on nothing** (over 1.2 stage heights a
  second), so that taking it away leaves the note where it was.
- **No bloom before there is a heart**: it is counted in beats.
- **`so_listen`** (the reading), **`so_arrive`** (the first beat) and
  **`so_probe`** (tests only) are additions.
