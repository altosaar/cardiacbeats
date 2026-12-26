// From gestures to messages for the engine.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Mapper, note, NODE, MAX_SHOTS} from '../src/mapping.js';

const STATE = {singing: true, choir: false, rung: 2, open: 0.5, vowel: 0, vib: 0, pan: 0};
const args = m => Object.fromEntries(Array.from({length: (m.length - (m[0] === '/s_new' ? 5 : 2)) / 2}, (_, i) => {
  const at = (m[0] === '/s_new' ? 5 : 2) + 2 * i;
  return [m[at], m[at + 1]];
}));
const born = (messages, name) => messages.filter(m => m[0] === '/s_new' && m[1] === name);
const set = (messages, node) => Object.assign({}, ...messages.filter(m => m[0] === '/n_set' && m[1] === node).map(args));

test('the ladder is C4 D4 E4 G4 A4 C5 D5, and goes on in the same scale', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(note), [60, 62, 64, 67, 69, 72, 74]);
  for (let i = 0; i < 30; i++) assert.ok([0, 2, 4, 7, 9].includes(note(i) % 12));
});

test('an opening mouth sends its transient first, louder the faster it opens', () => {
  const amp = velocity => {
    const out = new Mapper().frame(STATE, [{type: 'open', velocity}], 0);
    assert.equal(out[0][1], 'aa_onset');
    assert.equal(set(out, NODE.voices[0]).sing, 1);
    assert.equal(set(out, NODE.voices[1]).sing, 0);
    return args(out[0]).amp;
  };
  assert.ok(amp(1) > 3 * amp(0));
});

test('the choir takes the next but one and the next but three notes', () => {
  const mapper = new Mapper();
  const out = mapper.frame({...STATE, choir: true}, [{type: 'choir', on: true}], 0);
  assert.equal(born(out, 'aa_breath').length, 2);
  assert.deepEqual(NODE.voices.map(n => set(out, n).midi), [64, 69, 74]);
  assert.deepEqual(NODE.voices.map(n => set(out, n).sing), [1, 1, 1]);
  // With the mouth shut the choir breathes, and does not sing
  const shut = new Mapper().frame({...STATE, singing: false, choir: true}, [{type: 'choir', on: true}], 0);
  assert.equal(born(shut, 'aa_breath').length, 2);
  assert.deepEqual(NODE.voices.map(n => set(shut, n).sing), [0, 0, 0]);
});

test('nothing changed, nothing sent; a change is sent at once', () => {
  const mapper = new Mapper();
  mapper.frame(STATE, [], 0);
  assert.deepEqual(mapper.frame({...STATE}, [], 33), []);
  assert.deepEqual(set(mapper.frame({...STATE, open: 0.6}, [], 66), NODE.voices[0]), {open: 0.6});
});

test('a step ticks at the new note, an octave up, shut or open', () => {
  for (const sung of [true, false]) {
    const [tick] = born(new Mapper().frame({...STATE, rung: 4, singing: sung}, [{type: 'step', from: 2, to: 4, sung}], 0), 'aa_tick');
    assert.ok(Math.abs(args(tick).midi - 81) < 0.1);
  }
});

test('no two alike: the same gesture differs by cents and a decibel or two', () => {
  const mapper = new Mapper(), got = [];
  for (let i = 0; i < 8; i++) got.push(args(mapper.frame(STATE, [{type: 'open', velocity: 1}], 1000 * i)[0]));
  assert.equal(new Set(got.map(a => a.midi)).size, 8);
  for (const a of got) assert.ok(Math.abs(a.midi - 64) <= 0.05 && Math.abs(20 * Math.log10(a.amp / 0.55)) <= 0.81);
});

test('the bloom begins and ends with the hall; its bells rise in the scale', () => {
  const mapper = new Mapper(), on = mapper.frame(STATE, [{type: 'bloom'}], 0);
  const id = born(on, 'aa_bloom')[0][2];
  assert.ok(set(on, NODE.hall).t60 > 4);
  const midis = Array.from({length: 12}, (_, i) => args(born(mapper.frame(STATE, [{type: 'bell', n: i + 1}], 1000 * i), 'aa_bell')[0]).midi);
  for (let i = 1; i < 9; i++) assert.ok(midis[i] > midis[i - 1] + 1);
  assert.ok(Math.max(...midis) < 101);
  const off = mapper.frame(STATE, [{type: 'wilt'}], 20000);
  assert.equal(set(off, id).gate, 0);
  assert.equal(set(off, NODE.hall).t60, 4);
});

test('never more than the most voices: the oldest is cut', () => {
  const mapper = new Mapper();
  let cut = 0;
  for (let i = 0; i < 40; i++) cut += mapper.frame(STATE, [{type: 'bell', n: 1}], i).filter(m => m[2] === 'cut').length;
  assert.equal(cut, 40 - MAX_SHOTS);
  assert.equal(mapper.shots.length, MAX_SHOTS);
});

test('a shut mouth says "m"; a lost face only fades', () => {
  const shut = {...STATE, singing: false};
  assert.equal(born(new Mapper().frame(shut, [{type: 'close', lost: false}], 0), 'aa_close').length, 1);
  assert.equal(born(new Mapper().frame(shut, [{type: 'close', lost: true}], 0), 'aa_close').length, 0);
});

test('the first face seen brings the drone, once, though the sound came after it', () => {
  const mapper = new Mapper();
  assert.equal(set(mapper.frame({...STATE, singing: false}, [], 0), NODE.drone).gate, undefined);
  assert.equal(set(mapper.frame({...STATE, seen: true}, [], 33), NODE.drone).gate, 1);
  assert.equal(set(mapper.frame({...STATE, seen: true}, [{type: 'face'}], 66), NODE.drone).gate, undefined);
});
