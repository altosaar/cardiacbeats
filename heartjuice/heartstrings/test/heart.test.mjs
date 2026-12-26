import test from 'node:test';
import assert from 'node:assert/strict';
import {Sequence} from '../src/sequence.js';
import {Heart} from '../src/heart.js';
import {Player} from '../src/player.js';
import * as mapping from '../src/mapping.js';
import {seeded, gauss} from './hands.js';

const beats = (q, n) => Array.from({length: n}, () => q.beat());
const names = (q, n) => beats(q, n).map(b => b.string);

test('chosen strings take turns in the order chosen, looping; a new one is next at the end of the round', () => {
  const q = new Sequence();
  assert.deepEqual(beats(q, 2).map(b => b.string), [null, null]);
  assert.deepEqual(q.pluck(0, 4), {took: [4], let: []});
  assert.deepEqual(names(q, 2), [4, 4]);
  q.pluck(1000, 1);
  assert.deepEqual(names(q, 3), [1, 4, 1]);
  q.pluck(2000, 6);
  assert.deepEqual(names(q, 5), [6, 4, 1, 6, 4]);
});

test('plucked again, a string leaves and the next beat skips it; the stroke back does not undo the choice', () => {
  const q = new Sequence();
  [4, 1, 6].forEach((s, k) => q.pluck(1000 * k, s));
  assert.deepEqual(names(q, 1), [4]);
  assert.deepEqual(q.pluck(5000, 1), {took: [], let: [1]});
  assert.deepEqual(names(q, 3), [6, 4, 6]);
  assert.deepEqual(q.pluck(5300, 1), {took: [], let: []});
  assert.equal(q.has(1), false);
  q.pluck(9000, 6);                                        // the one played last
  assert.deepEqual(names(q, 2), [4, 4]);
  assert.deepEqual(q.clear(), {took: [], let: [4]});
  assert.deepEqual(names(q, 1), [null]);
});

test('a sweep chooses all, in its order; over strings that were all chosen it lets all go', () => {
  const q = new Sequence(), sweep = (t, s) => { s.forEach((i, k) => { q.pluck(t + 60 * k, i); if (k > 1) q.sweep(t + 60 * k, s.slice(0, k + 1)); }); };
  q.pluck(0, 1);
  q.pluck(1000, 6);
  sweep(4000, [0, 1, 2, 3]);
  assert.deepEqual(q.order, [6, 0, 1, 2, 3], 'the one chosen before is not let go on the way');
  sweep(8000, [3, 2, 1, 0]);
  assert.deepEqual(q.order, [6]);
  // A second finger over the same strings, slowly behind the first, changes nothing
  sweep(12000, [0, 1, 2]);
  sweep(12300, [0, 1, 2]);
  assert.deepEqual(q.order, [6, 0, 1, 2]);
});

test('the reward: four or more, twice through unchanged, then every two passes, three levels; a change starts it over', () => {
  const q = new Sequence();
  [0, 1, 2, 3].forEach((s, k) => q.pluck(1000 * k, s));
  const at = beats(q, 40).map((b, k) => [k, b.bloom]).filter(([, l]) => l !== null);
  assert.deepEqual(at, [[8, 0], [16, 1], [24, 2], [32, 2]]);
  q.pluck(9000, 5);
  assert.ok(beats(q, 10).every(b => b.bloom === null));
  const few = new Sequence();
  [0, 1, 2].forEach((s, k) => few.pluck(1000 * k, s));
  assert.ok(beats(few, 30).every(b => b.bloom === null));
});

test('a string held in a pinch has its turn doubled until it is let go', () => {
  const q = new Sequence();
  [0, 5].forEach((s, k) => q.pluck(1000 * k, s));
  q.double(5, true);
  q.double(3, true);                                       // not chosen: nothing
  assert.deepEqual(beats(q, 4).map(b => [b.string, b.double]), [[0, false], [5, true], [0, false], [5, true]]);
  q.double(5, false);
  assert.ok(beats(q, 4).every(b => !b.double));
});

// ---- the heart ---------------------------------------------------------------

// 60 display frames a second; what the player sends, each with when
function run(player, from, to, {delayMs = 20, each} = {}) {
  const out = [];
  for (let now = from; now < to; now += 1000 / 60) {
    each?.(now);
    for (const b of player.step(now, delayMs)) out.push({...b, sentAt: now});
  }
  return out;
}
const gaps = list => list.slice(1).map((b, i) => b.t - list[i].t);

test('a scripted pulse at 60, then 90: the chosen strings in order on every beat, the new rate within two beats', () => {
  const heart = new Heart(), q = new Sequence(), player = new Player(heart, q);
  [3, 5, 0].forEach((s, k) => q.pluck(1000 * k, s));
  heart.simulate({bpm: 60}, 0);
  const slow = run(player, 0, 9000);
  heart.simulate({bpm: 90}, 9000);
  const fast = run(player, 9000, 18000);
  assert.ok(gaps(slow).every(g => Math.abs(g - 1000) < 1e-6));
  assert.deepEqual(slow.map(b => b.string), slow.map((_, k) => [3, 5, 0][k % 3]));
  assert.deepEqual([...slow, ...fast].map(b => b.string), [...slow, ...fast].map((_, k) => [3, 5, 0][k % 3]));
  const g = gaps([slow.at(-1), ...fast]);
  assert.ok(g.slice(2).every(v => Math.abs(v - 60000 / 90) < 1e-6), `${g}`);
  // Sent ahead, but settled late
  assert.ok([...slow, ...fast].every(b => b.t - b.sentAt > 25 && b.t - b.sentAt <= 140 + 1e-6));
});

