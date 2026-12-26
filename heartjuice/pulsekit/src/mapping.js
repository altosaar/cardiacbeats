// From a hit, or a heartbeat, to the synth's messages. Pure but for the
// random source.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp} from './gestures.js';

export const RANGE_DB = 14;      // from the softest hit to the hardest
// Level of each drum at full velocity (linear), and seconds until it is surely silent
export const VOICE = {
  tom: {amp: 0.42, life: 0.38}, snare: {amp: 0.5, life: 0.21}, hat: {amp: 0.42, life: 0.05}, openhat: {amp: 0.4, life: 0.6},
  clap: {amp: 0.55, life: 0.23}, rim: {amp: 0.5, life: 0.066},
};
export const REWARD = {
  tom: {def: 'pocket_tom', amp: 0.3, life: 0.7}, snare: {def: 'pocket_snare', amp: 0.4, life: 0.16}, clap: {def: 'pocket_snare', amp: 0.4, life: 0.16},
  hat: {def: 'pocket_hat', amp: 0.13, life: 0.5}, openhat: {def: 'pocket_hat', amp: 0.13, life: 0.5}, rim: {def: 'pocket_hat', amp: 0.13, life: 0.5},
};
const BELL_AMP = 0.13;
const PAN_MAX = 0.35;            // of the place on the face; the head's turn adds its own, together under 0.7
export const TURN_PAN = 0.35;
const HEART_AMP = 0.29, CRASH_AMP = 0.13;
const DUB = {level: 0.5, from: 60, to: 125};     // the second thump fades out between these rates
// Round robin: the four strokes of a drum, as tints of its transient
const TINTS = [0.2, 0.7, 0.4, 0.9];

export const dbToAmp = db => 10 ** (db / 20);

export class Mapping {
  constructor(random = Math.random) {
    this.random = random;
    this.count = {};
    this.lastTune = {};
  }

  // hit: {drum, v}; x: the pad's place on the mirrored picture, 0..1;
  // pocket: in the pocket; note: the streak's bell or null
  // → [{def, life, args}], the drum first
  play({drum, v, wide = 0}, x, {pocket = false, note = null} = {}) {
    const r = () => 2 * this.random() - 1, n = this.count[drum] = (this.count[drum] ?? -1) + 1;
    // ±1.5 %, and never close to the last one
    let tune = 1 + 0.015 * r();
    if (Math.abs(tune - (this.lastTune[drum] ?? 0)) < 0.002) tune += tune > 1 ? -0.006 : 0.006;
    this.lastTune[drum] = tune;
    const level = dbToAmp(RANGE_DB * (clamp(v) - 1) + 0.5 * r());
    const pan = clamp(PAN_MAX * (2 * x - 1) * 2, -PAN_MAX, PAN_MAX) + 0.03 * r();
    const args = {amp: VOICE[drum].amp * level, pan: drum === 'tom' ? 0.4 * pan : pan, tune, color: clamp(TINTS[n % 4] + 0.1 * r()), vel: clamp(v)};
    // The hands of a clap: 9 ms apart, each a millisecond or so off
    if (drum === 'clap') Object.assign(args, {f1: 0.009 + 0.0015 * r(), f2: 0.018 + 0.0015 * r(), f3: 0.027 + 0.0015 * r()});
    if (drum === 'tom') args.wide = clamp(wide);
    const out = [{def: drum, life: VOICE[drum].life, args}];
    if (pocket) {
      const w = REWARD[drum];
      out.push({def: w.def, life: w.life, args: {amp: w.amp * (0.5 + 0.5 * level), pan: args.pan, tune}});
    }
    if (note !== null) out.push({def: 'bell', life: 0.6, args: {midi: note, amp: BELL_AMP * (1 + 0.1 * r()), pan: 0.6 * pan}});
    return out;
  }

  // A heartbeat: {bpm, sure} → the kick's arguments. No two alike
  heart({bpm, sure}) {
    const r = () => 2 * this.random() - 1, beat = 60 / bpm, n = this.count.heart = (this.count.heart ?? -1) + 1;
    return {amp: HEART_AMP * dbToAmp(0.5 * r()), conf: clamp(sure), gap: beat * (0.3 + 0.012 * r()),
      dub: DUB.level * clamp((DUB.to - bpm) / (DUB.to - DUB.from)) * dbToAmp(r()), tune: 1 + 0.01 * r(),
      color: clamp(TINTS[n % 4] + 0.1 * r()), tail: 0.5 + 0.06 * r()};
  }

  crash(level = 1) { return {amp: CRASH_AMP * level, pan: 0.3 * (2 * this.random() - 1), tune: 1 + 0.02 * (2 * this.random() - 1)}; }
}
