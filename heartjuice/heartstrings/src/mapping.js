// From what a hand or the heart did to what the synth plays. Pure, but for
// the chance it is given: no two plucks, and no two heartbeats, are the same.
//
// SPDX-License-Identifier: GPL-3.0-only

import {STRINGS} from './strings.js';

const PLUCK_AMP = 0.23, SNAP_DB = 3, HEART_DB = 1.5;
const POS_END = 0.05;            // plucked this near an end (a part of the string's length) at its very top or foot
const LIFT = [0, 7, 12];         // a second bloom is a fifth up, a third an octave
const PENTATONIC = [2, 4, 6, 9, 11];   // D E F♯ A B
const SPARK_TOP = 98;
const KNOCK_AMP = 0.2, KNOCK_UNDER = 0.5;   // alone; under a pluck

const spread = (random, by) => by * (2 * random() - 1);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const db = x => 10 ** (x / 20);

// Where along the string: 0 (top) to 1, as the distance from the nearer end
export const pluckPosition = y => POS_END + (0.5 - POS_END) * (1 - Math.abs(2 * clamp(y) - 1));

function string(i, vel, pos, random, more) {
  const s = STRINGS[i];
  return {midi: s.midi + spread(random, 0.03), vel, pos: pos * (1 + spread(random, 0.04)), pan: s.pan + spread(random, 0.05),
    amp: PLUCK_AMP * db(spread(random, 0.7)), decay: s.decay, cents: 4 + spread(random, 1), colour: 1 + spread(random, 0.12), ...more};
}

// A finger's pluck
export function pluck({string: i, vel, y, snap = 0}, random = Math.random) {
  const p = string(i, vel, pluckPosition(y), random, {snap, who: 0});
  return {...p, amp: p.amp * db(SNAP_DB * snap)};
}

// The heart's: harder and brighter as the rate climbs above the person's
// rest, rounder below it; soft and near the string's middle when unsure
export function heartPluck({string: i, sure, effort}, random = Math.random) {
  // A little louder than a finger's, which comes when it likes
  const p = string(i, clamp((0.62 + 0.26 * effort) * (0.55 + 0.45 * sure), 0.15, 0.95), 0.5 - 0.3 * sure, random,
    {colour: (1 + spread(random, 0.1)) * 2 ** (0.5 * effort), snap: 0, who: 1});
  return {...p, amp: p.amp * db(HEART_DB)};
}
// Half a beat later, an octave up, for a string held in a pinch
export function echo(beat, random = Math.random) {
  const p = heartPluck(beat, random);
  return {...p, midi: p.midi + 12, vel: 0.75 * p.vel, amp: 0.7 * p.amp, decay: 0.7 * p.decay, pan: 0.6 * p.pan};
}

// The heartbeat itself, on the harp's body. D2, or what is near it: in tune with everything
export function knock({string: i, sure, effort, first}, random = Math.random) {
  return {hz: 73.42 * (1 + spread(random, 0.012)), sure, effort, amp: KNOCK_AMP * (i === null ? 1 : KNOCK_UNDER) * (first ? 1.3 : 1) * db(spread(random, 1)),
    colour: 1 + spread(random, 0.2), second: 0.3 + spread(random, 0.07), gap: 0.15 + spread(random, 0.008)};
}

export const hover = i => ({midi: STRINGS[i].midi, pan: STRINGS[i].pan});

// A string drawn aside, in palm widths either way: how far, 0..1
export const pullAmount = pull => Math.min(1, Math.abs(pull) / 1.5);

export const thud = (x, random = Math.random) => ({amp: 0.36, pan: 0.6 * (2 * x - 1), colour: 1 + spread(random, 0.15)});

// The five sparks go up the scale from a fifth above the highest string's octave
export function bloom({strings, level}, random = Math.random) {
  const notes = strings.length ? strings : [0, 1, 2], lift = LIFT[level];
  const out = {count: notes.length, dir: random() < 0.5 ? -1 : 1, amp: 0.24 * (1 + 0.12 * level), bright: 0.4 + 0.3 * level};
  notes.forEach((s, k) => { out[`n${k}`] = STRINGS[s].midi + 12 + lift + spread(random, 0.03); });
  let midi = Math.min(SPARK_TOP - 10, Math.max(...notes.map(s => STRINGS[s].midi)) + 7 + lift);
  for (let k = 0; k < 5; midi++) if (PENTATONIC.includes(midi % 12)) out[`s${k++}`] = midi;
  return out;
}