test('a string let go after its light has set off is not played', () => {
  const heart = new Heart(), q = new Sequence(), player = new Player(heart, q);
  q.pluck(0, 2);
  q.pluck(1000, 7);
  heart.simulate({bpm: 60}, 0);
  const first = run(player, 0, 1000), next = player.coming;
  assert.equal(first.length, 1);
  assert.equal(next.string, 7);
  q.pluck(3000, 7);
  assert.deepEqual(run(player, 1000, 3300).map(b => b.string), [2, 2, 2]);
});

test('the first beat blooms, with or without a string; a simulated pulse always says so', () => {
  const heart = new Heart(), player = new Player(heart, new Sequence());
  heart.simulate({bpm: 72, reading: 3}, 0);
  assert.equal(heart.state(1000).name, 'reading');
  assert.equal(heart.state(1000).simulated, true);
  assert.deepEqual(run(player, 0, 2990), []);
  const b = run(player, 2990, 6000);
  assert.deepEqual([b[0].first, b[0].bloom, b[1].first, b[1].bloom], [true, 0, false, null]);
  assert.equal(heart.state(6000).name, 'beating');
  assert.equal(heart.state(6000).simulated, true);
});

// ME-rPPG's output for a heart, 30 frames a second: a pulse wave, some noise; null without a face
function camera(heart, {bpm, face = () => true, noise = 0.15, seed = 4}) {
  const r = seeded(seed);
  let phase = 0, last = null, next = 0;
  const truth = [];
  return {truth, frame(now) {
    while (next <= now) {
      phase += (last === null ? 0 : (next - last) / 60000) * bpm(next);
      if (last !== null && Math.floor(phase) > Math.floor(phase - (next - last) / 60000 * bpm(next))) truth.push(next);
      last = next;
      const p = 2 * Math.PI * phase;
      heart.sample(next, face(next) ? Math.cos(p) + 0.35 * Math.cos(2 * p - 0.6) + noise * gauss(r) : null, next);
      next += 1000 / 30;
    }
  }};
}

test('a real reading: looking, reading, no beat before the first good window, then beats on the pulse', () => {
  const heart = new Heart(), q = new Sequence(), player = new Player(heart, q), names = [];
  q.pluck(0, 1);
  const cam = camera(heart, {bpm: () => 72, face: t => t > 2000});
  const out = run(player, 0, 30000, {each: now => { cam.frame(now); const n = heart.state(now).name; if (n !== names.at(-1)) names.push(n); }});
  assert.deepEqual(names, ['looking', 'reading', 'beating']);
  assert.ok(out[0].t > 12000 && out[0].t < 14500, `first beat at ${out[0].t}`);
  assert.ok(Math.abs(heart.state(30000).bpm - 72) < 1);
  const settled = out.filter(b => b.t > 16000 && b.t < 29000);
  const off = settled.map(b => cam.truth.reduce((m, t) => Math.abs(t - b.t) < Math.abs(m) ? b.t - t : m, Infinity));
  assert.ok(off.every(d => Math.abs(d) < 60), `${off.map(d => d.toFixed(0))}`);
  assert.ok(settled.every(b => b.sure > 0.55 && !b.coasting), settled.map(b => `${b.sure.toFixed(2)}${b.coasting ? 'c' : ''}`).join(' '));
});

test('noise without a pulse is never given one', () => {
  const heart = new Heart(), player = new Player(heart, new Sequence());
  const cam = camera(heart, {bpm: () => 72, noise: 60});
  assert.deepEqual(run(player, 0, 40000, {each: now => cam.frame(now)}), []);
  assert.equal(heart.state(40000).name, 'reading');
  assert.equal(heart.state(40000).weak, true);
});

test('the face hidden: the beats go on from memory, softer, and come back; gone for long, the heart is forgotten', () => {
  const heart = new Heart(), player = new Player(heart, new Sequence()), names = [];
  const cam = camera(heart, {bpm: () => 66, face: t => t < 20000 || (t > 28000 && t < 50000)});
  const out = run(player, 0, 110000, {each: now => { cam.frame(now); const n = heart.state(now).name; if (n !== names.at(-1)) names.push(n); }});
  assert.deepEqual(names, ['reading', 'beating', 'coasting', 'beating', 'coasting', 'looking']);
  assert.ok(gaps(out).every(g => g > 700 && g < 1150), 'no beat is missed or doubled');
  const memory = out.filter(b => b.t > 24000 && b.t < 28000), sure = out.filter(b => b.t > 15000 && b.t < 20000);
  assert.ok(memory.every(b => b.coasting && b.sure < 0.4) && sure.every(b => b.sure > 0.6));
  assert.ok(out.at(-1).t < 96500, 'no beats for nobody');
});

