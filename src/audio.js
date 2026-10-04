// Sound: a kick drum on each beat, scheduled at its tPlay, and a closed
// hi-hat on each blink, played at once (a blink cannot be predicted), pitched
// by side for a wink so each eye is its own sound. Times map from
// performance.now() to the AudioContext through getOutputTimestamp, which
// pairs a context time with the moment it leaves the speakers, so output
// latency is included. A jump when the mouth opens: the Jump button of
// app.cinevva.com/tutorials/tone-js-game-audio (its ToneDemo component),
// a quick C4–E4–G4 arpeggio on a soft sine synth.
// Tone.js is the global from vendor/tone.
//
// SPDX-License-Identifier: GPL-3.0-only

const LOOK_AHEAD_S = 0.02;
const CLOCK_EVERY_MS = 1000;
const HAT = {harmonicity: 5.1, modulationIndex: 32, resonance: 7000, octaves: 1.5,
  envelope: {attack: 0.001, decay: 0.04, release: 0.01}};
const HAT_HZ = {both: 600, left: 800, right: 450};
const HAT_DB = -12;
const HAT_GAP_S = 0.01;           // the synth takes one note at a time

export async function createSound(Tone) {
  await Tone.start();
  const context = Tone.getContext();
  context.lookAhead = LOOK_AHEAD_S;
  const raw = context.rawContext;
  const kickSynth = new Tone.MembraneSynth().toDestination();
  const hatSynth = new Tone.MetalSynth(HAT).toDestination();
  hatSynth.volume.value = HAT_DB;
  const jumpSynth = new Tone.PolySynth(Tone.Synth, {maxPolyphony: 6, oscillator: {type: 'sine'},
    envelope: {attack: 0.02, decay: 0.2, sustain: 0.3, release: 0.4}, volume: -8})
    .connect(new Tone.Gain(0.6).toDestination());        // the demo's volume slider at 60 %
  let clock = null, lastHat = 0;

  const toAudioTime = t => {
    const now = performance.now();
    if (!clock || now - clock.at > CLOCK_EVERY_MS) {
      const ts = raw.getOutputTimestamp?.();
      clock = ts?.performanceTime > 0
        ? {contextTime: ts.contextTime, performanceTime: ts.performanceTime, at: now}
        : {contextTime: raw.currentTime, performanceTime: now, at: now};
    }
    return clock.contextTime + (t - clock.performanceTime) / 1000;
  };

  return {
    // Returns true when the kick was already due (played late, now)
    kick(tPlay) {
      const now = raw.currentTime, at = toAudioTime(tPlay);
      kickSynth.triggerAttackRelease('C1', '16n', Math.max(at, now));
      return at < now;
    },
    jump() {
      const now = Tone.now();
      jumpSynth.triggerAttackRelease('C4', '16n', now, 0.25);
      jumpSynth.triggerAttackRelease('E4', '16n', now + 0.05, 0.3);
      jumpSynth.triggerAttackRelease('G4', '16n', now + 0.1, 0.35);
    },
    // eyes: 'both' | 'left' | 'right'
    hat(eyes) {
      lastHat = Math.max(Tone.now(), lastHat + HAT_GAP_S);
      hatSynth.triggerAttackRelease(HAT_HZ[eyes], 0.04, lastHat);
    },
  };
}
