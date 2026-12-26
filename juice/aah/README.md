# aah

Open your mouth and a voice sings. You do not have to.

A webcam instrument for the face. The voice is synthesized by SuperCollider
in the browser; no video leaves the device. The brief is in
[SPEC.md](SPEC.md) and [../COMMON.md](../COMMON.md).

```
node test/serve.mjs --port 8103      # from the repository root
```

- <http://localhost:8103/juice/aah/>: with the camera
- <http://localhost:8103/juice/aah/?input=pointer>: with the mouse or a finger, on a drawn face

## Gesture → sound

| Gesture | Sound | Picture |
|---|---|---|
| Open the mouth (`jawOpen` 0.12 above rest; full at 0.6; off under 0.08) | A breathy "h" at once, louder the faster it opens, and the voice out of it. Its level (24 dB), brightness and first formant follow the mouth | The lips' outline thickens; rings leave the mouth, faster on higher notes and larger on louder ones |
| Round the lips / smile | The vowel moves to "oo" / "ee" | Tall / wide rings |
| Tip the head up or down (4° a rung) | The note steps along C4 D4 E4 G4 A4 C5 D5, gliding for 60 ms, with a tick an octave up; the tick also sounds with the mouth shut | The rung springs and glows; the dot beside the ladder shows the way to the next |
| Raise the eyebrows | A breath, and two more singers, the next but one and the next but three notes up. With the mouth shut, only the breath | Two fainter mouths, with rings of their own |
| Tilt the head (3° to 20°) | Vibrato, 0 to 40 cents | The rings quiver |
| Turn the head | The voice pans to that side, at most 0.4 | The rings drift there |
| Hold one note for 2 s | The bloom: an octave above fades in over 1.5 s, the hall goes from 4 s to 7.5 s, a shimmer rises; then a bell every second, up the scale | A halo behind the head; sparks with each bell |
| Shut the mouth | An "m", and the hall | A line closes on the lips |

With the pointer: the button opens the mouth (0.5 wide; the wheel or a pen's
pressure changes it), height is the rung at that height, left is "oo", right
is "ee", shift raises the eyebrows, the left and right arrow keys tilt the head.

`window.__inject(x, t)` feeds one face through the path the face worker's
answers take: `x` is a pose for `src/puppet.js` (`{jaw, pitch, roll, yaw,
smile, pucker, brow, blink}`), the worker's own format, or `null` for no face.

## How it works

```
camera ─► face-worker.js ─► gestures.js ─► mapping.js ─► sound.js ─► scsynth (SuperSonic)
          (or puppet.js)    Singer:        Mapper:       sends      synth/aah.scd
                            state+events   OSC messages
                                 └───────► view.js (at the display's rate)
```

- The resting head, lips and eyebrows are the mean of the first second with a
  face, then followed with a time constant of 20 s while the mouth is shut.
- The mouth's opening is found on the unfiltered score, in the frame it
  arrives; only the level that follows it is smoothed (One Euro).
- A face missing for 200 ms, or no frames for 700 ms, lets the note go
  without an "m". A face that returns with its mouth open must shut it first.

Buses: voices, onsets, "m", breaths and bloom → mix (24) and send (20);
send → `aa_hall` → mix; mix → `aa_master` (30 Hz high-pass, mono low end,
3:1 compressor, limiter at −2 dBFS with 2 ms of look-ahead) → speakers. The
hall feeds back through buses 32–39. At most 12 one-shots sound at once; the
oldest is cut with a 5 ms fade. Build the SynthDefs with

```
/Applications/SuperCollider.app/Contents/MacOS/sclang juice/aah/synth/aah.scd
```

## Tests

From the repository root:

```
node --test 'juice/aah/test/*.test.mjs'     # gestures and mapping
node juice/aah/test/sound.mjs               # the sound, recorded in Chrome (about a minute; needs ffmpeg)
node juice/aah/test/page.mjs                # the page: pointer, injected faces, a fake camera (needs ffmpeg)
```

`sound.mjs --out <folder>` keeps the WAVs, `page.mjs --shots <folder>` the
screenshots. `page.mjs --only camera --video <file.y4m>` shows it another face.

## Measured

Headless Chrome on the development Mac, 2026-12-25.

| What | Measured |
|---|---|
| Face message to sound command | 0.02 to 0.07 ms on average, 1.3 ms at most |
| Camera frame to sound command | 27 to 35 ms, of which the face model takes 16 to 21 ms (up to 58 ms with the computer busy) |
| Sound command to sound leaving the engine | 4 to 7 ms, once 9.6 ms; the limiter's look-ahead is 4 ms of it. The sound card's own delay comes on top |
| Mouth opened in 100 ms | found in the first frame past the level |
| Voice's level between control blocks (1.3 ms) | 0.5 dB at most, with the jaw thrown open and shut |
| Performance of 20 s | −16.9 LUFS, true peak −4.6 dBTP, no DC |
| The same above 250 Hz (small speakers) | −17.1 LUFS |
| Twenty openings, steps and bells within a quarter of a second | −2 dBTP |
| Mouth shut, only the drone | −32.4 LUFS |
| "ah", "ee", "oo" on A4, two lowest peaks above the note | 820 and 1102, 2133 and 2930, 680 and 2672 Hz |
| Vibrato, head fully tilted | ±41 cents |
| Level across vowels and rungs | within 7.8 dB |
| False triggers | none: 45 s of each of two recorded people at rest (PURE), 20 s of a photograph with camera noise, a synthetic minute with a jitter of 0.03 on the jaw |

## Not tested on a real person

Nobody has played this yet. What a person must judge:

- Whether singing feels as immediate as it measures, and whether the voice is beautiful.
- The lips: how far `mouthPucker`, `mouthFunnel`, `mouthSmile` and
  `mouthStretch` really move with an open mouth decides `ROUND` and `SPREAD`
  in `src/gestures.js`. An open "ah" may read as slightly round.
- The head: whether 4° a rung is comfortable at both ends, and whether the
  model's pitch angle moves when the jaw drops, which would step the note.
- The eyebrows: whether tipping the head back raises `browInnerUp`.
- False triggers while a person talks: talking opens the mouth, so it sings.
- Cameras in poor light, glasses, beards.
- Safari, Firefox and phones: only Chrome was run.

## Deviations

- **The ladder is not symmetrical about the rest.** Seven rungs in 28° are 4°
  each; with the rest on E4, the third rung, the ladder runs from about −10° to
  +18° of the resting head, not ±14°.
- **Hysteresis** is a quarter of a rung (1°) beyond the boundary on either
  side, so that a jitter of ±0.5° cannot cross both.
- **The first formant never lies under the note**: on A4, "ee" (270 Hz) and
  "oo" (325 Hz) have it at 440 Hz, as sopranos do, or the note would lose its
  fundamental. The formant check therefore compares the two lowest peaks
  above the note with the tables' formants above the note.
- **The formants are measured with the voice whispering** (its pulse train
  replaced by noise, the filter unchanged): on A4 the harmonics are 440 Hz
  apart and cannot show where a peak lies.
- **Formant widths are 1.4 times the usual tables'** and the third and fourth
  formants louder, for high notes and laptop speakers.
- **Eyebrows, smile and rounding count from the person's rest**, not from
  zero, for faces that rest with high scores. The eyebrows' first 0.1 is free,
  and a blink cannot raise them.
- **`aa_breath` and `aa_bell`** are SynthDefs of their own; `aa_probe` is
  used only by the tests.
- **A second hint**, a ghost dot nodding on the ladder's rail, shows to
  someone who has sung but not moved the head for 9 s.
