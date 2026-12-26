// The singer on made-up faces and hands: every gesture found once, nothing
// found on a still one.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Singer, HOME, LADDER, RUNGS} from '../src/gestures.js';
import {puppet} from '../src/puppet.js';

const FRAME_MS = 1000 / 30;
// A repeatable random number, −1..1
function noise(seed = 7) { let s = seed; return () => 2 * ((s = (s * 16807) % 2147483647) / 2147483647) - 1; }

// Plays pose(t in s) for some seconds; returns every event with its time
function play(singer, seconds, pose, from = 0, each = () => {}) {
  const all = [], n = Math.round(seconds * 1000 / FRAME_MS);
  for (let i = 0; i < n; i++) {
    const t = from + i * FRAME_MS, p = pose((t - from) / 1000);
    for (const e of singer.push(t, p && puppet(p))) all.push({...e, t});
    each(singer.state, t);
  }
  return all;
}
// A singer who has rested for 1.5 s; now is where to go on
function rested(pose = {}) {
  const singer = new Singer();
  play(singer, 1.5, () => pose);
  return {singer, now: 1500};
}
const kinds = (events, type) => events.filter(e => e.type === type);

test('a mouth opened in 100 ms sings within one frame of passing the level, once', () => {
  const {singer, now} = rested();
  const events = play(singer, 1, t => ({jaw: 0.6 * Math.min(1, t / 0.1)}), now);
  const opens = kinds(events, 'open');
  assert.equal(opens.length, 1);
  // The level, 0.12, is passed 20 ms in: the first frame after that
  assert.ok(opens[0].t - now >= 20 && opens[0].t - now <= 20 + FRAME_MS + 1, `${opens[0].t - now} ms`);
  assert.ok(opens[0].velocity > 0.8);
  assert.ok(singer.state.open > 0.97);
});

test('a slow mouth is a soft one', () => {
  const {singer, now} = rested();
  const [open] = kinds(play(singer, 3, t => ({jaw: 0.2 * t}), now), 'open');
  assert.ok(open.velocity < 0.1, `${open.velocity}`);
});

test('a mouth open for one frame only is heard', () => {
  const {singer, now} = rested();
  const events = play(singer, 1, t => ({jaw: Math.abs(t - 0.5) < 0.01 ? 0.5 : 0}), now);
  assert.deepEqual(events.map(e => e.type), ['open', 'close']);
});

test('a mouth at rest and a jitter of 0.03 does nothing in a minute', () => {
  for (const jaw of [0, 0.05, 0.1]) {
    const r = noise(jaw * 100 + 3), singer = new Singer();
    const events = play(singer, 60, () => ({jaw: Math.max(0, jaw + 0.03 * r()), brow: 0.1 + 0.05 * r(), smile: 0.05 + 0.05 * r()}));
    assert.deepEqual(events.map(e => e.type), ['face']);
  }
});

test('a mouth held at the level does not flutter', () => {
  const {singer, now} = rested(), r = noise(5);
  const events = play(singer, 10, () => ({jaw: 0.12 + 0.015 * r()}), now);
  assert.ok(kinds(events, 'open').length <= 1 && !kinds(events, 'close').length);
});

test('raised eyebrows bring the choir once; a blink does not, nor a face that rests high', () => {
  const {singer, now} = rested(), r = noise(3);
  const events = play(singer, 3, t => ({brow: t > 0.5 && t < 2 ? 0.45 + 0.08 * r() : 0.1}), now);
  assert.deepEqual(kinds(events, 'choir').map(e => e.on), [true, false]);
  assert.equal(kinds(play(singer, 1, t => ({brow: t < 0.2 ? 0.7 : 0.1, blink: t < 0.2 ? 0.9 : 0}), now + 3000), 'choir').length, 0);
  const high = rested({brow: 0.5});
  assert.equal(kinds(play(high.singer, 5, () => ({brow: 0.5 + 0.05 * r()}), 1500), 'choir').length, 0);
  assert.deepEqual(kinds(play(high.singer, 1, () => ({brow: 0.9}), 6500), 'choir').map(e => e.on), [true]);
});

