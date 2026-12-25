// node --test test/*.test.mjs
//
// The pulse map on a synthetic crop, pinches from a closing gap, and the
// calibration they feed.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PulseMap, renderPulseMap} from '../src/pulsemap.js';
import {faceMask} from '../src/roi.js';
import {PinchDetector, pinchGap, fingerSpread, indexPinch, Hands} from '../src/pinch.js';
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

// The gap of a hand that pinches every 800 ms from 300 ms on: from `open`
// it closes linearly over 120 ms to `closed`, stays for 200 ms, and opens
const pinching = (open, closed) => t => {
  const u = (t - 300) % 800;
  return t < 300 || u > 320 ? open : Math.max(closed, open - (open - closed) * u / 120);
};
const pinches = (gap, {until = 5000, noise = 0, seed = 1} = {}) => {
  const d = new PinchDetector(), randn = rng(seed), found = [];
  for (let t = 0; t < until; t += 1000 / 30) { const at = d.push(t, gap(t) + noise * randn()); if (at !== null) found.push(at); }
  return found;
};

test('pulse map: only cells inside the face outline are tinted', () => {
  // A mesh whose outline is a circle in the middle of a 640 × 480 frame, radius 100 px; the box around it
  const face = Array.from({length: 468}, () => ({x: 0.5, y: 0.5}));
  [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149,
    150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109].forEach((i, k) => {
    face[i] = {x: 0.5 + 100 * Math.sin(2 * Math.PI * k / 36) / 640, y: 0.5 - 100 * Math.cos(2 * Math.PI * k / 36) / 480};
  });
  const mask = faceMask(face, {x: 220, y: 140, w: 200, h: 200}, 640, 480, SIZE);
  const on = mask.reduce((a, b) => a + b), at = (r, c) => mask[r * SIZE + c];
  assert.ok(Math.abs(on / (SIZE * SIZE) - Math.PI / 4) < 0.03, `${on} cells`);
  assert.deepEqual([at(0, 0), at(0, SIZE - 1), at(SIZE - 1, 0), at(SIZE >> 1, SIZE >> 1), at(1, SIZE >> 1)], [0, 0, 0, 1, 1]);
  // The whole crop pulses; only the face is tinted
  const map = new PulseMap(SIZE);
  let most = new Float32Array(SIZE * SIZE);
  for (const {t, crop} of crops(12)) {
    // The left half copied over the right: the pulse is everywhere
    const tint = map.push(t, crop.map((v, i) => i % (3 * SIZE) < 1.5 * SIZE ? v : crop[i - 3 * (SIZE >> 1)]), mask);
    most = most.map((m, c) => Math.max(m, tint[c]));
  }
  assert.ok(most.every((m, c) => mask[c] || m === 0), 'nothing off the face');
  assert.ok(most.some(m => m > 0.3), 'the face reddens');
});

test('pinch: timed where the tips meet, between frames; wide or small, with jitter', () => {
  for (const [open, closed, noise] of [[1, 0.1, 0], [0.45, 0.2, 0], [0.6, 0.28, 0.008], [0.4, 0.15, 0.008]]) {
    const found = pinches(pinching(open, closed), {noise});
    assert.equal(found.length, 6, `open ${open}, closed ${closed}: ${found.length} pinches`);
    // The tips meet 120 ms into each pinch
    for (const [k, at] of found.entries()) assert.ok(Math.abs(at - (300 + k * 800 + 120)) < 30, `open ${open}: ${at - (300 + k * 800 + 120)} ms off`);
  }
  const off = pinches(pinching(0.7, 0.2), {until: 60000}).map((at, k) => at - (300 + k * 800 + 120));
  assert.ok(Math.abs(off.reduce((a, b) => a + b) / off.length) < 12, 'no bias to speak of');
});

