// What the music does on each heartbeat. Every kick is exactly the beat
// filter's (never moved, never quantized); all else hangs from it: chords
// land on kicks, the arpeggio divides the time to the next one. Pure
// module: beats and gestures in, timed events out for sound.js.
//
// Gestures set how fast and how bright the harmony moves; the heart's trend
// tilts it too. Activity builds tension over about 12 s. When you then go
// still, it is let go: the harmony comes home, the hall opens, and bells
// rise through the chord.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp, ramp, REST} from './gestures.js';
import {Harmony} from './harmony.js';

const FAST_S = 6, SLOW_S = 50;   // the heart's trend: its last seconds against its last minute
const TREND_FULL_BPM = 5;
const SETTLE_BEATS = 10;
const TENSION_S = 12, STILL_MS = 2500;
const RELEASE_FROM = 0.38;       // tension that is worth letting go of
const BLOOM_S = 12;              // how long the hall stays open after
const TURN_MS = 400;              // between chords that answer a movement at once
const TURN_GLIDE_S = 0.35;
// The notes that answer the body's movement (the arpeggio, the gestures'
// figures) are set back from the kick, the bells and the cymbals: a slower
// attack, and a low pass at CUT times the note's pitch (cb_pluck)
export const SOFT = Object.freeze({attack: 0.03, cut: 1.8});
const LEAD_MS = 120;             // between the three notes that lead into the first kick

export class Conductor {
  constructor({random = Math.random, harmony} = {}) {
    this.random = random;
    this.harmony = harmony ?? new Harmony({random});
    this.fast = this.slow = null;
    this.settled = 0;            // sure beats so far, up to SETTLE_BEATS
    this.tension = this.bloom = this.trend = this.jitter = 0;
    this.sinceChord = Infinity;
    this.tLast = this.tStill = null;
    this.step = 0;
    this.moved = false;          // since the last release
    this.releases = 0;
    this.turnedAt = -Infinity;
  }

  // Beats per chord: 8 at rest, 2 when moving or with the hands by the head
  beatsPerChord(g) {
    const drive = Math.max(0.9 * g.motion, 0.75 * g.near, 0.45 * g.raised);
    return [8, 6, 4, 3, 2][Math.min(4, Math.floor(drive * 5.2))];
  }

  // Before the first beat: the chord the pad comes in on, at t (ms). The
  // first change comes a chord's length of beats after the first kick
  open(t, g = REST) {
    const chord = this.harmony.next({brightness: this.brightness(g), trend: 0, spread: g.spread, lean: g.lean,
      raised: g.raised, energy: 0, home: false});
    this.sinceChord = 0;
    return [{kind: 'chord', t, chord, release: false, glideS: 1.8}];
  }

