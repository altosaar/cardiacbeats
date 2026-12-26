// From what happened (game.js) to what SuperCollider plays: every event
// becomes a list of OSC packets for the SynthDefs of synth/twang.scd. Keeps
// which band and spark has which node, and the number of voices under a
// cap. Pure module: sound.js sends what it returns.
//
// SPDX-License-Identifier: GPL-3.0-only

import {PULL_MAX} from './hands.js';
import {CHIMES, MAX_BOUNCES} from './flight.js';

export const GROUP = {voices: 100, fx: 101, master: 102};
export const NODE = {verb: 200, master: 201};
export const MAX_VOICES = 26;      // struck sounds ringing at once; the oldest is faded out in 5 ms for a new one
const MAX_PER_CHIME = 2;           // rings of the same tube
const PAN = 0.7;
const SCALE = [76, 74, 71, 69, 67, 64];   // a spark's bounces step down E minor pentatonic
// How long each sound rings, in s (synth/twang.scd frees it by itself then)
const LASTS = {tw_catch: 0.15, tw_snap: 0.32, tw_bounce: 0.36, tw_burst: 0.55, tw_run: 1.6, tw_plip: 0.13, tw_sigh: 0.73, tw_chord: 6.4};

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const db = v => 10 ** (v / 20);

// The band's pitch for a pull of 0..1, as tw_band has it: E2 to E4
export const bandHz = p => 440 * 2 ** ((40 + 24 * clamp(p) ** 1.6 - 69) / 12);

// What a spark's nth chime adds. A fifth over B4 is F sharp, outside the
// scale: that tube adds a fourth, E
export function reward(count, midi) {
  return {added: +(count >= 2), octave: +(count >= 3), top: +(count >= 4), crown: +(count >= 5),
    addedRatio: midi % 12 === 11 ? 4 / 3 : 3 / 2};
}

export class Mapping {
  constructor({random = Math.random, aspect = 16 / 9} = {}) {
    Object.assign(this, {random, aspect});
    this.next = 1000;
    this.bands = new Map();        // hand → {node, pull 0..1}
    this.sparks = new Map();       // spark → node
    this.ringing = [];             // {node, until, chime} oldest first
  }

  pan(x) { return PAN * clamp(2 * x / this.aspect - 1, -1, 1); }
  #vary(range) { return (2 * this.random() - 1) * range; }
  #level(amp, range = 1) { return amp * db(this.#vary(range)); }

