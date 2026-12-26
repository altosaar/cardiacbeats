// The eight strings: their notes, where they hang, how long they ring.
// D major pentatonic over a low fifth: any order of plucks is consonant.
//
// SPDX-License-Identifier: GPL-3.0-only

const FROM = 0.08, TO = 0.92;    // the middle 84 % of the picture
const PAN = 0.6;
const DECAY_LOW = 4, DECAY_HIGH = 1.6;

const NOTES = [['D3', 50], ['A3', 57], ['D4', 62], ['E4', 64], ['F♯4', 66], ['A4', 69], ['B4', 71], ['D5', 74]];
const [LOW, HIGH] = [NOTES[0][1], NOTES.at(-1)[1]];

// x: 0..1 across the mirrored picture; decay: seconds to fall 60 dB
export const STRINGS = NOTES.map(([name, midi], i) => {
  const u = i / (NOTES.length - 1);
  return {name, midi, x: FROM + (TO - FROM) * u, pan: PAN * (2 * u - 1),
    decay: DECAY_LOW * (DECAY_HIGH / DECAY_LOW) ** ((midi - LOW) / (HIGH - LOW))};
});
