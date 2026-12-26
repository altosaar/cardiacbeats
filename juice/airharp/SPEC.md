# airharp

*Touch a string in the air and it rings.*

Read `../COMMON.md` first. Slug: `airharp`. Hands. Discrete, spatial.

## What the person meets

Eight thin strings of light hang down the picture, over their own mirrored
image. They move a finger through one and it sounds: a plucked string, at
once, loud if the finger was fast and soft if it was slow, and the string
visibly shakes and settles. They sweep a hand across all eight and get a
glissando. That is the whole instrument, and it is obvious in one second.

## Gestures

| Gesture | Recognised as | Answer |
|---|---|---|
| A fingertip passes through a string | The segment from a tip's last position to this one crosses the string's x | A pluck of that string |
| Faster or slower | Crossing speed, in palm widths per second | Louder and brighter, or soft and round |
| Higher or lower on the string | The y of the crossing, 0 (top) to 1 | Pluck position: near an end is thin and nasal, the middle is full |
| A fingertip comes near a string | Distance under 0.35 palm widths, not yet crossing | The string brightens and leans toward the finger; a very quiet airy shimmer at its pitch (anticipation) |
| A sweep across five or more strings within 0.7 s in one direction | Consecutive plucks, monotonic in x | The reward: after the last pluck, a bloom (see Sound) |
| An open palm held still over strings for 0.25 s | All five tips extended, speed under 0.3 palm widths/s | Those strings are damped: their ring stops with a soft felt thud |
| Thumb and index pinch on a string, pull sideways, let go | A pinch within 0.3 palm widths of a string, then release | The string is drawn like a bow, bending visibly and creaking up in pitch a little; on release, the hardest pluck there is, with a snap |

All five fingertips of up to two hands play (index 8, middle 12, ring 16,
little 20, thumb 4). A tip must be moving at 0.4 palm widths/s or more to
pluck, and the same tip cannot pluck the same string again within 70 ms
(a finger resting on a string must not buzz). A hand entering the frame
does not pluck the strings it appears across.

## The strings

Eight strings evenly spaced across the middle 84 % of the picture, low on
the left of the screen to high on the right: D3 A3 D4 E4 F♯4 A4 B4 D5
(D major pentatonic over a low fifth). Any order of plucks is consonant.
Pan follows the string, −0.6 to 0.6.

## Sound

SynthDefs, prefix `ah_`:

- `ah_string`: the pluck. A physical-model string (a `Pluck` or a comb
  with a damping filter in its loop; if neither loads in SuperSonic,
  a bank of decaying partials with slight inharmonicity) excited by a
  shaped noise burst. Velocity sets the burst's level and its low-pass
  (soft plucks are dark); pluck position sets a comb notch on the
  excitation (the partial at 1/position is missing, as on a real string).
  A 1–2 ms finger-noise transient in front (band-passed noise near 3 kHz,
  more with velocity). Decay 4 s at D3 down to 1.6 s at D5. Arguments
  include `gate`, so a damp or a re-pluck releases it in 30 ms. Two
  strings a few cents apart per voice for a slow beat, as on a harp's
  doubled courses.
- `ah_body`: every string passes through one soundboard: a handful of
  fixed resonances (around 110, 196, 290, 440, 1100 Hz, low Q) mixed under
  the dry string, so the eight strings sound like one instrument.
- `ah_hover`: the anticipation. One per near string: filtered noise
  through a narrow resonance at the string's pitch, two octaves up, at
  about −40 dBFS, its level following how near the finger is. It must be
  felt more than heard.
- `ah_bow`: the pull. A quiet creak (a slow sawtooth through a resonant
  filter, pitch rising a semitone across the pull) while a string is
  held; freed on release.
- `ah_thud`: the damp. 40 ms of low-passed noise and a 120 Hz thump with
  harmonics.
- `ah_bloom`: the reward. A swell over 400 ms of the swept strings'
  pitches an octave up as soft sines with a shimmer (slow amplitude
  beating), then five quick sparkle plucks rising through the scale,
  panned outward, into a long reverb. A second sweep while one rings
  raises the bloom a fifth, a third raises it an octave: three levels,
  then it stays there until two seconds pass without a sweep.
- `ah_verb`, `ah_master`: a hall of about 2.5 s with 20 ms predelay;
  mastering as in the common brief.

A re-pluck of a ringing string does not stack voices: release the old one
(30 ms) as the new one starts. At most 16 string voices.

## Looks

Fine lines of warm white on a dimmed camera. Each string is drawn as a
polyline that really vibrates: on a pluck, a standing wave of the first
three modes, displaced from the crossing point, with amplitude from
velocity, decaying over the note's length, drawn with additive blending
so a hard pluck blurs into a ribbon. A hard pluck throws a few sparks
along the finger's direction. Fingertips carry small soft dots, so a
person sees what the camera sees. Near strings glow and lean. The bloom
is a slow wave of gold that crosses all the strings. Note names sit small
at the foot of each string. The idle hint: a ghost fingertip drifting
across three strings, which shake silently.

## Pointer input

`?input=pointer`: the pointer is a fingertip (its speed in the same
units, taking the picture's height as 4 palm widths). Button down is a
pinch. Keys 1–8 pluck strings at a middle velocity.

## Done when

Beyond the common brief:
- A synthetic tip crossing all eight strings in 120 ms (4 frames) plucks
  each once, in order, and gets the bloom.
- A tip jittering by 0.05 palm widths on a string plucks nothing.
- A recording of a soft and a hard pluck of A3 shows the hard one at
  least 9 dB louder with a spectral centroid at least an octave higher.
- A damped string is under −60 dBFS within 100 ms.
