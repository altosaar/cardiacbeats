// From what a hand did (harp.js) to what the synth plays. Pure, but for
// the chance it is given: no two plucks are the same.
//
// SPDX-License-Identifier: GPL-3.0-only

import {STRINGS} from './strings.js';

const PLUCK_AMP = 0.23, SNAP_DB = 3;
const POS_END = 0.05;            // plucked this near an end (a part of the string's length) at its very top or foot
const LIFT = [0, 7, 12];         // a second bloom is a fifth up, a third an octave
const PENTATONIC = [2, 4, 6, 9, 11];   // D E F♯ A B
const SPARK_TOP = 98;

const spread = (random, by) => by * (2 * random() - 1);

// Where along the string: 0 (top) to 1, as the distance from the nearer end
export const pluckPosition = y => POS_END + (0.5 - POS_END) * (1 - Math.abs(2 * Math.min(1, Math.max(0, y)) - 1));

export function pluck({string, vel, y, snap = 0}, random = Math.random) {
  const s = STRINGS[string];
  return {midi: s.midi + spread(random, 0.03), vel, pos: pluckPosition(y) * (1 + spread(random, 0.04)),
    pan: s.pan + spread(random, 0.05), amp: PLUCK_AMP * 10 ** ((spread(random, 0.7) + SNAP_DB * snap) / 20), decay: s.decay,
    cents: 4 + spread(random, 1), colour: 1 + spread(random, 0.12), snap};
}

export const hover = i => ({midi: STRINGS[i].midi, pan: STRINGS[i].pan});

// A string drawn aside, in palm widths either way: how far, 0..1
export const pullAmount = pull => Math.min(1, Math.abs(pull) / 1.5);

export function damp({strings}, random = Math.random) {
  return {amp: 0.3 + 0.03 * strings.length, pan: strings.reduce((a, i) => a + STRINGS[i].pan, 0) / strings.length,
    colour: 1 + spread(random, 0.15)};
}

// The five sparks go up the scale from a fifth above the highest swept string's octave
export function bloom({strings, level, dir}, random = Math.random) {
  const lift = LIFT[level], out = {count: strings.length, dir, amp: 0.28 * (1 + 0.12 * level), bright: 0.4 + 0.3 * level};
  strings.forEach((s, k) => { out[`n${k}`] = STRINGS[s].midi + 12 + lift + spread(random, 0.03); });
  let midi = Math.min(SPARK_TOP - 10, Math.max(...strings.map(s => STRINGS[s].midi)) + 7 + lift);
  for (let k = 0; k < 5; midi++) if (PENTATONIC.includes(midi % 12)) out[`s${k++}`] = midi;
  return out;
}
