// node --test test/*.test.mjs
//
// The pulse map on a synthetic crop, pinches from a closing gap, and the
// calibration they feed.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PulseMap, renderPulseMap} from '../src/pulsemap.js';
import {PinchDetector, pinchGap, fingerSpread} from '../src/pinch.js';
import {Calibration, MAX_OFFSET_MS} from '../src/taps.js';
import {Pipeline} from '../src/pipeline.js';
import {BoxFilter} from '../src/roi.js';
import {rng} from './sim.js';

const SIZE = 36;
// A crop whose left half is skin with a 72 BPM pulse (0.5 % in green, in
// the colour ratios of blood) and whose right half is not; noise on both
function crops(seconds, {pulse = 0.005, noise = 0.001, seed = 1} = {}) {
  const randn = rng(seed), out = [];
  for (let k = 0; k < seconds * 30; k++) {
    const t = 1000 + k * 1000 / 30, v = Math.sin(2 * Math.PI * 1.2 * t / 1000);
    const crop = new Float32Array(SIZE * SIZE * 3);
    for (let c = 0; c < SIZE * SIZE; c++) {
      const skin = c % SIZE < SIZE / 2;
      [0.33, 0.77, 0.53].forEach((w, j) => {
        crop[3 * c + j] = [0.6, 0.45, 0.4][j] * (1 - (skin ? pulse * w / 0.77 * v : 0)) + noise * randn();
      });
    }
    out.push({t, v, crop});
  }
  return out;
}

test('pulse map: skin that pulses carries the weight, and reddens at each beat', () => {
  const map = new PulseMap(SIZE);
  let atCrest = 0, atTrough = 0, n = 0;
  for (const {t, v, crop} of crops(12)) {
    const tint = map.push(t, crop);
    if (t < 9000 || Math.abs(v) < 0.9) continue;
    // Skin cells only: the mean tint with blood at its most (v = 1) and least
    let sum = 0;
    for (let c = 0; c < SIZE * SIZE; c++) if (c % SIZE < SIZE / 2) sum += tint[c];
    if (v > 0) atCrest += sum; else atTrough += sum;
    n++;
  }
  const mean = side => {
    let sum = 0;
    for (let c = 0; c < SIZE * SIZE; c++) if ((c % SIZE < SIZE / 2) === side) sum += map.weights[c];
    return sum / (SIZE * SIZE / 2);
  };
  assert.ok(Math.abs(mean(true) - 2) < 0.2, `skin weight ${mean(true)}`);
  assert.ok(Math.abs(mean(false)) < 0.2, `other weight ${mean(false)}`);
  // The tint falls slowly (0.2 s), so some is left at the trough
  assert.ok(n > 20 && atCrest > 3 * atTrough, `tint with blood ${atCrest}, without ${atTrough}`);
  // Frame to frame the tint moves smoothly: no cell jumps by more than a third
  const again = new PulseMap(SIZE);
  let jump = 0, before = new Float32Array(SIZE * SIZE);
  for (const {t, crop} of crops(10, {noise: 0.004, seed: 2})) {
    const tint = again.push(t, crop);
    if (t > 6000) for (let c = 0; c < tint.length; c++) jump = Math.max(jump, Math.abs(tint[c] - before[c]));
    before = Float32Array.from(tint);
  }
  assert.ok(jump < 0.34, `largest jump ${jump}`);
});

test('pulse map: starts over after a gap; the picture is grey where the tint is 0', () => {
  const map = new PulseMap(SIZE), frames = crops(4);
  for (const {t, crop} of frames) map.push(t, crop);
  const tint = map.push(frames.at(-1).t + 500, frames[0].crop);
  assert.ok(tint.every(v => v === 0));
  const rgba = renderPulseMap(frames[0].crop, tint);
  assert.ok(rgba[0] === rgba[1] && rgba[1] === rgba[2] && rgba[3] === 255);
  tint[0] = 1;
  assert.deepEqual([...renderPulseMap(frames[0].crop, tint).subarray(0, 4)], [255, 0, 0, 255]);
});

test('pinch: timed where the gap closes, between frames; a closed hand never pinches', () => {
  const d = new PinchDetector(), found = [];
  // The gap closes linearly from 1 to 0.1 over 120 ms, six times, 800 ms apart
  const gap = t => { const u = (t - 300) % 800; return t < 300 || u > 400 ? 1 : Math.max(0.1, 1 - 0.9 * u / 120); };
  for (let t = 0; t < 5000; t += 1000 / 30) { const at = d.push(t, gap(t)); if (at !== null) found.push(at); }
  assert.equal(found.length, 6);
  // The gap is at 0.35 after 86.7 ms
  for (const [k, at] of found.entries()) assert.ok(Math.abs(at - (300 + k * 800 + 86.7)) < 8, `${at}`);
  const closed = new PinchDetector();
  for (let t = 0; t < 2000; t += 33) assert.equal(closed.push(t, 0.2), null);
  // In sight again after a second away: open must be seen again first
  for (const [t, g] of [[0, 1], [33, 0.6], [1500, 0.2]]) assert.equal(d.push(10000 + t, g), null);
});