test('windows that fail the gate do not steer the beats: they keep the last good rate, for a minute', () => {
  const heart = new Heart(), player = new Player(heart, new Sequence()), r = seeded(9);
  let phase = 0, next = 0;
  const failing = [];
  const out = run(player, 0, 90000, {each: now => {
    for (; next <= now; next += 1000 / 30) {
      phase += 72 / 60 / 30;
      // From 25 s on another rhythm, drowned in noise
      const p = 2 * Math.PI * (next < 25000 ? phase : phase * 1.45);
      heart.sample(next, Math.cos(p) + 0.35 * Math.cos(2 * p - 0.6) + (next < 25000 ? 0.15 : 9) * gauss(r), next);
    }
    if (now > 40000 && heart.pipe.last) failing.push(!heart.pipe.last.gate.good);
  }});
  assert.ok(failing.filter(Boolean).length > 0.9 * failing.length, 'the noise does fail');
  const late = out.filter(b => b.t > 40000);
  if (failing.every(Boolean)) assert.ok(gaps(late).every(g => Math.abs(60000 / g - 72) < 5), `${gaps(late).map(g => (60000 / g).toFixed(0))}`);
  assert.ok(late.length > 40 && late.every(b => Math.abs(b.bpm - 72) < 5), `${late.map(b => b.bpm.toFixed(0))}`);
});

test('on a slow output every beat, the first too, is still sent ahead of its sound', () => {
  for (const delayMs of [20, 170, 300]) for (const seed of [4, 5, 6, 7]) {
    const heart = new Heart(), player = new Player(heart, new Sequence()), cam = camera(heart, {bpm: () => 58 + 7 * (seed - 4), seed});
    const out = run(player, 0, 20000, {delayMs, each: now => cam.frame(now)});
    const least = Math.min(...out.map(b => b.t - b.sentAt - delayMs));
    assert.ok(out.length > 5 && least >= 0, `${least} ms at ${delayMs}`);
    assert.ok(out.slice(1).every(b => b.t - b.sentAt - delayMs > 90));
  }
});

test('a rate that climbs is followed, and heard as effort above the resting rate', () => {
  const heart = new Heart(), player = new Player(heart, new Sequence());
  const cam = camera(heart, {bpm: t => t < 50000 ? 64 : Math.min(88, 64 + (t - 50000) / 1000)});
  const out = run(player, 0, 90000, {each: now => cam.frame(now)});
  assert.ok(Math.abs(heart.state(90000).rest - 64) < 1.5);
  assert.ok(Math.abs(out.at(-1).bpm - 88) < 2.5, `${out.at(-1).bpm}`);
  assert.ok(Math.abs(out.find(b => b.t > 45000).effort) < 0.1 && out.at(-1).effort > 0.8);
});

// ---- the heart → sound ---------------------------------------------------------

test('a heart plucks firmly when sure, softly near the middle when not, brighter above rest, rounder below', () => {
  const p = (sure, effort) => mapping.heartPluck({string: 2, sure, effort}, () => 0.5);
  assert.ok(p(1, 0).vel > 1.5 * p(0.15, 0).vel);
  assert.ok(p(0.15, 0).pos > 0.42 && p(1, 0).pos < 0.25);
  assert.ok(p(1, 1).vel > p(1, 0).vel && p(1, 0).vel > p(1, -1).vel);
  assert.ok(p(1, 1).colour > p(1, 0).colour && p(1, 0).colour > p(1, -1).colour);
  assert.equal(p(1, 0).who, 1);
  assert.equal(mapping.pluck({string: 2, vel: 0.5, y: 0.5}).who, 0);
  assert.equal(Math.round(mapping.echo({string: 2, sure: 1, effort: 0}, () => 0.5).midi - p(1, 0).midi), 12);
});

test('the knock: always there, quieter under a pluck, never twice the same', () => {
  const r = seeded(3), k = Array.from({length: 40}, () => mapping.knock({string: null, sure: 1, effort: 0}, r));
  assert.equal(new Set(k.map(x => x.hz)).size, 40);
  assert.ok(k.every(x => x.hz > 60 && x.hz < 90));
  const one = string => mapping.knock({string, sure: 1, effort: 0}, () => 0.5).amp;
  assert.ok(one(3) < 0.7 * one(null) && one(3) > 0);
});

test('blooms: the chosen notes an octave up, a fifth higher, an octave higher; sparks climb the scale', () => {
  const root = level => mapping.bloom({strings: [2, 3, 4, 5], level}, () => 0.5);
  assert.deepEqual([0, 1, 2].map(l => root(l).n0), [74, 81, 86]);
  for (const l of [0, 1, 2]) assert.ok([0, 1, 2, 3, 4].every(k => [2, 4, 6, 9, 11].includes(root(l)[`s${k}`] % 12)));
  assert.equal(mapping.bloom({strings: [], level: 0}).count, 3);
});
