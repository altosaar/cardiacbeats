// From what happened (game.js) to what SuperCollider plays: every event
// becomes a list of OSC packets for the SynthDefs of synth/heartsling.scd. Keeps
// which band and spark has which node, and the number of voices under a
// cap. Pure module: sound.js sends what it returns.
//
// A beat's packets are stamped for the moment it lands, up to 400 ms on, by
// when a band may have gone: so they speak to the group of bands and to
// nodes that are always there, never to a band's own node.
//
// SPDX-License-Identifier: GPL-3.0-only

import {PULL_MAX} from './hands.js';
import {CHIMES, MAX_BOUNCES} from './flight.js';
import {HEART, GLOW_FROM} from './heart.js';

export const GROUP = {voices: 100, bands: 103, fx: 101, master: 102};
export const NODE = {verb: 200, master: 201, ring: 202, hum: 203, listen: 204};
export const HELD_BUS = 0;
export const MAX_VOICES = 26;      // struck sounds ringing at once; the oldest is faded out in 5 ms for a new one
const MAX_PER_CHIME = 2;           // rings of the same tube
const PAN = 0.7;
const SCALE = [76, 74, 71, 69, 67, 64];   // a spark's bounces step down E minor pentatonic
// How long each sound rings, in s (synth/heartsling.scd frees it by itself then)
const LASTS = {sl_catch: 0.15, sl_split: 0.2, sl_level: 3, sl_first: 3.1, sl_bounce: 0.36, sl_burst: 0.55, sl_run: 1.6, sl_plip: 0.13, sl_sigh: 0.73, sl_chord: 6.4};

const SNAP_LASTS = [0.36, 0.55, 1.25];   // plain, near, heartshot
const KEEP = new Set(['sl_chord', 'sl_snap', 'sl_level', 'sl_first']);

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const db = v => 10 ** (v / 20);

// The band's pitch for a pull of 0..1, as sl_band has it: E2 to E4
export const bandHz = p => 440 * 2 ** ((40 + 24 * clamp(p) ** 1.6 - 69) / 12);

