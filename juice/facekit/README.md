# facekit

*Your face is a drum kit.* Pop your mouth open and a kick lands; raise your
eyebrows for a snare; blink for a hi-hat. After the first hit a quiet bed
comes in at 96 BPM, and hits in time with it gain a layer. The video never
leaves the device.

## Run

From the repository's root:

```
node test/serve.mjs --port 8102
open http://localhost:8102/juice/facekit/                 # camera
open "http://localhost:8102/juice/facekit/?input=pointer" # a drawn face
```

Without a camera: F kick, J snare, H hat, G open hat (hold), K clap, L rim;
or press the pads. The mouse turns the head and the wheel leans in.
`window.__inject({scores: {jawOpen: 0.8}})` feeds one frame of a synthetic
face through the path of the camera's.

## Gesture → sound

| Gesture | Sound | Also |
|---|---|---|
| Pop the mouth open | Kick | Bumps the picture, ducks bed and room by 6 dB |
| Raise the eyebrows | Snare | |
| Blink | Closed hi-hat | A natural blink is quiet, a hard one loud |
| Wink, and hold | Open hi-hat | Opening the eye chokes it in 25 ms |
| Smile | Clap | |
| Kiss | Rim click | On the mouth's pad, in orange |
| Turn the head | The kit pans, and tilts darker (left) or brighter (right) | Full at 25° |
| Lean in | The room gets smaller and drier, the kit punchier | |
| Hit within 45 ms of a sixteenth | An extra layer, a ring, a light | |
| Four of those in a row | The streak: gold, bass an octave up with a fifth, a rising bell | Ends after a bar without one |

Velocity is the speed of the movement over the last one to three frames,
over 14 dB. The bell and the bass are in A minor pentatonic.

## How it works

```
camera ─► capture.js ─► face-worker.js (MediaPipe: scores, turn, height, places)
keys, mouse, touch ─► pointer.js ┐
window.__inject ─────────────────┴► main.js onSample
   ─► gestures.js FaceKit ─► hit ─► groove.js (in the pocket?) ─► mapping.js ─► sound.js   at once
                                └─► view.js
every 25 ms: groove.js ─► the bed's next notes, stamped up to 180 ms ahead
```

- **Resting face.** Each score is read against that person's own rest, learned
  in still moments: `r = (score − rest) / (1 − rest)`.
- **Companions.** A wide mouth lifts the brows, a wink pulls up a cheek. Of two
  known companions within 50 ms, the clearly weaker is dropped. Nothing waits:
  only frames already seen are used, so a companion that crosses its level
  before the main movement has begun would still sound.
- **A lost face** releases what is held, and nothing fires as it comes back.

Synths (`synth/facekit.scd`):

```
kick snare hat openhat clap rim ─► DRUMS ─► fk_bus (4:1, 10 ms attack, parallel drive, pan) ─► MIX
shaker bass ─► BED ─► fk_bus (ducked) ─► MIX          pocket layers, bell ─► MIX
all ─► SEND ─► fk_room (0.6 s, 8 ms predelay, ducked) ─► MIX
MIX ─► fk_master (tilt, mono low end, harmonics, limiter at −3 dBFS) ─► speakers
```

Build them with
`/Applications/SuperCollider.app/Contents/MacOS/sclang juice/facekit/synth/facekit.scd`.

## Test

```
node --test juice/facekit/test/*.test.mjs     # gestures, groove, mapping: 1 s
node juice/facekit/test/sound.mjs --out <dir> # the engine recorded, WAVs in <dir>: 40 s; needs ffmpeg
node juice/facekit/test/page.mjs --shots <dir> # the page, drawn face and fake camera: 20 s
node juice/facekit/test/page.mjs --only camera --video <y4m> --seconds 45   # false triggers on a recording
```

`test/still-faces.json` holds the scores (no pictures) of two recorded people
sitting still, 46 s each, from the videos in the root's `test/fixtures/video`.

## Measured

Headless Chrome on the development Mac, 25 December 2026.

| | |
|---|---|
| Send to sound in the engine's output | median 2.1 ms (clap 2.2), of which the limiter's look-ahead is 2 ms. Single hits up to 7.7 ms; the kick's worst was 4.8 ms in the last run and 7.5 ms in earlier ones |
| Face result to sound command | mean about 0.1 ms, most 0.95 ms over the last runs |
| Capture to the page, model included | 23 to 28 ms (model 15 to 17 ms) on a fake camera at 30 frames a second |
| Performance of 20 s, 68 movements | 68 sounded once each; −17.2 LUFS, −19.2 above 200 Hz; true peak −2.7 dBTP; no DC |
| Sixteen hits a second for 5 s, all at full velocity | sample peak −3.0 dBFS, true peak −2.1 dBTP, −10.6 LUFS |
| Kick | strongest at 47 Hz; −8.3 dB of that above 200 Hz |
| The bed alone | −31 LUFS; silent after 8 s without a hit and a 2.5 s fade |
| Where a voice ends | no click: at least 34 dB under the attack's |

False triggers, on the two recorded people at rest (46 s each): no kick,
snare, clap, rim or open hat. Blinks are hats, by design: 11 or 12 from the one who
blinks often (13 blinks), 2 from the other. So a still person hears their
own quiet blinks, and those keep the bed playing. Synthetic noise of ±0.03 on
a still face gives nothing in ten minutes; a jaw moving at 0.95/s gives no
kicks.

## Not tested on a real person

- Every deliberate movement: kick, snare, clap, rim and wink have only met
  synthetic traces, whose companions and speeds are estimates. The levels in
  `DRUM` and `COMPANIONS` (`src/gestures.js`) are the ones to tune; the "?"
  panel shows each live score, its rest and its speed.
- Fast speech, which moves the jaw faster than 1/s, will probably play kicks.
- Whether playing in the pocket feels fair. The hit's *sound* is judged, not
  the movement, so the player has to lead by the camera's and the model's
  delay, as well as by the speakers' (large over Bluetooth).
- How it sounds: it was measured, not listened to. Phones and Safari were not
  tried.

## Deviations from the spec

- **Lids.** Blink at 0.35 (re-arm 0.22, at least 4.5/s) and wink at 0.45 with
  the other eye under 0.30, instead of 0.55 and 0.6. On the recorded faces a
  shut eye scores only about 0.65 and natural blinks peak at 0.4 to 0.65: the
  spec's levels missed most blinks and would have missed most winks.
- **Kick.** Besides 1.5/s, the jaw must have risen 0.21 within 135 ms, which
  keeps noisy slow talk out.
- **Pointer velocity.** A sound that starts on the key cannot know how long the
  key will be held. The velocity is 0.5 plus a random spread, moved by how long
  the *last* tap was held: short is harder.
- **The first hit** makes the grid, so it does not count towards the streak.
  Two drums on one step count once, and hits more than a bar apart are not in
  a row.
- **Ceiling** −3 dBFS rather than −1.5, to keep the true peak under −1 dBTP.
- **The bed's fade** takes 2.5 s after the 8 s.
- **Rim, clap and open hat** share the pocket layers of the hat (rim, open hat)
  and the snare (clap); the spec names layers only for kick, snare and hat.
