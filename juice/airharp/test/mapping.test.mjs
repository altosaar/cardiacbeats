import test from 'node:test';
import assert from 'node:assert/strict';
import * as mapping from '../src/mapping.js';
import {STRINGS} from '../src/strings.js';
import {OneEuro} from '../src/euro.js';
import {seeded, gauss} from './hands.js';

test('plucks: the string sets pitch, pan and decay; the height sets the place', () => {
  const p = mapping.pluck({string: 1, vel: 0.7, y: 0.5}, () => 0.5);
  assert.equal(p.midi, 57);
  assert.equal(p.vel, 0.7);
  assert.equal(p.pos, 0.5);
  assert.ok(Math.abs(p.pan - STRINGS[1].pan) < 1e-9);
  assert.ok(mapping.pluckPosition(0) < 0.06 && mapping.pluckPosition(1) < 0.06);
  assert.ok(mapping.pluckPosition(0.2) < mapping.pluckPosition(0.4));
});

test('no two plucks are the same, and none is far off', () => {
  const r = seeded(3), hits = Array.from({length: 50}, () => mapping.pluck({string: 3, vel: 0.5, y: 0.3}, r));
  assert.equal(new Set(hits.map(p => p.midi)).size, 50);
  assert.ok(hits.every(p => Math.abs(p.midi - 64) <= 0.031 && Math.abs(20 * Math.log10(p.amp / 0.23)) <= 0.71));
});

test('blooms: swept notes an octave up, then a fifth, then an octave more; sparks climb the scale', () => {
  const root = level => mapping.bloom({strings: [2, 3, 4, 5, 6], level, dir: 1}, () => 0.5);
  assert.deepEqual([0, 1, 2].map(l => root(l).n0), [74, 81, 86]);
  for (const l of [0, 1, 2]) {
    const b = root(l), sparks = [0, 1, 2, 3, 4].map(k => b[`s${k}`]);
    assert.ok(sparks.every((m, k) => [2, 4, 6, 9, 11].includes(m % 12) && (!k || m > sparks[k - 1])), `${sparks}`);
    assert.equal(b.count, 5);
  }
});

test('One Euro: steady when still, close behind when moving', () => {
  const r = seeded(9), f = new OneEuro(1.5, 5);
  let worst = 0;
  for (let k = 0; k < 300; k++) { const x = f.push(k * 33, 0.05 * gauss(r)); if (k > 30) worst = Math.max(worst, Math.abs(x)); }
  assert.ok(worst < 0.12, `${worst}`);
  const g = new OneEuro(1.5, 5);
  let lag;
  for (let k = 0; k < 30; k++) lag = k * 0.2 - g.push(k * 33, k * 0.2);    // 6 palm widths a second
  assert.ok(lag < 0.1, `${lag}`);
});