// The hall for a settle level of -2 (calm, long and dark) .. 2 (quick, short and bright)
export const hall = settle => ({t60: 3 * 1.38 ** -settle, damp: clamp(0.25 - 0.09 * settle)});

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
    this.settle = 0;
    this.hall = 0;                 // the settle level the hall was last given
    this.heartX = null;            // where the heart is on the stage, for its pan
    this.bands = new Map();        // hand → {node, pull 0..1}
    this.sparks = new Map();       // spark → node
    this.ringing = [];             // {node, until, chime} oldest first
  }

  pan(x) { return PAN * clamp(2 * x / this.aspect - 1, -1, 1); }
  #vary(range) { return (2 * this.random() - 1) * range; }
  #level(amp, range = 1) { return amp * db(this.#vary(range)); }

  #held(def, args, group = GROUP.voices) {
    const node = this.next++;
    return [node, ['/s_new', def, node, 0, group, ...Object.entries(args).flat()]];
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
    this.ringing.push({node, chime, until: now + 1000 * lasts - 60, keep: KEEP.has(def)});
    out.push(packet);
    return out;
  }

  // What a beat brings, all of it for the moment it lands: the events of
  // Heart.commit
  beat(events) {
    return events.flatMap(e => {
      if (e.type === 'level') return this.#strike(e.t, 'sl_level', {level: e.to, amp: 0.1});
      const {sure} = e, T = e.T / 1000, out = [], pan = this.heartX === null ? 0 : this.pan(this.heartX);
      // Lub and dub come closer in a fast heart
      out.push(['/s_new', 'sl_heart', this.next++, 0, GROUP.voices, 'amp', this.#level((0.14 + 0.13 * sure) * (e.first ? 1.5 : 1), 0.8), 'conf', sure,
        'gap', 0.29 * Math.sqrt(T) * 2 ** this.#vary(0.06), 'pan', pan, 'tone', 2 ** this.#vary(0.07)]);
      if (e.first) out.push(...this.#strike(e.t, 'sl_first', {amp: 0.3}));
      out.push(['/n_set', GROUP.bands, 't_throb', 1, 'depth', 0.45 + 0.55 * sure]);
      out.push(['/n_set', NODE.ring, 't_zero', 1, 'rate', 1 / T, 'amp', 0.03 + 0.02 * sure]);
      if (e.streak >= GLOW_FROM) out.push(['/n_set', NODE.hum, 't_beat', 1]);
      if (e.settle !== this.hall) {
        this.hall = this.settle = e.settle;
        const {t60, damp} = hall(e.settle);
        out.push(['/n_set', NODE.verb, 't60', t60, 'damp', damp]);
      }
      return out;
    });
  }

  // What the ring's breath has left to do before the next beat, per second
  aim(rate) { return ['/n_set', NODE.ring, 'rate', rate]; }

  // No beats any more: the hall and the hum as they began
  still() {
    const {t60, damp} = hall(0);
    return [['/n_set', NODE.verb, 't60', t60, 'damp', damp], ['/n_set', NODE.hum, 'on', 0]];
  }

  // The pulse is being read: a breath that rises as the seconds fill; null: no more
  listen(fill) { return [['/n_set', NODE.listen, 'on', +(fill !== null), ...(fill === null ? [] : ['fill', fill])]]; }

  // Whether any band is held: the aim is heard, and the heart is louder
  #hands(pan = null) {
    const on = +(this.bands.size > 0);
    return [['/n_set', NODE.ring, 'held', on, ...(pan === null ? [] : ['pan', pan])], ['/c_set', HELD_BUS, on]];
  }

  // The packets for one event at `now` (ms)
  packets(e, now) {
    const pan = e.x === undefined ? 0 : this.pan(e.x), tone = 2 ** this.#vary(0.12);
    switch (e.type) {
      case 'catch': {
        const [node, band] = this.#held('sl_band', {pull: 0, speed: 0, pan, amp: 0.48}, GROUP.bands);
        this.bands.set(e.hand, {node, pull: 0});
        return [...this.#strike(now, 'sl_catch', {midi: 88 + this.#vary(0.06), amp: this.#level(0.3), pan, tone}), band, ...this.#hands(pan)];
      }
      case 'pull': {
        const b = this.bands.get(e.hand);
        if (!b) return [];
        b.pull = e.pull / PULL_MAX;
        return [['/n_set', b.node, 'pull', b.pull, 'speed', e.speed, 'strain', +e.strain, 'pan', pan]];
      }
      case 'launch': {
        const p = clamp(e.pull / PULL_MAX), from = this.#lastHz(e);
        const [node, fly] = this.#held('sl_fly', {speed: e.speed, pan, shot: e.shot, amp: 0.62});
        this.sparks.set(e.spark, node);
        return [...this.#release(e.hand, 0.015),
          ...this.#strike(now, 'sl_snap', {from, pull: p, shot: e.shot, amp: this.#level(0.37 + 0.33 * p, 0.6), pan, tone},
            {lasts: SNAP_LASTS[e.shot]}), fly,
          // The row of heartshots turns the chimes' hum on, and its end off
          ...(e.climb === GLOW_FROM || e.ended >= GLOW_FROM ? [['/n_set', NODE.hum, 'on', +(e.climb > 0)]] : [])];
      }
      case 'drop': return [...this.#release(e.hand, 0.03), ...this.#strike(now, 'sl_plip', {amp: this.#level(0.3), pan, tone})];
      case 'sigh': {
        const from = this.#lastHz(e);
        return [...this.#release(e.hand, 0.06), ...this.#strike(now, 'sl_sigh', {from, amp: 0.14 + 0.12 * e.pull / PULL_MAX, pan})];
      }
      case 'fly': {
        const node = this.sparks.get(e.spark);
        return node === undefined ? [] : [['/n_set', node, 'speed', e.speed, 'pan', pan]];
      }
      case 'bounce': return this.#strike(now, 'sl_bounce', {midi: SCALE[Math.min(e.n, MAX_BOUNCES) - 1] + (e.shot === HEART ? 12 : 0),
        amp: this.#level(0.1 + 0.34 * clamp(e.speed) ** 0.8), pan, tone});
      case 'chime': {
        // From the second heartshot in a row the reward starts a step up
        const c = CHIMES[e.index], hard = clamp(e.speed), heart = e.shot === HEART, decay = heart ? 4.5 : 3;
        const count = Math.min(5, e.count + (e.climb >= 2 ? 1 : 0));
        const out = this.#strike(now, 'sl_chime', {midi: c.midi + (heart ? 12 : 0) + this.#vary(0.04),
          amp: this.#level(0.19 + 0.23 * hard ** 0.7), pan, bright: clamp(0.15 + 0.5 * hard + 0.09 * (count - 1)), decay,
          ...reward(count, c.midi), low: clamp(-this.settle / 2), wet: heart ? 0.6 : 0.4}, {lasts: decay + 0.05, chime: e.index});
        if (e.five) out.push(['/n_set', NODE.verb, 't_bloom', 1], ...this.#strike(now, 'sl_chord', {amp: 0.3, shift: 0}));
        return out;
      }
      case 'split': {
        const [node, fly] = this.#held('sl_fly', {speed: e.speed, pan, shot: e.shot, amp: 0.62});
        this.sparks.set(e.child, node);
        return [fly, ...this.#strike(now, 'sl_split', {amp: this.#level(0.28), pan})];
      }
      case 'burst': {
        const node = this.sparks.get(e.spark), did = clamp((e.hits * 1.5 + e.bounces) / 10);
        this.sparks.delete(e.spark);
        const out = node === undefined ? [] : [['/n_set', node, 'gate', 0]];
        out.push(...this.#strike(now, 'sl_burst', {n: 6 + Math.round(4 * did), amp: this.#level(0.13 + 0.12 * did), pan, bright: 0.3 + 0.6 * did}));
        // Three chimes, or a third heartshot in a row
        const n = Math.max(e.hits, e.climb >= 3 ? 3 : 0);
        if (n >= 3) out.push(...this.#strike(now, 'sl_run', {n, amp: 0.2 + 0.03 * n, pan, shift: 0}));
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
    return b ? [['/n_set', b.node, 'rel', rel, 'gate', 0], ...this.#hands()] : [];
  }
}
