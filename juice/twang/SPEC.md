# twang

*Pinch the air, pull back, let go.*

Read `../COMMON.md` first. Slug: `twang`. Hands. Continuous tension, then release.

## What the person meets

Their mirrored image in the dark, with five glowing chimes hanging in it.
They pinch thumb and index finger together anywhere: a spark appears
between the fingertips with a small bright "tick", held as if on an
elastic band tied to the spot where they pinched. They pull the hand
away and the band stretches, creaking upward in pitch the further they
pull, trembling at full stretch. They open the fingers: a snap, a
whoosh, and the spark flies back along the band and across the picture,
ringing every chime it hits, bouncing off the edges with a note each
time, until it bursts into a spray of small bells.

It is the feeling of a rubber band: tension you build with your own
hand, and a release you choose the moment of.

## Gestures

| Gesture | Recognised as | Answer |
|---|---|---|
| Pinch | Thumb and index tips closer than 0.25 palm widths (3-D), after being apart by 0.45 or more | A spark is caught at the pinch; the anchor is set there; a tick |
| Pull | The distance from the anchor to the pinch, in palm widths, 0 to 4 | The band stretches: the creak's pitch, brightness and tremble rise with it; a dotted line shows where the spark will go |
| Hold at full stretch | Pull over 3.2 palm widths | The band strains: a fast tremolo, the picture's edges glow; held 1.5 s more, it is overcharged (see below) |
| Let go | The tips part by 0.4 palm widths or more | The spark is launched toward the anchor and beyond, its speed from the pull |
| Let go with almost no pull | Pull under 0.3 | The spark drops with a small "plip": no launch, no penalty |
| The hand is lost while pulling | No hand for 0.3 s | The band slackens with a descending sigh; nothing is fired |
| A second hand | Tracked separately | Its own band and spark: two at once |

A pinch needs the hysteresis above and 60 ms between a release and the
next catch. The pull is smoothed with a One Euro filter for the sound,
but the release uses the raw frame: the snap must not lag.

## The spark's flight

Simple physics at the display's frame rate, in picture units: launch
speed in proportion to the pull (a full pull crosses the picture in
about 0.35 s), light gravity, and every bounce off an edge keeps 72 % of
the speed. A spark lives for at most 6 bounces or 5 s, or until it is
slower than a tenth of a full launch, and then bursts. At most 6 sparks
fly at once (the oldest bursts early).

Five chimes hang at fixed places in an open arc across the upper half of
the picture, tuned E4 G4 A4 B4 D5 (E minor pentatonic), low on the left
of the screen. A spark that passes through a chime rings it, sets it
swinging, and is slowed by a tenth but not stopped: one shot can ring
several. An overcharged shot (held at full stretch 1.5 s) leaves a
bright tail, keeps all of its speed on its first three bounces, and
rings chimes an octave higher with a longer tail.

The reward: chimes rung by one spark count up. The second sounds with an
added fifth, the third with an octave, and so on, each a degree
brighter; three or more from one spark end, at its burst, in a rising
run of as many bells as chimes were rung. All five from one spark is the
rarest thing here: all five chimes ring together as a chord, slowly
strummed, into the longest reverb, and the picture blooms.

## Sound

SynthDefs, prefix `tw_`:

- `tw_catch`: the pinch: a bright, tiny tick with a pitch (E6), 30 ms,
  with a rubbery "bip" sweep up under it.
- `tw_band`: held while pulling, one per hand, driven on every frame by
  `pull` (0–1): a rubber creak. A sawtooth and a pulse through a
  resonant band-pass, the pitch rising two octaves across the pull on a
  curve that steepens toward the end (E2 to E4), stick–slip grain from
  sample-and-hold noise amplitude-modulating it faster as the pull grows
  (8 to 40 Hz), brightness opening with the pull, and at the strain a
  tremolo of 14 Hz. The level also follows the pull's speed: a band
  held still is nearly quiet, a band being stretched speaks. The pitch
  tells the hand how far it has gone without looking.
- `tw_snap`: the release, the moment everything hangs on: a 1 ms crack,
  a downward pitch whip from the band's last pitch falling two octaves
  in 80 ms (the band going slack), and a low thump scaled by the pull,
  with harmonics for small speakers. `tw_band` is released in the same
  bundle with a 15 ms fade, so creak turns into snap without a gap.
- `tw_fly`: the spark in the air, one per spark: band-passed noise whose
  centre and level follow its speed (sent every display frame, lagged),
  and pan its x: a whoosh that passes across the speakers and thins as
  it slows.
- `tw_bounce`: an edge: a rubbery pitched "boing" (a sine with a quick
  downward then upward bend and a short noise slap), its pitch a step
  down the scale with each bounce of that spark, its level from the
  impact speed, panned at the wall.
- `tw_chime`: a tubular chime: five or six inharmonic partials (ratios
  near 1, 2.76, 5.4, 8.93, 13.3), struck by a short click, 3 s decay,
  brighter with impact speed and with the count on that spark; plus the
  added fifth and octave partials of the reward.
- `tw_burst`: the end: a spray of 6 to 10 very short high bells from
  the scale over 250 ms, panned around the place, in proportion to how
  much the spark did; and the rising run for three or more chimes.
- `tw_plip`, `tw_sigh`: the drop and the slackening.
- `tw_chord`: all five.
- `tw_verb` (a wide plate-like hall, 3 s, 25 ms predelay), `tw_master`.

The snap is the loudest thing; the mix is balanced around it, and the
kick-like thump ducks the reverb by 4 dB for 150 ms so it lands clean.

## Looks

Neon on black: the camera dimmed to a third, the band a bright line in
one hot colour that thins as it stretches and vibrates sideways with
the creak's grain, shifting toward white at the strain. The spark is a
small white core with a coloured glow and a trail that eases out. On
release the band whips back past the anchor and wobbles to rest in
300 ms (a damped spring), and the anchor throws a ring. Bounces squash
the spark against the wall and throw a few particles along the normal.
Chimes are tall thin bars that swing on a hit and send a ring outward
in their own colour. The dotted aim line appears from a pull of 0.3.
The idle hint: a ghost hand pinches, pulls and lets go, slowly, on a
loop, with a silent ghost spark.

## Pointer input

`?input=pointer`: button down is a pinch at the pointer, dragging is the
pull (the picture's height taken as 4 palm widths), button up is the
release. A second pointer (touch) is a second hand.

## Done when

Beyond the common brief:
- A synthetic pinch, a pull of 2 palm widths over 0.5 s and a release
  give exactly: one catch, a band whose pitch rises monotonically, one
  snap in the release's own frame, one spark.
- A hand whose tips jitter by 0.03 palm widths around 0.3 catches and
  releases nothing.
- The flight is deterministic for a given launch (seeded), and a launch
  aimed through three chimes rings three, with the reward's levels.
- In a recording, the snap's onset is within 5 ms of the send, the band
  stops within 30 ms of it, and there is no gap over 10 ms of silence
  between them.
- Six sparks flying with their chimes, bounces and bursts stay under the
  ceiling.