test('pinch gap: in palm sizes, whatever the frame shape', () => {
  const lm = Array.from({length: 21}, () => ({x: 0.5, y: 0.5}));
  lm[0] = {x: 0.5, y: 0.7}; lm[9] = {x: 0.5, y: 0.5};          // palm 0.2 of the height
  lm[4] = {x: 0.45, y: 0.3}; lm[8] = {x: 0.5, y: 0.3};         // tips 0.05 of the width apart
  assert.ok(Math.abs(pinchGap(lm, 4 / 3) - 0.05 * 4 / 3 / 0.2) < 1e-9);
});

test('fingers apart: from tips together to a splayed hand', () => {
  // A hand, palm 0.2 high; the five tips in a row, `gap` palm sizes apart
  const hand = gap => {
    const lm = Array.from({length: 21}, () => ({x: 0.5, y: 0.5}));
    lm[0] = {x: 0.5, y: 0.7};
    [4, 8, 12, 16, 20].forEach((tip, i) => { lm[tip] = {x: 0.5 + (i - 2) * gap * 0.2, y: 0.3}; });
    return lm;
  };
  assert.equal(fingerSpread(hand(0.2), 1), 0);
  assert.ok(Math.abs(fingerSpread(hand(0.475), 1) - 0.5) < 1e-6);
  assert.equal(fingerSpread(hand(0.8), 1), 1);
});

test('calibration: 8 pinches that agree set the offset; scattered ones do not', () => {
  const beats = cal => { for (let k = 0; k < 40; k++) cal.beat(1000 + k * 800); };
  const cal = new Calibration();
  beats(cal);
  const randn = rng(3), runs = [];
  for (let k = 0; k < 12; k++) runs.push(cal.pinch(1000 + k * 800 - 120 + 15 * randn()));
  assert.deepEqual(runs.map(r => r.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(runs.map(r => r.set), [...Array(7).fill(false), ...Array(5).fill(true)]);
  assert.ok(Math.abs(cal.offset + 120) < 15, `${cal.offset}`);
  // A pause starts the run over
  assert.deepEqual(cal.pinch(1000 + 20 * 800), {n: 1, of: 8, set: false});
  const noisy = new Calibration(50);
  beats(noisy);
  for (let k = 0; k < 16; k++) assert.equal(noisy.pinch(1000 + k * 800 + 200 * randn()).set, false);
  assert.equal(noisy.offset, 50);
  assert.equal(new Calibration().pinch(5000).n, 0, 'no kick yet');
  assert.equal(new Calibration('1e9').offset, MAX_OFFSET_MS);
  assert.equal(new Calibration('x').offset, 0);
});

test('pipeline: kicks play the offset from the filter\'s beats, still committed ahead', () => {
  const kicks = offset => {
    const pipe = new Pipeline({offset}), out = [];
    pipe.solid = true;
    for (let k = 0; k < 12; k++) pipe.filter.addBeat(1000 + k * 800, 10, 'x');
    for (let now = 9900; now < 14000; now += 1000 / 60) for (const tick of pipe.advance(now)) out.push({at: now, t: tick.tPlay});
    return out;
  };
  const waiting = new Pipeline();
  for (let k = 0; k < 12; k++) waiting.filter.addBeat(1000 + k * 800, 10, 'x');
  assert.deepEqual(waiting.advance(10000), [], 'no kick before the first good window');
  const plain = kicks(0), early = kicks(-150);
  assert.ok(plain.length >= 4 && early.length >= 4);
  for (const k of early) {
    assert.ok(k.t - k.at >= 20, `lead ${k.t - k.at}`);
    assert.ok(Math.abs((k.t - 1000 + 150) / 800 - Math.round((k.t - 1000 + 150) / 800)) < 0.01, `${k.t}`);
  }
});

test('steady box: jitter is held still, a move is followed', () => {
  const f = new BoxFilter(), randn = rng(5), xs = [];
  let t = 0;
  for (let k = 0; k < 150; k++, t += 1000 / 30) xs.push(f.push(t, {x: 200 + 1.5 * randn(), y: 100, w: 220 + 1.5 * randn(), h: 260}, 640).x);
  const tail = xs.slice(60), mean = tail.reduce((a, b) => a + b) / tail.length;
  const sd = Math.sqrt(tail.reduce((a, b) => a + (b - mean) ** 2, 0) / tail.length);
  assert.ok(sd < 0.5 && Math.abs(mean - 200) < 0.5, `sd ${sd}, mean ${mean}`);
  // 120 px to the right over 0.5 s, then still: within 6 px a quarter second later
  let x = 200, out;
  for (let k = 0; k < 23; k++, t += 1000 / 30) out = f.push(t, {x: x = Math.min(320, x + 8), y: 100, w: 220, h: 260}, 640);
  assert.ok(Math.abs(out.x - 320) < 6, `${out.x}`);
  assert.equal(f.push(t + 1000, {x: 50, y: 60, w: 100, h: 120}, 640).x, 50);
});