test('the lips make the vowel: "oo" at −1, "ee" at 1, "ah" at 0, without jumps', () => {
  for (const [pose, want] of [[{pucker: 0.8}, -1], [{smile: 0.7}, 1], [{}, 0]]) {
    const {singer, now} = rested();
    let last = 0, jump = 0;
    play(singer, 1.5, t => ({jaw: 0.4, ...Object.fromEntries(Object.entries(pose).map(([k, v]) => [k, v * Math.max(0, Math.min(1, (t - 0.5) / 0.15))]))}), now, s => { jump = Math.max(jump, Math.abs(s.vowel - last)); last = s.vowel; });
    assert.ok(Math.abs(last - want) < 0.05, `${last} for ${want}`);
    assert.ok(jump < 0.5, `${jump}`);
  }
});

test('a lost face lets go; one that comes back with its mouth open sings nothing until it has shut it', () => {
  const {singer, now} = rested();
  // Missed for 100 ms: the note holds
  let events = play(singer, 1, t => t > 0.5 && t < 0.6 ? null : {jaw: 0.4}, now);
  assert.deepEqual(events.map(e => e.type), ['open']);
  events = play(singer, 1, () => null, now + 1000);
  assert.deepEqual(events.map(e => [e.type, e.lost]), [['close', true]]);
  events = play(singer, 2, () => ({jaw: 0.4}), now + 2000);
  assert.deepEqual(events.map(e => e.type), ['face']);
  events = play(singer, 2, t => ({jaw: t < 0.5 ? 0 : 0.4}), now + 4000);
  assert.deepEqual(events.map(e => e.type), ['open']);
});

test('frames that stall for half a second hold the note; none at all let go', () => {
  const {singer, now} = rested();
  play(singer, 0.5, () => ({jaw: 0.4}), now);
  assert.deepEqual(singer.tick(now + 1000), []);
  assert.deepEqual(singer.tick(now + 1300).map(e => e.type), ['close']);
  assert.equal(singer.state.singing, false);
});

test('a face that rests in a smile rests on "ah", and reaches "ee" with a wider one', () => {
  const {singer, now} = rested({smile: 0.7});
  play(singer, 1, () => ({jaw: 0.4, smile: 0.7}), now);
  assert.ok(Math.abs(singer.state.vowel) < 0.01);
  play(singer, 1.5, () => ({jaw: 0.4, smile: 0.9}), now + 1000);
  assert.ok(singer.state.vowel > 0.95, `${singer.state.vowel}`);
});

// Plays fingertip(t in s) for some seconds beside a resting (or singing) face
function point(singer, seconds, tip, from = 0) {
  const all = [], n = Math.round(seconds * 1000 / FRAME_MS);
  for (let i = 0; i < n; i++) for (const e of singer.hand(from + i * FRAME_MS, tip(i * FRAME_MS / 1000))) all.push({...e, t: from + i * FRAME_MS});
  return all;
}
const height = rung => LADDER.bottom - (LADDER.bottom - LADDER.top) * rung / (RUNGS - 1);
const RIGHT = 0.88;

test('a fingertip moved slowly up the side visits seven rungs in order, each once, on either side', () => {
  for (const x of [0.1, RIGHT]) {
    const singer = new Singer();
    point(singer, 1, () => ({x, y: height(0)}));
    assert.equal(singer.state.rung, 0);
    const up = kinds(point(singer, 8, t => ({x, y: height(6 * t / 7.5)}), 1000), 'step');
    assert.deepEqual(up.map(e => e.to), [1, 2, 3, 4, 5, 6]);
    const down = kinds(point(singer, 8, t => ({x, y: height(6 - 6 * t / 7.5)}), 9000), 'step');
    assert.deepEqual(down.map(e => e.to), [5, 4, 3, 2, 1, 0]);
    assert.equal(singer.state.side, x < 0.5 ? -1 : 1);
  }
});

