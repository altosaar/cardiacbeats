# heartsling

*Pinch, pull, and let go on your heartbeat.*

Read `../COMMON.md`, then `../../juice/COMMON.md`. Slug: `heartsling`.
Hands, beside the face. **The heart is the goal.** Built from
`juice/twang`.

## What the person meets

The five chimes, their own picture, a heart mark on the chest. They
pinch, pull and let go: the spark flies and rings chimes, as before; it
is a toy from the first second. Then their heart is found, and the band
in their fingers starts to throb with it: a soft thump in the sound, a
swell along the band, and a ring that closes on the spark and snaps shut
on every beat. They let go as the ring closes, and the shot is something
else: a heartshot, brighter, faster, the chimes an octave up. They start
to feel for their own pulse in order to play. That is the game, and
nobody had to explain it.

## The heart's job

There are two goals, one for every moment and one for the long run.
Missing either costs nothing: a plain shot is still a full, good shot.

**1. Let go on the beat.**

- While a band is held, every heartbeat is felt in it: the creak swells
  and its pitch dips and recovers (a throb), the band thickens for an
  instant, and a ring around the spark shrinks from a wide circle to the
  spark's own size over each beat interval, closing on the beat with a
  soft thump (the heartbeat sound of this scenario). The ring is the
  aim: the person sees and hears the beat coming.
- A release within **70 ms** of a beat is a **heartshot**: twang's
  overcharged shot (bright tail, speed kept on the first bounces, chimes
  an octave up with longer tails), plus a deep chest-thump under the
  snap, and the heart mark flashes. Within 140 ms: a **near** shot, a
  smaller lift (a fifth added to the snap, a faint tail), so getting
  closer is heard before it is perfect. Otherwise plain.
- Judge the release against the beat on the camera's clock; and since
  the person aims at the thump they *hear* and the ring they *see*, keep
  both on the true beat (sound stamped ahead, picture drawn from the
  predicted beat) and say in the README what delay remains.
- Heartshots in a row climb: the second raises the chimes' reward a
  step, the third adds the rising run at the burst, and from the fourth
  the spark splits in two at its first bounce. A plain shot ends the
  climb quietly. A streak of three or more leaves the chimes softly
  glowing and humming on each beat until it ends.
- Twang's "hold at full stretch for 1.5 s" overcharge is gone: the heart
  is now the only way to the strong shot.
- Before the first beat: the toy alone (no ring, no throb). When the
  first beat lands, the ring appears on any held band with a bright
  tick, and the hint (a ghost hand letting go as a ghost ring closes)
  plays once.
- Coasting: the ring and throb go on from memory, drawn dashed and
  softer; heartshots still count, with the window unchanged.

**2. Settle.**

- The resting rate is the median of the first 30 s of beats. As the
  running rate (over 15 s) falls below it, the room opens: the hall
  lengthens, the chimes gain a low octave under them, the sparks fly a
  little slower and longer (lighter gravity), and the stage cools and
  deepens in colour. As it rises above, the room tightens and brightens,
  and sparks fly faster. Each step of 3 BPM is one of five levels; a
  level changes over eight beats with a soft chord, never abruptly.
- A calm heart makes long, floating, resonant shots; a fast heart makes
  quick bright ones. Both are good: it is a colour, not a score. A small
  arc beside the rate shows where the heart is against its rest.

## Gestures

As twang (pinch, pull, let go, drop, two hands), with:

- Hands play beside the face. A pinch that begins over the face is
  allowed, and the heart mark dims while the face is covered.
- The pull's range is shortened to 3 palm widths at full stretch, so a
  full pull fits in the picture beside the face.

## Sound

The `tw_` SynthDefs renamed `sl_`, with:

- `sl_heart`: the beat: a soft low double thump with harmonics, panned
  to the heart mark, always playing once the pulse exists (quieter when
  no band is held), varied from beat to beat, softer when unsure.
- `sl_band` with a `throb` input (an envelope per beat, sent stamped
  ahead): level, pitch dip and brightness.
- `sl_ring`: the aim's sound: over each beat interval while a band is
  held, a very quiet rising tone or filtered noise that arrives at its
  top on the beat (anticipation by ear, for eyes on the chimes); it must
  sit far under the band and never tire.
- `sl_snap` with a `shot` control (plain, near, heartshot): the layers
  above. The heartshot's snap is the best sound in the piece.
- `sl_split`, `sl_hum` (the streak), `sl_level` (the settle's chord).
- The rest from twang.

## Looks

As twang (neon), the camera brighter. The heart mark on the chest; on
each beat a faint ring leaves it and crosses the stage. On a held band,
the aim ring around the spark closes on the beat and flashes when a
release catches it; the word-free verdict is in colour and size: a
heartshot's launch throws a heart-coloured shockwave and the spark's
tail takes the heart's colour. A row of small pips by the heart mark
counts the streak. The settle level tints the stage. The three lights
(FACE, HANDS, PULSE) and the camera picker at the top.

## Done when

Beyond both common briefs:
- With a scripted pulse at 60 BPM: releases at 0, +50, −60 ms from a
  beat are heartshots; at ±100 ms near; at ±200 ms plain. Four
  heartshots in a row give the climb's four steps; a plain shot resets it.
- The throb and the ring's close land on the beats (within 5 ms in the
  recording for the thump), at 60 and at 90 BPM, and follow a change of
  rate within two beats.
- No ring, throb or heartshot before the first good window; the toy
  plays.
- A running rate 6 BPM under rest gives settle level −2 with its hall
  and gravity; the change takes eight beats.
- On `strong.y4m` with a synthetic hand: the ring closes at 72 ± 3 BPM,
  and a release scripted on a predicted beat is a heartshot.
- Say how the pulse reading holds with a hand moving in the outer third
  of a recorded real face's picture.
