// The eight strings: their notes, where they hang (four down each side, the
// face between them), how long they ring. D major pentatonic over a low
// fifth: any order of plucks is consonant.
//
// SPDX-License-Identifier: GPL-3.0-only

const NOTES = [['D3', 50], ['A3', 57], ['D4', 62], ['E4', 64], ['F♯4', 66], ['A4', 69], ['B4', 71], ['D5', 74]];
const X = [0.05, 0.13, 0.21, 0.29, 0.71, 0.79, 0.87, 0.95];   // the outer thirds of the picture
const PAN = 0.6;
const DECAY_LOW = 4, DECAY_HIGH = 1.6;
const [LOW, HIGH] = [NOTES[0][1], NOTES.at(-1)[1]];

// x: 0..1 across the mirrored picture; decay: seconds to fall 60 dB
export const STRINGS = NOTES.map(([name, midi], i) => ({name, midi, x: X[i], pan: PAN * (2 * i / 7 - 1), side: i < 4 ? 0 : 1,
  decay: DECAY_LOW * (DECAY_HIGH / DECAY_LOW) ** ((midi - LOW) / (HIGH - LOW))}));
