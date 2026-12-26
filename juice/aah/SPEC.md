# aah

*Open your mouth and a voice sings. You do not have to.*

Read `../COMMON.md` first. Slug: `aah`. Face only. Continuous, melodic.

## What the person meets

Their mirrored face and, down one side, a ladder of seven softly lit
rungs. They open their mouth, and a clear voice begins to sing "ah" from
their own lips: louder as the mouth opens wider, silent when it shuts.
They round their lips and it becomes "oo"; they smile and it becomes
"ee". They tip their head back a little and the note steps up the
ladder; chin down and it steps down. They raise their eyebrows and a
choir joins. It feels like lip-syncing to a voice that follows them.

## Gestures

| Gesture | Recognised as | Answer |
|---|---|---|
| Open the mouth | `jawOpen`, above a resting baseline; sings from 0.12, full at 0.6; off under 0.08 | The voice starts, and its loudness and openness follow the mouth |
| Shape the lips | `mouthPucker`/`mouthFunnel` toward "oo", `mouthSmile`/`mouthStretch` toward "ee", neither is "ah" | The vowel, moving smoothly between three corners |
| Tip the head up or down | Pitch angle from the face's transformation matrix, relative to where the head rests, about ±14° across seven rungs | The note steps along the scale, with a glide of 60 ms and a soft tick on each step |
| Raise the eyebrows | `browInnerUp` above 0.4 (off under 0.25) | Two more singers join, a third and a fifth above in the scale: a choir |
| Tilt the head to a shoulder | Roll angle, ±20° | Vibrato deepens with the tilt (either way) |
| Turn the head | Yaw | The voice pans, a little |
| Hold one note for 2 s | Mouth open, the rung unchanged | The reward: the note blooms (see Sound) |
| Close the mouth | Off level reached | The voice closes with a soft "m" and its tail hangs in the hall |

The resting head position is learned in the first second after the face
is found and follows slowly afterwards (a time constant of 20 s, only
while the mouth is shut), so nobody has to sit straight. Rungs have
hysteresis of a quarter of a rung, so a head held on a boundary does not
flutter. The mouth's opening is smoothed with a One Euro filter; the
voice's start must not wait for the smoothing (see the onset, below).

## The scale

Seven rungs: C4 D4 E4 G4 A4 C5 D5 (C major pentatonic), the head's rest
on E4. The choir's extra voices take the scale's next-but-one and
next-but-three notes above. A drone of C3 and G3, very quiet, fades in
when a face is first seen and stays, so that every note has a home and a
shut mouth is not dead silence.

## Sound

SynthDefs, prefix `aa_`. A sung voice by source and filter:

- `aa_voice`: held for the session, one per singer (three). The source:
  a band-limited pulse train (a glottal shape: `Blip` or a sawtooth
  low-passed at 12 dB per octave above 1 kHz) with a little jitter and
  shimmer (pitch and level noise of half a percent), breath noise mixed
  in that rises at soft levels, and vibrato of 5.5 Hz that fades in
  300 ms after a note settles, its depth from the roll (0 to 40 cents).
  The filter: five formants in parallel (`Formlet` or `BPF`), their
  frequencies, widths and levels interpolated between three vowels with
  two controls (round–spread, and openness), from tables for a soprano
  or tenor: "ah" about 800, 1150, 2900, 3900, 4950 Hz; "ee" 270, 2140,
  2950, 3900, 4950; "oo" 325, 700, 2700, 3800, 4950. Openness also
  raises the first formant and the level. All controls arrive through
  lags of 30–50 ms. Loudness changes timbre, not only level: a wide
  mouth brightens the source.
- `aa_onset`: the transient that makes it immediate. The voice's own
  swell takes tens of milliseconds, so the instant the mouth passes the
  "on" level a short breathy consonant fires at the note's pitch: 25 ms
  of band-passed noise shaped like "h" turning into the vowel, level
  from how fast the mouth opened. The person hears "hah" start with the
  movement.
- `aa_tick`: the rung's detent: a soft, pitched woodblock-like tick at
  the new note, an octave up, about −30 dBFS; ticks also when the mouth
  is shut, so the ladder can be explored silently and then sung.
- `aa_close`: the "m": 80 ms of the source through a low nasal formant
  (250 Hz) as the mouth shuts.
- `aa_bloom`: the reward for a held note: over 1.5 s an octave above
  fades in under the voice, the hall grows longer and a slow shimmer
  rises; then, every further second held, one soft bell from the scale,
  rising. Letting go lets it all ring out. It restarts on a new note.
- `aa_drone`, `aa_hall` (a long hall, 4 s, 30 ms predelay, with the
  voices sent generously), `aa_master`.

The choir enters with a breath of its own (a short swell, 150 ms) and its
singers are panned to either side and detuned by a few cents, each with
its own jitter and vibrato phase, so three voices never sound like one
voice tripled.

## Looks

Soft and round, in two or three pastel colours on a dimmed camera. Rings
leave the mouth while it sings: their rate follows the pitch (higher
notes, faster and smaller rings), their size the loudness, their shape
the vowel (wide for "ee", tall and round for "oo"). The ladder's rungs
are drawn at the side; the current one glows and swells, and a small dot
between rungs shows where the head is within its rung, so the person can
see how far the next step is. The lips are outlined and the outline
thickens with level. The choir draws two fainter sets of rings from
either side of the mouth. The bloom is a halo growing behind the head.
The idle hint: the lip outline opens and shuts slowly with ghost rings.

## Pointer input

`?input=pointer`: the pointer's y is the head's pitch angle, its x the
vowel (left "oo", middle "ah", right "ee"); holding the button opens the
mouth, with the wheel or the pressure setting how wide (default 0.5);
shift is the eyebrows. A drawn face stands in for the camera.

## Done when

Beyond the common brief:
- A synthetic mouth opening in 100 ms gives the onset within one frame
  and a voice whose level follows `jawOpen` without steps (no jump over
  1 dB between control blocks).
- A head angle swept slowly across the range visits seven rungs in
  order, each once; jitter of ±0.5° on a boundary changes the rung at
  most once.
- Recordings of "ah", "ee" and "oo" on A4 have their two lowest spectral
  peaks (above the fundamental's region) within 15 % of the tables.
- A mouth at rest, with a talking-sized jitter of 0.03, sings nothing.
- The mouth shut for 10 s after singing: only the drone remains, under
  −30 LUFS.
