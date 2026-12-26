// From the singer's state and events (gestures.js) to messages for the
// synth engine. Pure module; sound.js only sends what it returns.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp, mix} from './filters.js';

export const GROUP = {voices: 100, hall: 102, master: 103};
export const NODE = {voices: [200, 201, 202], drone: 205, hall: 211, master: 212};
const FIRST_ID = 1000;
export const MAX_SHOTS = 12;

// C major pentatonic from C4: the ladder's seven rungs, and on upwards for
// the choir and the bells
const DEGREES = [0, 2, 4, 7, 9];
export const note = i => 60 + 12 * Math.floor(i / 5) + DEGREES[((i % 5) + 5) % 5];
// A singer's note: its own, the next but one, the next but three
export const VOICE_UP = [0, 2, 4];

// The three singers: the person's voice in the middle, the choir softer, to
// either side, a few cents off, slower to swell in and to glide
export const SINGERS = [
  {amp: 0.64, detune: 0, pan: 0, rate: 5.5, attack: 0.03, glide: 0.06, wet: 0.45, probe: 60},
  {amp: 0.35, detune: -6, pan: -0.55, rate: 5.2, attack: 0.15, glide: 0.07, wet: 0.6, probe: 61},
  {amp: 0.3, detune: 7, pan: 0.55, rate: 5.8, attack: 0.18, glide: 0.08, wet: 0.6, probe: 62},
];
const RELEASE = {shut: 0.12, lost: 0.4};
const HALL = {rest: ['t60', 4, 'shimmer', 0], bloom: ['t60', 7.5, 'shimmer', 0.14]};
// How long each one-shot surely lives (s): only these can be cut short
const LIFE = {aa_onset: 0.07, aa_close: 0.07, aa_breath: 0.3, aa_tick: 0.06, aa_bell: 2.3};
const BELL_TOP = 17;             // no bell above E7

export class Mapper {
  constructor({random = Math.random} = {}) {
    this.random = random;
    this.id = FIRST_ID;
    this.shots = [];             // [node, ends at (ms)] of the one-shots alive
    this.bloom = null;
    this.sent = {};              // the voices' controls, as last sent
    this.home = false;
  }

  // The nodes that live for the session
  setup() {
    return [
      ...Object.values(GROUP).map(id => ['/g_new', id, 1, 0]),
      ['/s_new', 'aa_master', NODE.master, 0, GROUP.master],
      ['/s_new', 'aa_hall', NODE.hall, 0, GROUP.hall, ...HALL.rest],
      ['/s_new', 'aa_drone', NODE.drone, 0, GROUP.voices],
      ...SINGERS.map((s, i) => ['/s_new', 'aa_voice', NODE.voices[i], 0, GROUP.voices, 'midi', note(2 + VOICE_UP[i]), ...Object.entries(s).flat()]),
    ];
  }

  // v, give or take d
  near(v, d) { return v + d * (2 * this.random() - 1); }

  // A level in dB from the usual, and never the same twice
  level(amp, db = 0) { return amp * 10 ** (this.near(db, 0.8) / 20); }

  shot(out, now, name, args) {
    this.shots = this.shots.filter(([, end]) => end > now);
    if (this.shots.length >= MAX_SHOTS) out.push(['/n_set', this.shots.shift()[0], 'cut', 1]);
    const id = this.id++;
    this.shots.push([id, now + 1000 * LIFE[name]]);
    out.push(['/s_new', name, id, 0, GROUP.voices, ...Object.entries(args).flat()]);
  }

  // One frame: events first, so that a transient does not wait
  frame(state, events, now) {
    const out = [], midi = note(state.rung), cents = c => this.near(0, c / 100);
    // The first face brings the drone, even one that was there before the sound
    if (state.seen && !this.home) {
      this.home = true;
      out.push(['/n_set', NODE.drone, 'gate', 1]);
    }
    for (const e of events) {
      if (e.type === 'open') {
        this.shot(out, now, 'aa_onset', {midi: midi + cents(5), vowel: state.vowel, pan: this.near(state.pan, 0.05),
          amp: this.level(0.55, mix(-14, 0, e.velocity)), air: this.near(mix(2600, 4200, e.velocity), 400)});
      } else if (e.type === 'step') {
        this.shot(out, now, 'aa_tick', {midi: note(e.to) + 12 + cents(6), pan: this.near(0.35, 0.08), amp: this.level(0.013), bright: this.near(0.6, 0.3)});
      } else if (e.type === 'choir' && e.on) {
        for (const i of [1, 2]) this.shot(out, now, 'aa_breath', {midi: note(state.rung + VOICE_UP[i]), vowel: state.vowel, pan: SINGERS[i].pan, amp: this.level(0.17)});
      } else if (e.type === 'bloom') {
        this.bloom = this.id++;
        out.push(['/s_new', 'aa_bloom', this.bloom, 0, GROUP.voices, 'midi', midi, 'pan', state.pan, 'amp', 0.1], ['/n_set', NODE.hall, ...HALL.bloom]);
      } else if (e.type === 'bell') {
        // Up the scale from an octave over the note; at the top, round its last three
        const i = state.rung + 5 + e.n;
        this.shot(out, now, 'aa_bell', {midi: note(i <= BELL_TOP ? i : BELL_TOP - 2 + (i - BELL_TOP - 1) % 3) + cents(4),
          pan: (e.n % 2 ? 1 : -1) * this.near(0.4, 0.15), amp: this.level(0.075)});
      } else if (e.type === 'wilt' && this.bloom) {
        out.push(['/n_set', this.bloom, 'gate', 0], ['/n_set', NODE.hall, ...HALL.rest]);
        this.bloom = null;
      } else if (e.type === 'close') {
        if (!e.lost) this.shot(out, now, 'aa_close', {midi, pan: state.pan, amp: this.level(0.3)});
        out.push(['/n_set', GROUP.voices, 'release', e.lost ? RELEASE.lost : RELEASE.shut]);
      }
    }
    SINGERS.forEach((s, i) => {
      const want = {
        midi: note(state.rung + VOICE_UP[i]),
        sing: Number(state.singing && (i === 0 || state.choir)),
        pan: clamp(s.pan + state.pan * (i ? 0.4 : 1), -0.7, 0.7),
        vib: state.vib,
      };
      // Let go, the voice keeps the mouth it had: it fades, it does not morph
      if (state.singing) Object.assign(want, {open: state.open, vowel: state.vowel});
      const had = this.sent[i] ??= {}, changed = Object.entries(want).filter(([k, v]) => !(Math.abs(v - had[k]) < 1e-3));
      if (!changed.length) return;
      Object.assign(had, Object.fromEntries(changed));
      out.push(['/n_set', NODE.voices[i], ...changed.flat()]);
    });
    return out;
  }
}
