# heartsong

*Open your mouth and a voice sings. Your pulse is in it.*

Read `../COMMON.md`, then `../../juice/COMMON.md`. Slug: `heartsong`.
Face, and one hand for the note. **The heart modulates.** Built from
`juice/aah`.

## What the person meets

Their face, a heart mark on the chest, and a soft low drone. They open
their mouth and a voice sings from their lips, as before. Then the heart
is found, and the sound comes alive: the drone throbs on each beat, the
voice swells and brightens with every pulse like blood in a held note,
its vibrato moves at the heart's pace, and its echoes come back one
heartbeat later, and one more. Nothing here is triggered by the heart:
it is inside everything, the way a pulse is inside a singer's voice.

## The heart's job

A single **pulse wave** drives the modulation: a smooth shape, one cycle
per heartbeat, rising quickly at the beat and falling slowly (like the
pressure wave in an artery), made from the beat filter's predicted
beats and sent to the engine ahead of time as stamped control changes
(or as a triggered envelope per beat whose length is the predicted
interval). Its depth follows how sure the beat is.

| What the pulse wave moves | How | Heard as |
|---|---|---|
| The drone | Level (+4 dB at the peak), a low-pass opening, and a soft thump at the beat ("lub", and a softer "dub" after) | The heartbeat itself, always present once it exists |
| The voice | Level (about 3 dB), the source's brightness and the first formant's width, on each beat | A sung note that pulses with life |
| The vibrato | Its rate is tied to the heart: 4 cycles per beat (4.8 Hz at 72 BPM), phase started on the beat | A vibrato that speeds up when the heart does |
| The echo | A delay of exactly one beat interval, fed back for about three beats, its time gliding as the rate changes | Phrases answered at the heart's tempo |
| The hall | A slight swell of the hall's send on each beat | The room breathing |
| The harmony | The rate against the person's resting rate (median of the first 30 s): above it, the drone's fifth sharpens to a brighter, tenser open chord and the voice gains edge; below it, the drone adds its low octave and a major third, and the hall lengthens | Calm sounds warm and deep; excitement sounds bright and tight |

- Before the first beat: the drone is flat and still, the voice sings
  without pulse or echo (a plain, slightly lifeless voice: the contrast
  is the lesson). When the first beat lands, everything starts to move
  at once, with a soft bloom: the person hears their heart arrive.
- Coasting: the depth of every modulation falls to a third, slowly, and
  returns when the reading does.
- The page shows the pulse wave as a line that crosses the stage through
  the heart mark, one hump per beat, the same wave that is moving the
  sound; the voice's rings from the mouth swell with it.

## Gestures

| Gesture | Recognised as | Answer |
|---|---|---|
| Open the mouth | As aah | The voice, its loudness and openness |
| Shape the lips | As aah | The vowel: "oo", "ah", "ee" |
| Raise a hand beside the face | The height of the index fingertip of a hand in the outer third of the picture, across seven rungs drawn on that side | The note steps along the ladder, with aah's tick on each step. With no hand, the note stays where it was left |
| Raise the eyebrows | As aah | The choir joins |
| Hold a note for 4 heartbeats | Mouth open, rung unchanged, counted in beats | The reward: aah's bloom, growing on each further beat, its bells landing on the beats |
| Close the mouth | As aah | The "m", and the echo carries the phrase on, a beat later |

Head tilts and nods are gone as controls: they spoil the pulse reading.
The head is left free and still. The ladder appears on whichever side a
hand comes up; its hint, shown while the heart is read: a ghost hand
rising beside the face as the rungs light.

## Sound

The `aa_` SynthDefs renamed `so_`, with:

- A control bus for the pulse wave, written by `so_pulse` (one per beat,
  an envelope with the artery's shape whose length is the predicted
  interval and whose depth is the confidence), read by the voices, the
  drone and the hall. Smooth across beats: no step where one envelope
  ends and the next begins.
- `so_beat`: the "lub-dub" in the drone: two soft low thumps with
  harmonics for small speakers, well under the voice, varied from beat
  to beat.
- `so_echo`: the one-beat delay (a delay line whose time is lagged over
  half a beat so a changing rate bends the echoes' pitch a little, like
  tape), high-cut in its feedback, ducked a little while the voice
  sings so the echo answers and does not crowd.
- `so_voice` with inputs for pulse depth and for vibrato rate and phase;
  `so_drone` with the harmony's three states and slow crossfades between
  them (over four beats).
- The rest from aah.

## Looks

As aah (soft rings, pastel), the camera brighter. The heart mark on the
chest beats; the pulse wave is a soft line across the stage through it,
scrolling so that the peak passes the heart on the beat. Rings from the
mouth are thicker at each pulse. The echo is drawn: each sung phrase's
rings return, fainter and larger, a beat later. Calm and excitement tint
the whole stage a little (cooler and deeper below the resting rate,
warmer and brighter above), changing over many beats. The three lights
(FACE, HAND, PULSE) and the camera picker at the top.

## Done when

Beyond both common briefs:
- With a scripted pulse at 60 BPM and a held "ah": the recording's level
  has one swell per beat of 2–4 dB peaking within 60 ms after the beat;
  the vibrato measures 4.0 ± 0.3 Hz; an impulse (a short sung note)
  returns 1.00 ± 0.02 s later. At 90 BPM: 6.0 Hz and 0.667 s.
- With no pulse: no swell over 0.5 dB, no echo, and the drone flat.
- A rate stepped from 60 to 90 BPM: every modulation follows within
  three beats, without a click or a jump in level over 1 dB.
- The harmony's three states are told apart in the recording's spectrum
  and change only by crossfade.
- On `strong.y4m`: PULSE beats at 72 ± 3 and the drone's thumps are
  scheduled at it.
- On a recording of a real person, with the mouth opening and closing
  (composite or a new recording if you have none: say which), report how
  the pulse reading holds while singing.
