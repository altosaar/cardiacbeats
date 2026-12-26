// The singer on made-up faces: every gesture found once, nothing found on a
// still one.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Singer, headAngles, HOME, STEP_DEG} from '../src/gestures.js';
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

test('the head matrix gives back its angles', () => {
  for (const a of [{pitch: 12, yaw: -20, roll: 15}, {pitch: -9, yaw: 5, roll: -20}]) {
    const got = headAngles(puppet(a).matrix);
    for (const k of Object.keys(a)) assert.ok(Math.abs(got[k] - a[k]) < 1e-9, k);
  }
});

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

test('a mouth at rest, with a jitter of 0.03 and a wandering head, does nothing in a minute', () => {
  for (const jaw of [0, 0.05, 0.1]) {
    const r = noise(jaw * 100 + 3), singer = new Singer();
    const events = play(singer, 60, () => ({jaw: Math.max(0, jaw + 0.03 * r()), pitch: 0.5 * r(), yaw: r(), roll: r(), brow: 0.1 + 0.05 * r(), smile: 0.05 + 0.05 * r()}));
    assert.deepEqual(events.map(e => e.type), ['face']);
  }
});

test('a mouth held at the level does not flutter', () => {
  const {singer, now} = rested(), r = noise(5);
  const events = play(singer, 10, () => ({jaw: 0.12 + 0.015 * r()}), now);
  assert.ok(kinds(events, 'open').length <= 1 && !kinds(events, 'close').length);
});

test('the head swept slowly visits seven rungs in order, each once', () => {
  const {singer, now} = rested();
  play(singer, 2, t => ({pitch: -11 * Math.min(1, t)}), now);
  assert.equal(singer.state.rung, 0);
  const up = kinds(play(singer, 14, t => ({pitch: -11 + 31 * t / 14}), now + 2000), 'step');
  assert.deepEqual(up.map(e => e.to), [1, 2, 3, 4, 5, 6]);
  const down = kinds(play(singer, 14, t => ({pitch: 20 - 31 * t / 14}), now + 16000), 'step');
  assert.deepEqual(down.map(e => e.to), [5, 4, 3, 2, 1, 0]);
});

test('jitter of half a degree on a boundary changes the rung at most once', () => {
  for (const edge of [-1.5, -0.5, 0.5, 1.5, 2.5, 3.5]) for (const offset of [0, 1, -1]) {
    // Singing, so that the resting pose stays where it is
    const {singer, now} = rested(), r = noise(11);
    play(singer, 1, () => ({jaw: 0.4}), now);
    const events = play(singer, 20, () => ({jaw: 0.4, pitch: edge * STEP_DEG + offset + 0.5 * r()}), now + 1000);
    // From E4 the way there may pass other rungs: count after the first second
    assert.ok(kinds(events, 'step').filter(e => e.t > now + 2000).length <= 1, `${edge}`);
  }
});

test('a head thrown up between two frames arrives in one step that says where it came from', () => {
  const {singer, now} = rested();
  const steps = kinds(play(singer, 1, t => ({pitch: t < 0.3 ? 0 : 16}), now), 'step');
  assert.equal(steps[0].from, HOME);
  assert.equal(singer.state.rung, 6);
  assert.ok(steps[0].t - now - 300 < 2.1 * FRAME_MS, `${steps[0].t - now - 300} ms`);
  steps.forEach((e, i) => assert.equal(e.from, i ? steps[i - 1].to : HOME));
});

test('the head rests on E4 however it is held, and the rest follows only a shut mouth', () => {
  const {singer, now} = rested({pitch: -13, yaw: 8, roll: 4});
  assert.equal(singer.state.rung, HOME);
  assert.ok(Math.abs(singer.state.pitch) < 0.1 && singer.state.vib === 0 && Math.abs(singer.state.pan) < 0.01);
  // Open, 6° up for 20 s: still 6° up. Shut: some of it is forgotten
  play(singer, 20, () => ({pitch: -7, yaw: 8, roll: 4, jaw: 0.4}), now);
  assert.ok(Math.abs(singer.state.pitch - 6) < 0.2, `${singer.state.pitch}`);
  play(singer, 20, () => ({pitch: -7, yaw: 8, roll: 4}), now + 20000);
  assert.ok(Math.abs(singer.state.pitch - 6 / Math.E) < 0.3, `${singer.state.pitch}`);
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

test('a note held for 2 s blooms, then rings every second, and starts over on a new rung', () => {
  const {singer, now} = rested();
  const events = play(singer, 9, t => ({jaw: t < 8.5 ? 0.4 : 0, pitch: t < 5.2 ? 0 : 5}), now).filter(e => e.type !== 'open');
  assert.deepEqual(events.map(e => e.type), ['bloom', 'bell', 'bell', 'bell', 'wilt', 'step', 'bloom', 'bell', 'wilt', 'close']);
  assert.ok(Math.abs(events[0].t - now - 2000) <= FRAME_MS + 1);
  assert.deepEqual(kinds(events, 'bell').map(e => e.n), [1, 2, 3, 1]);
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