test('a hand that trembles on a boundary changes the rung at most once', () => {
  for (const edge of [0.5, 1.5, 3.5, 5.5]) {
    const singer = new Singer(), r = noise(11);
    const steps = kinds(point(singer, 20, () => ({x: RIGHT, y: height(edge + 0.2 * r())})), 'step').filter(e => e.t > 1000);
    assert.ok(steps.length <= 1, `${edge}: ${steps.length}`);
  }
});

test('a hand steps on the frame its finger arrives, and jumps in one step', () => {
  const singer = new Singer();
  point(singer, 1, () => ({x: RIGHT, y: height(1)}));
  const [step] = kinds(point(singer, 0.5, () => ({x: RIGHT, y: height(5)}), 1000), 'step');
  assert.ok(step.t - 1000 <= 2 * FRAME_MS, `${step.t - 1000} ms`);
  assert.equal(step.from, 1);
  assert.equal(singer.state.rung, 5);
});

test('without a hand the note stays, also when the hand drops away through the ladder', () => {
  const singer = new Singer();
  point(singer, 1, () => ({x: RIGHT, y: height(4)}));
  assert.equal(singer.state.rung, 4);
  // Down and out of the picture in a third of a second
  const y = height(4), events = point(singer, 1.5, t => y + 2 * t < 1 ? {x: RIGHT, y: y + 2 * t} : null, 1000);
  assert.deepEqual(kinds(events, 'step'), []);
  assert.equal(singer.state.rung, 4);
  assert.equal(singer.state.hand, false);
});

test('a hand before the face, or anywhere but at the sides, moves nothing', () => {
  const singer = new Singer();
  assert.deepEqual(point(singer, 3, t => ({x: 0.4 + 0.07 * t, y: height(6 * t / 3)})), []);
});

test('a hand lost for a moment keeps its place, and says nothing when it is back', () => {
  const singer = new Singer();
  point(singer, 1, () => ({x: RIGHT, y: height(4)}));
  assert.deepEqual(point(singer, 1, t => t > 0.4 && t < 0.55 ? null : {x: RIGHT, y: height(4)}, 1000), []);
});

test('the head may move as it likes: only the hand changes the note', () => {
  const {singer, now} = rested();
  assert.deepEqual(play(singer, 5, t => ({jaw: 0, smile: 0.05 * Math.sin(t)}), now), []);
  assert.equal(singer.state.rung, HOME);
});

test('a note held for four heartbeats blooms, then rings on each beat, at any heart rate, and starts over on a new rung', () => {
  for (const bpm of [60, 90]) {
    const {singer, now} = rested(), T = 60000 / bpm;
    play(singer, 1, () => ({jaw: 0.4}), now);
    const beat = k => singer.beat(now + 1000 + k * T).map(e => e.n ?? e.type);
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].flatMap(beat), ['bloom', 1, 2, 3]);
    const events = point(singer, 0.5, () => ({x: RIGHT, y: height(5)}), now + 1000 + 6.1 * T).map(e => e.type);
    assert.deepEqual(events, ['hand', 'wilt', 'step']);
    assert.equal(singer.state.held, 0);
    const later = now + 1600 + 6.1 * T;
    assert.deepEqual([0, 1, 2, 3].flatMap(k => singer.beat(later + k * T)).map(e => e.type), ['bloom']);
  }
});

test('without a heart a held note is only held: no bloom, no bells', () => {
  const {singer, now} = rested();
  assert.deepEqual(play(singer, 12, () => ({jaw: 0.4}), now).map(e => e.type), ['open']);
});

test('a shut mouth counts no beats', () => {
  const {singer, now} = rested();
  for (let k = 0; k < 8; k++) assert.deepEqual(singer.beat(now + 800 * k), []);
});
