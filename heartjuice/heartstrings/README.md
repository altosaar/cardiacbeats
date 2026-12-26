# heartstrings

You choose the notes. Your heart plays them.

Eight strings of light hang beside your face, four on each side. Draw a
finger through one and it rings; a thread then runs from it to the heart on
your chest, and your next heartbeat plucks it again. Choose more, and your
heart takes them in turn, one a beat, at its own speed. The pulse is read
from the colour of your face by the camera (ME-rPPG, the root page's own
path). Nothing leaves the device.

Second round of `juice/airharp`; the brief is `SPEC.md`, with `../COMMON.md`.

## Run and test

```sh
node test/serve.mjs --port 8101                                 # then http://localhost:8101/heartjuice/heartstrings/
node --test heartjuice/heartstrings/test/*.test.mjs             # gestures, sequence, heart: 37 tests
node heartjuice/heartstrings/test/sound.mjs                     # recorded and measured; --only voices,beats,perform
node heartjuice/heartstrings/test/page.mjs                      # Chrome; --only heart,play,cameras,mouse,still,long --shots <dir> --gpu
node heartjuice/heartstrings/test/posture.mjs <face.y4m>        # the pulse reading with a hand in the picture
/Applications/SuperCollider.app/Contents/MacOS/sclang heartjuice/heartstrings/synth/heartstrings.scd   # SynthDefs
```

The browser tests need `test/fixtures/video/strong.y4m`
(`node test/make-y4m.mjs`). Their parts can run side by side, but the ones
with a camera keep several cores busy: on a loaded computer, one at a time.

`?input=pointer` plays with the mouse and a simulated pulse (hold the button
to pinch); `?heart=72` simulates one with the camera; the page then always
says SIMULATED PULSE beside the rate. Keys 1 to 8 pluck. In the console:
`__heart({bpm: 90})`, `__heart({coast: true})`, `__heart(null)`.

## The heart

| State | When | Seen | Heard |
|---|---|---|---|
| Looking | No face, no pulse yet | Dashed, empty heart; "Show your face" | Nothing; the strings play |
| Reading | A face, the first 10 s window filling | The heart fills, a ring closes round it, seconds left; the ghost's lesson | A breath that climbs from D3 to D4 (-34 LUFS) |
| Beating | A window passed the gate | Full heart, leaping; rate; light along the threads | Knock, and the next chosen string |
| Coasting | No good window for 2.6 s, or no face for 0.7 s | Hollow heart, "from memory", one line on what to do | The same, softer and rounder |

No beat is ever made up before the first good window. After 45 s without a
face the heart is forgotten, and whoever comes next is read afresh.

**The beats' clock is this page's own** (`src/heart.js`). The root's windows
and gate are used as they are, but not the beats of its filter: there,
windows that fail the gate still steer it. Here only windows that pass count.
The rate is the median of the last three; the last five pulse peaks of the
newest correct the phase, by 13.5 % of a period a beat at most; while windows
fail, the last rate goes on. Beats are planned 0.4 s before they must leave
for the ear (the output's reported latency is added), and none is planned too
near to be sent.

Half a beat before each beat a light leaves the heart and speeds up into the
string whose turn it is (with nothing chosen, down to the soundboard). Half a
slow beat is longer than the 0.4 s that beats are known ahead, so the light
sets off on a prediction from the last beat, and is put right on the way.
What a beat plucks is settled about 0.15 s before it sounds; a string let go
later than that is still plucked once more. A palm stops even that one.

## Gesture to sound

| Gesture | Answer now | What the heart does |
|---|---|---|
| Fingertip through a string | Pluck, by speed and height, with the finger's scrape (`hs_string`); two rising harmonics (`hs_take`) | Takes the string up, last in the order |
| Through a chosen string | Pluck; two falling harmonics (`hs_release`) | Lets it go. A stroke back within 0.7 s sounds but changes nothing |
| Sweep over three or more on a side | Glissando | Takes all up in the order swept; lets all go if all were chosen |
| Fingertip near | The string leans, whispers (`hs_hover`) | |
| Open palm still for 0.4 s, anywhere | All damped, a thud (`hs_thud`) | Lets everything go; the knock goes on |
| Pinch a chosen string and pull | Creak (`hs_bow`), then a snap | While held, plucks it on the beat and again half a beat later, an octave up |
| Leave four or more chosen | | After two whole rounds a bloom (`hs_bloom`), a level higher every two more, three levels |

Each beat: `hs_knock`, a two-part knock on the harp's body (loud alone, half
as loud under a pluck), and `hs_string` with `who = 1`: no scrape, an octave
rounder, a low push under the attack. Sure beats are firm and played near the
end; unsure ones soft and near the middle. Above the person's resting rate
(median of the first 30 s of beats) the plucks get harder and brighter.

## Signal flow

```
camera ─► face-worker ─► model-worker (ME-rPPG) ─► heart.js ─► beats ─► player.js ─► sound.js, stamped
   └────► hand-worker ─► harp.js ─► events ─► sequence.js ──────┘   └─► view.js
                                      └─► sound.js, at once
hs_string ─► hs_body ─┐
hs_knock, take, release, listen, hover, bow, thud, bloom ─► mix ─► hs_master (compressor, limiter)
                      └─► hs_verb ─┘
```

`src/face-worker.js` is this scenario's own: the root's does not send the
face's outline or the picture's brightness. ME-rPPG gets the same crop by the
same code (`src/roi.js`). `model-worker.js`, `pipeline.js` and `capture.js`
are the root's, imported. Up to three frames may wait for the face model
(late does the pulse no harm, a gap does), and the hands skip frames as soon
as the face falls behind.