test('pinch: each one is told once as it begins, on its frame or up to three before', () => {
  for (const [open, closed, noise] of [[1, 0.1, 0], [0.45, 0.2, 0], [0.6, 0.28, 0.008], [0.4, 0.15, 0.008]]) {
    const d = new PinchDetector(), randn = rng(3), gap = pinching(open, closed), touches = [], found = [];
    for (let t = 0, k = 0; t < 5000; t += 1000 / 30, k++) {
      const at = d.push(t, gap(t) + noise * randn());
      if (d.touch) touches.push(k);
      if (at !== null) found.push(k);
    }
    assert.equal(touches.length, 6);
    assert.ok(found.every((k, i) => k - touches[i] >= 0 && k - touches[i] <= 3), `${found.map((k, i) => k - touches[i])}`);
    assert.ok(found.some((k, i) => k > touches[i]), 'sooner');
  }
});

test('pinch: in rapid succession, small or wide, each counts once', () => {
  // The tips meet at 0.2 for 35 % of each cycle and open to `open`, f times a second, for 10 s
  for (const open of [0.35, 0.5, 0.7]) {
    for (const f of [2, 3, 4, 5, 6]) {
      const d = new PinchDetector(), randn = rng(f);
      let n = 0, touches = 0;
      for (let t = 0; t < 10000; t += 1000 / 30) {
        const u = (t * f / 1000) % 1, gap = u < 0.35 ? 0.2 : 0.2 + (open - 0.2) * Math.sin(Math.PI * (u - 0.35) / 0.65);
        n += d.push(t + 3 * randn(), gap + 0.01 * randn()) !== null;
        touches += d.touch;
      }
      assert.ok(n >= 10 * f - 1 && n <= 10 * f, `open ${open}, ${f} a second: ${n} of ${10 * f}`);
      assert.ok(touches >= n && touches <= n + 1, `${touches} touches for ${n}`);
    }
  }
});

test('pinch: a closed hand, a jittering open hand and a slowly closing one that never meets do not pinch', () => {
  assert.deepEqual(pinches(() => 0.2, {noise: 0.01}), []);
  assert.deepEqual(pinches(() => 0.6, {noise: 0.02}), []);
  assert.deepEqual(pinches(t => Math.max(0.2, 0.9 - 0.0002 * t), {noise: 0.005}), [], 'closing over 3.5 s is not a pinch');
  // Lost for a second mid-pinch, then closed: it must open again first
  const d = new PinchDetector();
  for (const [t, g] of [[0, 0.8], [33, 0.5], [1500, 0.2], [1533, 0.2], [1566, 0.2]]) assert.equal(d.push(t, g), null);
});

test('pinch gap: in palm sizes, whatever the frame shape', () => {
  const lm = Array.from({length: 21}, () => ({x: 0.5, y: 0.5}));
  lm[0] = {x: 0.5, y: 0.7}; lm[9] = {x: 0.5, y: 0.5};          // palm 0.2 of the height
  lm[4] = {x: 0.45, y: 0.3}; lm[8] = {x: 0.5, y: 0.3};         // tips 0.05 of the width apart
  assert.ok(Math.abs(pinchGap(lm, 4 / 3) - 0.05 * 4 / 3 / 0.2) < 1e-9);
  // In 3-D (world landmarks): depth counts
  const world = lm.map(p => ({...p, z: 0}));
  world[8].z = 0.12;
  assert.ok(Math.abs(pinchGap(world) - 0.13 / 0.2) < 1e-9);
});