  #held(def, args) {
    const node = this.next++;
    return [node, ['/s_new', def, node, 0, GROUP.voices, ...Object.entries(args).flat()]];
  }

  // A struck sound, and if there are too many the end of the oldest
  #strike(now, def, args, {lasts = LASTS[def], chime = null} = {}) {
    const [node, packet] = this.#held(def, args), out = [];
    this.ringing = this.ringing.filter(v => v.until > now);
    const steal = v => { this.ringing.splice(this.ringing.indexOf(v), 1); out.push(['/n_set', v.node, 'gate', 0]); };
    const same = this.ringing.filter(v => chime !== null && v.chime === chime);
    if (same.length >= MAX_PER_CHIME) steal(same[0]);
    // The chord and the snap go last
    while (this.ringing.length >= MAX_VOICES) steal(this.ringing.find(v => !v.keep) ?? this.ringing[0]);
    // A little early, so that a node about to free itself is never spoken to
    this.ringing.push({node, chime, until: now + 1000 * lasts - 60, keep: def === 'tw_chord' || def === 'tw_snap'});
    out.push(packet);
    return out;
  }

  // The packets for one event at `now` (ms)
  packets(e, now) {
    const pan = e.x === undefined ? 0 : this.pan(e.x), tone = 2 ** this.#vary(0.12);
    switch (e.type) {
      case 'catch': {
        const [node, band] = this.#held('tw_band', {pull: 0, speed: 0, pan, amp: 0.48});
        this.bands.set(e.hand, {node, pull: 0});
        return [...this.#strike(now, 'tw_catch', {midi: 88 + this.#vary(0.06), amp: this.#level(0.3), pan, tone}), band];
      }
      case 'pull': {
        const b = this.bands.get(e.hand);
        if (!b) return [];
        b.pull = e.pull / PULL_MAX;
        return [['/n_set', b.node, 'pull', b.pull, 'speed', e.speed, 'strain', +e.strain, 'charge', +e.charged, 'pan', pan]];
      }
      case 'charged': return this.#strike(now, 'tw_catch', {midi: 100, amp: 0.42, pan, tone: 1.3});
      case 'launch': {
        const p = clamp(e.pull / PULL_MAX), from = this.#lastHz(e);
        const [node, fly] = this.#held('tw_fly', {speed: e.speed, pan, charge: +e.charged, amp: 0.62});
        this.sparks.set(e.spark, node);
        return [...this.#release(e.hand, 0.015),
          ...this.#strike(now, 'tw_snap', {from, pull: p, charge: +e.charged, amp: this.#level(0.37 + 0.33 * p, 0.6), pan, tone}), fly];
      }
      case 'drop': return [...this.#release(e.hand, 0.03), ...this.#strike(now, 'tw_plip', {amp: this.#level(0.3), pan, tone})];
      case 'sigh': {
        const from = this.#lastHz(e);
        return [...this.#release(e.hand, 0.06), ...this.#strike(now, 'tw_sigh', {from, amp: 0.14 + 0.12 * e.pull / PULL_MAX, pan})];
      }
      case 'fly': {
        const node = this.sparks.get(e.spark);
        return node === undefined ? [] : [['/n_set', node, 'speed', e.speed, 'pan', pan]];
      }
      case 'bounce': return this.#strike(now, 'tw_bounce', {midi: SCALE[Math.min(e.n, MAX_BOUNCES) - 1] + (e.charged ? 12 : 0),
        amp: this.#level(0.1 + 0.34 * clamp(e.speed) ** 0.8), pan, tone});
      case 'chime': {
        const c = CHIMES[e.index], hard = clamp(e.speed), decay = e.charged ? 4.5 : 3;
        const out = this.#strike(now, 'tw_chime', {midi: c.midi + (e.charged ? 12 : 0) + this.#vary(0.04),
          amp: this.#level(0.19 + 0.23 * hard ** 0.7), pan, bright: clamp(0.15 + 0.5 * hard + 0.09 * (e.count - 1)), decay,
          ...reward(e.count, c.midi), wet: e.charged ? 0.6 : 0.4}, {lasts: decay + 0.05, chime: e.index});
        if (e.five) out.push(['/n_set', NODE.verb, 't_bloom', 1], ...this.#strike(now, 'tw_chord', {amp: 0.3, shift: 0}));
        return out;
      }
      case 'burst': {
        const node = this.sparks.get(e.spark), did = clamp((e.hits * 1.5 + e.bounces) / 10);
        this.sparks.delete(e.spark);
        const out = node === undefined ? [] : [['/n_set', node, 'gate', 0]];
        out.push(...this.#strike(now, 'tw_burst', {n: 6 + Math.round(4 * did), amp: this.#level(0.13 + 0.12 * did), pan, bright: 0.3 + 0.6 * did}));
        if (e.hits >= 3) out.push(...this.#strike(now, 'tw_run', {n: e.hits, amp: 0.2 + 0.03 * e.hits, pan, shift: 0}));
        return out;
      }
      default: return [];
    }
  }

  // The pitch the band was last told to have
  #lastHz(e) { return bandHz(this.bands.get(e.hand)?.pull ?? e.pull / PULL_MAX); }

  #release(hand, rel) {
    const b = this.bands.get(hand);
    this.bands.delete(hand);
    return b ? [['/n_set', b.node, 'rel', rel, 'gate', 0]] : [];
  }
}