  // One kick at tPlay (ms) at the filter's bpm; sure 0..1
  beat({tPlay, bpm}, sure, g = REST) {
    const period = 60000 / bpm, first = this.tLast === null, dt = first ? period / 1000 : (tPlay - this.tLast) / 1000;
    // Beat-to-beat change against the period, as gentle detuning
    if (this.tLast !== null) this.jitter += 0.2 * (clamp(Math.abs(dt * 1000 - period) / 60) - this.jitter);
    this.tLast = tPlay;
    // The filter settling on your rate is not your heart changing: the
    // trend starts once the beat has been sure for a while
    if (this.settled < SETTLE_BEATS) {
      if (sure > 0.5) this.settled++;
      this.fast = this.slow = bpm;
    }
    this.fast += (bpm - this.fast) * Math.min(1, dt / FAST_S);
    this.slow += (bpm - this.slow) * Math.min(1, dt / SLOW_S);
    // An unsure filter's rate is not a feeling
    this.trend = sure * clamp((this.fast - this.slow) / TREND_FULL_BPM, -1, 1);

    const activity = Math.max(g.motion, 0.8 * g.near, 0.7 * g.raised, 0.6 * this.trend);
    this.tension += (activity - this.tension) * Math.min(1, dt / (activity > this.tension ? TENSION_S / 2 : TENSION_S));
    this.bloom *= Math.exp(-dt / BLOOM_S);
    // Still is the body's: the heart takes longer to come down
    if (Math.max(g.motion, g.near, g.raised) > 0.18) [this.tStill, this.moved] = [null, true]; else this.tStill ??= tPlay;
    const release = this.moved && this.tension > RELEASE_FROM * 0.8 && this.tStill !== null && tPlay - this.tStill >= STILL_MS;

    const events = [{kind: 'kick', t: tPlay, bpm, sure}];
    this.sinceChord++;
    if (release) {
      this.releases++;
      this.moved = false;
      this.tension = 0;
      this.bloom = 1;
    }
    if (release || this.sinceChord >= this.beatsPerChord(g)) {
      const energy = clamp(0.6 * g.motion + 0.4 * g.near);
      const chord = this.harmony.next({brightness: this.brightness(g), trend: this.trend, spread: g.spread, lean: g.lean,
        raised: g.raised, energy, home: release});
      this.sinceChord = 0;
      events.push({kind: 'chord', t: tPlay, chord, release, glideS: release ? 2.4 : 1.8 - 1.2 * energy});
      if (release) {
        this.harmony.tones(72, 98).slice(0, 8).forEach((midi, i) =>
          events.push({kind: 'bell', t: tPlay + (i + 1) * period / 3, midi, amp: 0.1 * 0.93 ** i, pan: i % 2 ? 0.5 : -0.5}));
      }
    }
    events.push(...this.arpeggio(tPlay, period, g));
    // The first kick is led in: three notes climb the chord to it (those
    // already past when it is committed are left out by sound.js)
    if (first) {
      this.harmony.tones(67, 91).slice(0, 3).forEach((midi, i) => events.push({kind: 'pluck', t: tPlay - (3 - i) * LEAD_MS, midi,
        amp: 0.1 + 0.02 * i, pan: 0.3 * (i - 1), tone: 0.5, decay: 0.9}));
    }
    return events;
  }

  // Close to the light: hands by the head, hands up, raised eyebrows, a
  // quickening heart; a frown darkens
  brightness(g) {
    return clamp(0.7 + 0.32 * g.near + 0.12 * g.raised + 0.22 * this.trend - 0.1 * Math.max(0, g.lean) + 0.15 * this.bloom
      + 0.3 * (g.brow ?? 0));
  }

  arpeggio(tPlay, period, g) {
    const density = clamp(0.16 + 0.5 * g.motion + 0.35 * g.near + 0.3 * ramp(g.spread, 0.35, 1) + 0.2 * this.trend
      - 0.12 * Math.max(0, g.lean));
    const parts = density > 0.62 ? 4 : density > 0.36 ? 3 : 2, out = [];
    const tones = this.harmony.tones(Math.round(67 + 5 * g.raised), Math.round(79 + 9 * g.spread + 7 * g.raised));
    if (!tones.length) return out;
    // k = 0 would sit on the kick; leave the beat to the heart
    for (let k = 1; k < parts; k++) {
      if (this.random() > 0.25 + 0.75 * density) continue;
      // Up and down through the chord, sometimes skipping
      this.step += this.random() < 0.2 ? 2 : 1;
      const cycle = Math.max(1, 2 * (tones.length - 1)), at = this.step % cycle;
      const midi = tones[at < tones.length ? at : cycle - at];
      out.push({kind: 'pluck', t: tPlay + k * period / parts, midi, amp: (0.11 + 0.1 * density) * (0.75 + 0.5 * this.random()),
        pan: (0.25 + 0.6 * g.spread) * Math.sin(this.step * 1.9), tone: clamp(0.3 + 0.5 * g.motion + 0.2 * g.near),
        decay: 1.1 - 0.5 * density, ...SOFT});
    }
    return out;
  }

  // A blink's bell: the top of the chord, winks a step lower or higher
  bell(eyes) {
    const tones = this.harmony.tones(79, 96);
    if (!tones.length) return null;
    const at = {left: 0, both: Math.floor(tones.length / 2), right: tones.length - 1}[eyes];
    return {midi: tones[at], pan: {left: -0.75, both: 0, right: 0.75}[eyes], amp: 0.1125};
  }

