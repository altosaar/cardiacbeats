import test from 'node:test';
import assert from 'node:assert/strict';
import {Groove, STEP_S, BAR_S, bellNote} from '../src/groove.js';
import {Mapping, RANGE_DB, VOICE, REWARD} from '../src/mapping.js';
import {FaceKit} from '../src/gestures.js';
import {trace, seeded} from './traces.js';
import {popScale} from '../src/view.js';

test('on the grid is in the pocket, 70 ms off is not', () => {
  for (const [off, want] of [[0, true], [0.044, true], [-0.044, true], [0.07, false], [-0.07, false]]) {
    const g = new Groove();
    g.hit(10);
    for (let n = 1; n < 12; n++) assert.equal(g.hit(10 + n * STEP_S + off).pocket, want, `${off} at ${n}`);
    assert.equal(g.streak, want);
  }
});

test('four in a row start the streak, each rises, a silent bar ends it', () => {
  const g = new Groove(), notes = [];
  g.hit(5);
  for (let n = 1; n <= 10; n++) {
    const r = g.hit(5 + 4 * n * STEP_S);
    assert.equal(r.streakStarts, n === 4);
    if (r.note !== null) notes.push(r.note);
  }
  assert.equal(notes.length, 7);
  assert.ok(notes.every((m, i) => !i || m > notes[i - 1]), `${notes}`);
  const last = 5 + 40 * STEP_S;
  g.tick(last + 0.98 * BAR_S);
  assert.ok(g.streak);
  g.tick(last + 1.02 * BAR_S);
  assert.ok(!g.streak);
  assert.ok(g.playing, 'the bed plays on');
});

test('an off-grid hit restarts the count but does not end a streak', () => {
  const g = new Groove(), at = n => 1 + n * STEP_S;
  g.hit(1);
  for (const n of [1, 2, 3]) g.hit(at(n));
  g.hit(at(4.5));
  assert.equal(g.hit(at(6)).streakStarts, false);
  for (const n of [7, 8, 9]) g.hit(at(n));
  assert.ok(g.streak);
  g.hit(at(10.5));
  assert.ok(g.streak);
});

test('blinks a bar and more apart are not in a row, however well they land', () => {
  const g = new Groove();
  for (let i = 0; i < 12; i++) g.hit(1 + i * 18 * STEP_S);
  assert.ok(!g.streak && g.inRow <= 1);
});

test('two drums on one step are one step in time', () => {
  const g = new Groove();
  g.hit(1);
  for (const n of [4, 4.01, 8, 8.01]) g.hit(1 + n * STEP_S);
  assert.ok(!g.streak && g.inRow === 2);
});

test('the bed: shaker on the off-beats, bass on the bar, A C D C, gone after silence', () => {
  const g = new Groove(), notes = [];
  g.hit(2);
  for (let t = 2; t < 2 + 17 * BAR_S; t += 0.025) {
    if ((t * 40 | 0) % 60 === 0) { g.lastHit = t; }
    notes.push(...g.schedule(t, t + 0.18));
  }
  const bass = notes.filter(n => n.kind === 'bass'), shaker = notes.filter(n => n.kind === 'shaker');
  assert.deepEqual(bass.slice(0, 9).map(n => n.midi), [33, 33, 36, 36, 38, 38, 36, 36, 33]);
  assert.ok(shaker.every(n => Math.abs(((n.t - 2) / STEP_S) % 4 - 2) < 1e-6));
  assert.equal(new Set(notes.map(n => n.kind + n.t.toFixed(4))).size, notes.length, 'each once');
  const q = new Groove(), after = [];
  q.hit(0);
  for (let t = 0; t < 30; t += 0.025) after.push(...q.schedule(t, t + 0.18));
  assert.ok(after.at(-1).t < 11 && after.at(-1).level < 0.4 && !q.playing);
  assert.equal(q.hit(40).first, true);
});

test('a streak lifts the bass an octave, with a fifth', () => {
  const g = new Groove();
  g.hit(0);
  for (let n = 1; n <= 14; n++) g.hit(n * STEP_S);
  const [b] = g.schedule(14 * STEP_S, BAR_S + 0.05).filter(n => n.kind === 'bass');
  assert.equal(b.midi, 45);
  assert.equal(b.fifth, 1);
});

test('the bell stays in A minor pentatonic and in reach', () => {
  for (let n = 0; n < 60; n++) {
    assert.ok([9, 0, 2, 4, 7].includes(bellNote(n) % 12), `${n}: ${bellNote(n)}`);
    assert.ok(bellNote(n) <= 69 + 34);
  }
});

test('velocity spans 14 dB, no two hits are alike, and pan stays under 0.7', () => {
  const m = new Mapping(seeded(2)), db = a => 20 * Math.log10(a);
  const soft = m.play({drum: 'snare', v: 0}, 0.5)[0].args.amp, hard = m.play({drum: 'snare', v: 1}, 0.5)[0].args.amp;
  assert.ok(Math.abs(db(hard / soft) - RANGE_DB) <= 1.01);
  let before = null;
  for (let i = 0; i < 300; i++) {
    const [{args}] = m.play({drum: 'hat', v: 0.7}, i / 300);
    assert.ok(args.tune >= 0.985 && args.tune <= 1.015 && Math.abs(args.pan) <= 0.7);
    if (before) assert.ok(args.tune !== before.tune && args.color !== before.color);
    before = args;
  }
});

test('every drum has a voice and a reward; a streak hit rings a bell', () => {
  for (const drum in VOICE) {
    const out = new Mapping(seeded(1)).play({drum, v: 0.5}, 0.5, {pocket: true, note: 72});
    assert.deepEqual(out.map(o => o.def), [drum, REWARD[drum].def, 'bell']);
  }
});

test('a face playing eighths on the grid gets the streak', () => {
  const g = new Groove(), kit = new FaceKit(), eighth = 2 * STEP_S * 1000;
  const moves = Array.from({length: 12}, (_, i) => ({drum: i % 2 ? 'hat' : 'kick', at: 1500 + i * eighth, speed: 1.4}));
  for (const f of trace(moves, {ms: 6000, fps: 60})) for (const e of kit.push(f.t, f.sample)) if (e.type === 'hit') g.hit(e.t / 1000);
  assert.ok(g.streak);
});

test('a pad goes up 30 %, back past its size, and settles', () => {
  const s = Array.from({length: 181}, (_, ms) => popScale(ms));
  assert.ok(Math.abs(Math.max(...s) - 1.3) < 0.01 && Math.min(...s) < 0.985 && Math.abs(s[179] - 1) < 0.01 && s[180] === 1);
});