**Output latency.** Beats are stamped in `performance.now()` and turned into
the engine's time through `getOutputTimestamp` (median of nine readings),
less the limiter's 3 ms, as the root's kick. This trusts the latency the
browser reports; Bluetooth headphones often report too little, and the light
then arrives before the sound.

## Measured

On an M1 Max under heavy load from other work, headless Chrome, 25 December 2026.

- **Heart's plucks in the recording:** 22 beats, 60 then 90 BPM, three
  strings: within 2.2 ms of the predicted beat, in the order chosen; the new
  rate from the second beat on.
- **The page on `strong.y4m` (72 BPM) for 75 s, real models:** the beat rate
  stays between 69.5 and 73.6, though 29 windows fail the gate (the reading of
  this video fails for some seconds in every fifteen). From one beat to the
  next 62 to 83, over any five beats 66 to 81, 72.5 in all. With the root's
  filter, over 85 s: 55 to 106, and 71 of 107 beats outside 72 ± 5. The first
  version of this page was tested for 25 s only, and missed it.
- **With two strings chosen by injected hands:** 71.4 BPM over 17 beats,
  bundles sent 106 ms ahead or more.
- **The clock against the root's filter**, on the same samples, as the
  distance of each beat from the pulse peaks that later windows find (median,
  and 90 % within): 45 BPM person 63 and 214 ms, was 69 and 494; 83 BPM
  person 65 and 253 ms, was 43 and 170. So steadier, but a little less exact
  on a pulse whose windows all pass.
- **Frames:** 30 a second; face model 15 to 33 ms, 0 or 1 of about 787 frames
  skipped; ME-rPPG 8 to 10 ms; hands 23 to 26 ms on the processor, 17 ms on
  the graphics card; drawing 0.5 ms. Before the hands gave way to the face,
  165 of 708 face frames were lost in one run.
- **Gesture:** the page adds 0.22 ms, worst 0.55, from message to engine.
- **Finger against heart, A3, first 12 ms:** 5 to 12 kHz is 21 dB under the
  whole for a finger, 49 for a heart; 60 to 130 Hz against 200 to 2000 Hz is
  -79 dB for a finger, -16 for a heart. Sure against unsure: 6.5 dB.
- **Knock:** 83 to 84 Hz, the second 7 to 11 dB softer, sides 28 dB down.
- **Twenty seconds with a pulse:** -17.1 LUFS, true peak -2.7 dBTP. Idle and
  hidden: silent.
- **False triggers:** none in 60 simulated minutes of still hands, but for one
  palm told by each open hand; none from a recorded person sitting still
  for 18 s of beats.

### The pulse with a hand up

`test/posture.mjs`: two recordings of real people sitting still, 60 s each,
as they are and with a drawn hand moving over the strings of an outer third.

| | Windows that pass | SNR | Rate, hand against none | Beats, hand against none |
|---|---|---|---|---|
| `pure09-01`, 45 BPM | 50 of 50, both | 7.5 → 7.4 dB | 0.08 BPM apart, 0.3 at most | median 12 ms, 95 % within 42 ms |
| `pure10-01`, 83 BPM | 50 of 50, both | 7.5 → 7.5 dB | 0.11 BPM apart, 0.5 at most | median 5 ms, 95 % within 27 ms |

So a hand beside the face troubles neither the rate nor where the beats fall.
These rates are the page's own reading, not checked against a pulse oximeter.
The drawn hand is only a picture. It says nothing of what lifting an arm does
to a real person: a moving head, a shadow on the face, a changed pulse.

## Not tried on a real person

- All of the above with a real hand at the strings, and so the pulse reading
  while someone truly plays. This is the first thing to try.
- "Stand up and sit down, and listen to it speed up": only a simulated change
  and scripted pulse waves (64 to 88 BPM) have been followed. Standing up
  also takes the face away for a moment, so expect a few beats from memory.
- Whether the screen's light on the face, pulsing with the beat, disturbs the
  reading. The beat's light is kept to thin lines and small glows for this
  reason; the effect itself has not been measured.
- Two real cameras: the picker was tested with a stubbed second device.
- How it sounds to an ear, on speakers or headphones; it has been measured,
  not listened to. Safari, Firefox and phones.

## Deviations

- **The root's beat filter only tells how sure a beat is.** The beats have a
  clock of their own (above).
- **A stroke back does not undo a choice.** A finger that goes through a
  string comes back through it; within 0.7 s that only sounds.
- **A pinched string that was not chosen** creaks and snaps as in airharp, and
  the snap chooses it. A chosen one stays chosen when it is let go.
- **A palm with nothing chosen and nothing ringing** is seen but not heard, so
  a hand simply held up does not thud.
- **The reward counts whole rounds:** a sequence changed in the middle of a
  round finishes that round first.
- **The knock does not go through `hs_body`.** It carries the same resonances
  itself, and hardly any hall, so that it stays mono.
- **The first beat blooms with nothing chosen too** (on D3, A3 and D4).
- **A camera switch keeps a pulse already found:** it coasts until the new
  picture gives a good window.
- **`hs_listen`** is a SynthDef the spec does not name: the sound of reading.

Pulse: ME-rPPG. Hands and face: MediaPipe. Sound: SuperCollider in SuperSonic
(Sam Aaron). GPL-3.0-only.