  // A movement begins at t: the harmony answers at once. With g, the
  // gestures as they are now (gestures.js target: the smoothed values have
  // not moved yet), the chord changes now, gliding quickly; without it, or
  // less than TURN_MS after the last such chord, on the next kick instead
  // of waiting its beats out. Returns the chord event, if any
  turn(t, g) {
    if (!this.harmony.chord) return [];
    if (!g || t - this.turnedAt < TURN_MS) { this.sinceChord = Infinity; return []; }
    this.turnedAt = t;
    this.sinceChord = 0;
    const energy = clamp(0.6 * g.motion + 0.4 * g.near);
    const chord = this.harmony.next({brightness: this.brightness(g), trend: this.trend, spread: g.spread, lean: g.lean,
      raised: g.raised, energy, home: false});
    return [{kind: 'chord', t, chord, release: false, glideS: TURN_GLIDE_S}];
  }

  // The eyebrows go up: the chord turns (turn), and three quick notes climb
  // it, from t (ms)
  flash(t, g) {
    const chord = this.turn(t, g);
    return [...chord, ...this.harmony.tones(74, 98).slice(0, 3).map((midi, i) =>
      ({kind: 'pluck', t: t + 75 * i, midi, amp: 0.15 + 0.02 * i, pan: 0.35 * (i - 1), tone: 0.7, decay: 1.2}))];
  }

  // A gesture begins (gestures.js onsets): the chord turns (turn), and a
  // figure of the gesture's own from it, at once from t (ms)
  gesture(kind, t, g) {
    const chord = this.turn(t, g);
    const tones = (lo, hi) => this.harmony.tones(lo, hi);
    const pluck = (midi, i, more) => ({kind: 'pluck', t: t + 60 * i, midi, amp: 0.14, pan: 0, tone: 0.6, decay: 1, ...SOFT, ...more});
    const figure = {
      // Hands by the head: two bright notes, high
      near: () => tones(79, 96).slice(0, 2).map((m, i) => pluck(m, i, {tone: 0.85, pan: i ? 0.4 : -0.4})),
      // Hands up: four notes run to the top
      raised: () => tones(76, 100).slice(-4).map((m, i) => pluck(m, i, {amp: 0.11 + 0.015 * i, decay: 1.3})),
      // Fingers apart: the chord's low and high ends at once, far left and far right
      spread: () => { const all = tones(60, 96); return all.length ? [pluck(all[0], 0, {pan: -0.9, decay: 1.4}), pluck(all.at(-1), 0, {pan: 0.9, decay: 1.4})] : []; },
      // Leaning in: one low, warm note
      lean: () => tones(48, 62).slice(0, 1).map(m => pluck(m, 0, {amp: 0.2, tone: 0.15, decay: 1.5})),
      // Moving: three quick notes up and down the chord
      motion: () => { const all = tones(67, 88); return all.length ? [0, 2, 1].map((k, i) => pluck(all[k % all.length], i * 0.8, {tone: 0.7, decay: 0.7})) : []; },
      // A frown: two dark notes, falling
      frown: () => tones(55, 72).slice(0, 2).reverse().map((m, i) => pluck(m, i * 1.5, {tone: 0.1, decay: 1.3})),
    }[kind];
    return [...chord, ...(figure ? figure() : [])];
  }

  // Slow settings of the sounds, any time
  timbre(g) {
    const inward = Math.max(0, g.lean), slowing = Math.max(0, -this.trend), up = Math.max(0, g.brow ?? 0), frown = Math.max(0, -(g.brow ?? 0));
    return {
      t60: 4.5 + 4.5 * g.raised + 2.5 * slowing + 6 * this.bloom - 2.2 * inward,
      shimmer: 0.05 + 0.18 * g.raised + 0.13 * this.bloom + 0.1 * up,
      wet: clamp(0.38 + 0.2 * g.raised + 0.15 * this.bloom + 0.1 * slowing - 0.22 * inward),
      damp: clamp(0.5 - 0.2 * g.raised + 0.2 * inward),
      tone: clamp(0.42 + 0.3 * g.near + 0.15 * g.raised + 0.2 * this.trend + 0.25 * up - 0.25 * frown),
      near: inward,
      stereo: 0.7 + 0.7 * g.spread,
      detune: 5 + 7 * g.motion + 5 * this.jitter + 5 * frown,
      warm: clamp(0.35 + 0.3 * this.trend + 0.25 * g.near + 0.35 * frown),
    };
  }
}
