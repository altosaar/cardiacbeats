// The melody a person has written by pointing: which strings are chosen, in
// which order, and which of them the heart plucks next. Pure module.
//
//   pluck(t, i)       a finger went through string i: chosen, or let go
//   sweep(t, strings) several at once
//   clear()           all let go
//   double(i, yes)    held in a pinch: plucked twice each turn
//   beat()            the heart beats: what it plucks
//
// The first three return {took: [], let: []}, the strings that joined and
// left.
//
// SPDX-License-Identifier: GPL-3.0-only

// A finger that goes through a string comes back through it: that stroke
// sounds, but does not undo the choice
export const CALM_MS = 700;
const SWEEP_MS = 1500;           // a sweep looks this far back for what was chosen before it
const REWARD_LENGTH = 4;         // a sequence this long played through twice unchanged blooms, and every two passes after

export class Sequence {
  constructor() {
    this.order = [];
    this.last = -1;              // place in the order of the string plucked last; the next one follows it
    this.doubled = new Set();
    this.changed = new Map();    // string: when it was last chosen or let go
    this.log = [];               // {t, string, was}: whether each string was chosen as a finger reached it
    this.fresh();
  }

  // The sequence is another: the reward starts over
  fresh() { [this.passes, this.whole] = [0, false]; }

  has(i) { return this.order.includes(i); }

  // The string of the next beat, or null
  get next() { return this.order.length ? this.order[this.last + 1 < this.order.length ? this.last + 1 : 0] : null; }

  pluck(t, i) {
    const was = this.has(i);
    this.log = this.log.filter(e => t - e.t < SWEEP_MS);
    // Nor do the other fingers of a hand that goes over it slowly
    if (t - (this.changed.get(i) ?? -Infinity) < CALM_MS) return {took: [], let: []};
    this.log.push({t, string: i, was});
    this.changed.set(i, t);
    return this.set(was ? this.order.filter(s => s !== i) : [...this.order, i]);
  }

  // All of the strings chosen, in the order swept; or all let go, if every
  // one was chosen when the sweep came to it. Each of its plucks has been
  // told already, so this only puts right what they did one by one
  sweep(t, strings) {
    const was = strings.map(s => this.log.findLast(e => e.string === s && t - e.t < SWEEP_MS)?.was ?? this.has(s));
    const rest = this.order.filter(s => !strings.includes(s));
    for (const s of strings) this.changed.set(s, t);
    return this.set(was.every(Boolean) ? rest : [...rest, ...strings]);
  }

  clear() { return this.set([]); }

  set(order) {
    const old = this.order, played = old.slice(0, this.last + 1);
    if (order.length === old.length && order.every((s, k) => s === old[k])) return {took: [], let: []};
    // Whoever is left of those already played stays played: the turn goes on from there
    let last = -1;
    while (played.includes(order[last + 1])) last++;
    this.order = order;
    this.last = last;
    this.fresh();
    for (const s of this.doubled) if (!order.includes(s)) this.doubled.delete(s);
    return {took: order.filter(s => !old.includes(s)), let: old.filter(s => !order.includes(s))};
  }

  double(i, yes) { if (yes && this.has(i)) this.doubled.add(i); else this.doubled.delete(i); }

  // One heartbeat: {string or null, double, bloom: 0..2 or null}
  beat() {
    if (!this.order.length) return {string: null, double: false, bloom: null};
    const at = this.last + 1 < this.order.length ? this.last + 1 : 0;
    let bloom = null;
    if (at === 0) {
      if (this.whole) this.passes++;
      this.whole = true;
      if (this.order.length >= REWARD_LENGTH && this.passes && this.passes % 2 === 0) bloom = Math.min(2, this.passes / 2 - 1);
    }
    this.last = at;
    return {string: this.order[at], double: this.doubled.has(this.order[at]), bloom};
  }
}