test('fingers apart: from side by side to a splayed hand, whatever the thumb does', () => {
  // A hand, palm 0.2 high; the four fingertips in a row, `gap` palm sizes apart; the thumb's tip `thumb` palm sizes left of the index's
  const hand = (gap, thumb = 1) => {
    const lm = Array.from({length: 21}, () => ({x: 0.5, y: 0.5}));
    lm[0] = {x: 0.5, y: 0.7};
    [8, 12, 16, 20].forEach((tip, i) => { lm[tip] = {x: 0.5 + i * gap * 0.2, y: 0.3}; });
    lm[4] = {x: 0.5 - thumb * 0.2, y: 0.3};
    return lm;
  };
  assert.equal(fingerSpread(hand(0.2), 1), 0);
  assert.equal(fingerSpread(hand(0.2, 2), 1), 0);
  assert.ok(Math.abs(fingerSpread(hand(0.37), 1) - 0.5) < 1e-6, 'gaps a little over half a finger wide: half way');
  assert.equal(fingerSpread(hand(0.6), 1), 1);
  // The index finger at the thumb: not when the middle finger is as near
  assert.equal(indexPinch(hand(0.3, 0.15)), true);
  const neck = hand(0.2, 0.15);
  neck[4] = {x: 0.52, y: 0.3};                // the thumb between index and middle
  assert.equal(indexPinch(neck), false);
});

test('pinch: only with the index finger at the thumb', () => {
  const run = index => {
    const d = new PinchDetector(), gap = pinching(0.7, 0.2);
    let n = 0, touches = 0;
    for (let t = 0, k = 0; t < 5000; t += 1000 / 30, k++) { n += d.push(t, gap(t), index(k)) !== null; touches += d.touch; }
    return [n, touches];
  };
  assert.deepEqual(run(() => true), [6, 6]);
  assert.deepEqual(run(() => false), [0, 0]);
});

test('hands: two hands followed by where they are, whatever order they come in; one pinches', () => {
  // A hand at wrist x, its palm 0.2 high, thumb and index tips `gap` palm sizes apart (in 3-D too)
  const hand = (x, gap) => {
    const lm = Array.from({length: 21}, () => ({x, y: 0.5, z: 0}));
    lm[0] = {x, y: 0.7, z: 0};
    lm[4] = {x: x - gap * 0.1, y: 0.3, z: 0}; lm[8] = {x: x + gap * 0.1, y: 0.3, z: 0};
    return lm;
  };
  const hands = new Hands(), gap = pinching(0.7, 0.2), found = [];
  for (let t = 0, k = 0; t < 5000; t += 1000 / 30, k++) {
    // The pinching hand drifts; the other stays closed; their order flips every frame, and every 20th frame the pinching hand is not seen
    const both = [hand(0.25 + 0.00001 * t, gap(t)), hand(0.75, 0.2)], seen = k % 20 === 7 ? [both[1]] : k % 2 ? both : both.reverse();
    const out = hands.push(t, seen, seen, 4 / 3);
    found.push(...out.pinches);
    assert.ok(out.spread !== null);
  }
  assert.equal(found.length, 6);
  assert.ok(found.every(p => Math.abs(p.x - 0.27) < 0.05), 'at the pinching hand');
  assert.deepEqual(hands.push(6000, [], [], 4 / 3), {touches: [], pinches: [], spreads: [], spread: null, gap: null});
});

test('hands: the fingers of each hand go apart on their own', () => {
  // A hand at wrist x, palm 0.2 high, its four fingertips `gap` palm sizes apart
  const hand = (x, gap) => {
    const lm = Array.from({length: 21}, () => ({x, y: 0.5, z: 0}));
    lm[0] = {x, y: 0.7, z: 0};
    [8, 12, 16, 20].forEach((tip, i) => { lm[tip] = {x: x + i * gap * 0.2, y: 0.3, z: 0}; });
    lm[4] = {x: x - 0.2, y: 0.4, z: 0};
    return lm;
  };
  const hands = new Hands(), at = [];
  // Both together; left spreads; right spreads while left is held; left closes and spreads again
  [[0.2, 0.2], [0.5, 0.2], [0.5, 0.2], [0.5, 0.5], [0.5, 0.5], [0.2, 0.5], [0.5, 0.5]].forEach(([l, r], k) => {
    const both = [hand(0.2, l), hand(0.7, r)], out = hands.push(k * 33, both, both, 4 / 3);
    at.push(out.spreads.map(p => p.x < 0.5 ? 'left' : 'right').join());
  });
  assert.deepEqual(at, ['', 'left', '', 'right', '', '', 'left']);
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
