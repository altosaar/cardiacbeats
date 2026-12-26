# heartstrings

*You choose the notes. Your heart plays them.*

Read `../COMMON.md`, then `../../juice/COMMON.md`. Slug: `heartstrings`.
Hands, beside the face. **The heart triggers.** Built from `juice/airharp`.

## What the person meets

Eight strings of light, four down each side of the picture, their face
between them with a heart mark on the chest. They put a finger through a
string: it rings, at once, as before. But now the string stays lit, and
a thread runs from it to their heart. On their next heartbeat a pulse of
light runs out along the thread and plucks that string again, and on the
next, and the next. They touch a second string: the heart takes turns,
one string a beat. They have written a melody by pointing, and their
heart is performing it, at its own speed, until they take the notes away.

## The heart's job

- **Every beat plucks one chosen string.** The chosen strings are played
  in turn, in the order they were chosen, one per heartbeat, looping: a
  sequence of up to eight steps whose tempo is the pulse.
- The pluck is scheduled ahead to land on the predicted beat. A pulse of
  light leaves the heart mark half a beat before and travels the thread,
  arriving as the string sounds; the string vibrates as for a finger.
- **With nothing chosen, the heart is still heard:** each beat is a soft,
  low, damped thump on the instrument's soundboard (a knock on the
  harp's body, with harmonics a laptop plays), and the heart mark beats.
  As soon as a string is chosen, the knock stays under the plucks,
  quieter.
- **How sure the beat is, is heard:** a sure beat plucks firmly; a
  coasting one plucks softly near the string's middle (rounder).
- **Rate is heard as more than speed:** the heart's plucks get brighter
  and harder as the rate rises above the person's resting rate (the
  median of the first 30 s), and rounder below it.
- Before the first beat: strings can be plucked and chosen; chosen
  strings glow and wait, their threads drawn but dark. On the first beat
  the first chosen string is plucked with the bloom from airharp: the
  heart has taken over.

## Gestures

Hands play at the sides, so the face stays clear for the pulse. The
strings stand in the outer thirds of the picture: D3 A3 D4 E4 on the
screen's left, F♯4 A4 B4 D5 on its right (D major pentatonic, as airharp).

| Gesture | Recognised as | Answer |
|---|---|---|
| A fingertip passes through a string | As airharp | A pluck now, with airharp's dynamics; and the string is **chosen**: it joins the end of the heart's sequence |
| The same on a chosen string | The same | A pluck now, and the string is **let go**: it leaves the sequence, its thread retracts with a small falling sound |
| A sweep across a side's four strings | As airharp's sweep, three or more | A glissando now; all of them chosen, in the order swept. If all were already chosen, all are let go |
| A fingertip near a string | As airharp | The string leans and shimmers (anticipation) |
| An open palm held still, anywhere | As airharp's damp, 0.4 s | Everything is let go and damped: a soft thud, the threads fall. The heart's knock goes on |
| Pinch a chosen string and pull | As airharp's bow | While held, that string's turn is **doubled**: the heart plucks it on the beat and again half a beat later (an echo an octave up); let go, and it returns to one |

Choosing by plucking means the first action answers at once (a note)
and the heart answers within a second (the same note again): the person
hears their note being taken up. The hint, while the heart is being
read: a ghost finger plucks one string, and a ghost pulse runs to it and
plucks it again.

The bloom of airharp becomes the reward for a full loop: when the heart
has played a sequence of four or more through twice without the person
changing it, the bloom rises under the next pass, a level higher each
further two passes (three levels), and resets when the sequence changes.

## Sound

The `ah_` SynthDefs renamed `hs_`, with:

- `hs_knock`: the heartbeat on the soundboard: a 60–90 Hz thump through
  the body's resonances with a soft second knock after it, 150 ms, mono,
  sure beats firmer. The most often heard sound here: make it lovely,
  and never twice the same.
- `hs_string` as before, with a `who` control: a finger's pluck has its
  finger noise; a heart's pluck has none, and instead a soft low "push"
  from the knock under its attack, so the two are told apart by ear.
- `hs_take`, `hs_release`: a string joins or leaves the sequence (a
  rising and a falling pair of harmonics on that string, quiet).
- `hs_bloom`, `hs_hover`, `hs_bow`, `hs_thud`, `hs_verb`, `hs_master`
  from airharp.

## Looks

As airharp (fine warm lines), the camera brighter, the strings moved to
the sides. The heart mark on the chest beats; threads of light run from
it to each chosen string's top, the next in turn brighter, with a
numbered bead at each string's head showing its place in the sequence.
The pulse of light travelling a thread is the main animation: eased so
it accelerates into the string. Fingertip dots and hand skeletons always
drawn. The three lights top centre (FACE, HANDS, PULSE) with the camera
picker.

## Done when

Beyond both common briefs:
- Three strings chosen, a scripted pulse at 60 BPM: plucks land on the
  beats (within 5 ms in the recording) in the order chosen, looping; at
  90 BPM the same, faster; the change of rate is followed within two
  beats.
- A chosen string plucked again leaves the sequence, and the next beat
  skips it; a palm clears all, and the knock remains.
- No beats before the first good window, with strings still playable.
- A heart's pluck and a finger's pluck of the same string differ in the
  recording as specified (no finger noise band in the heart's).
- On `strong.y4m`, with synthetic hands choosing two strings: the
  sequence plays at 72 ± 3 BPM.
- With a hand held in the outer third of a recorded real face's picture
  (composite a drawn hand if you must), say how the pulse reading holds.
