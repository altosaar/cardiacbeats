import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FaceKit, OneEuro, yawOf} from '../src/gestures.js';
import {VirtualFace, KEYS} from '../src/pointer.js';
import {trace, MOVES, seeded} from './traces.js';

const run = (frames, kit = new FaceKit()) => frames.flatMap(f => kit.push(f.t, f.sample));
const hits = events => events.filter(e => e.type === 'hit').map(e => e.drum);

for (const drum of Object.keys(MOVES)) {
  test(`${drum}: one hit each and no companions, over noise, speed and phase`, () => {
    for (const fps of [30, 60, 24]) {
      for (let seed = 1; seed <= 40; seed++) {
        const moves = [0, 1, 2, 3].map(i => ({drum, at: 1500 + i * 1300 + seed * 3.7}));
        const got = hits(run(trace(moves, {ms: 7000, fps, seed})));
        assert.deepEqual(got, [drum, drum, drum, drum], `fps ${fps} seed ${seed}: ${got}`);
      }
    }
  });
}

test('a resting face that differs: the levels are its own', () => {
  const rest = {browInnerUp: 0.4, browOuterUpLeft: 0.35, browOuterUpRight: 0.35, jawOpen: 0.12, mouthSmileLeft: 0.3, mouthSmileRight: 0.3, eyeBlinkLeft: 0.25, eyeBlinkRight: 0.2};
  for (let seed = 1; seed <= 20; seed++) {
    const order = ['snare', 'tom', 'clap', 'hat', 'rim', 'openhat'];
    assert.deepEqual(hits(run(trace(order.map((drum, i) => ({drum, at: 1500 + 1300 * i})), {ms: 10000, seed, rest}))), order, `seed ${seed}`);
  }
});

test('a still face triggers nothing in ten minutes', () => {
  assert.deepEqual(run(trace([], {ms: 600000, seed: 5})), []);
});

test('a talking mouth, the jaw under 1 a second, gives no toms', () => {
  let n = 0;
  for (let seed = 1; seed <= 20; seed++) {
    // A triangle wave at 0.95/s, 0.05 to 0.55
    const jaw = t => { const u = (t / 1000 * 0.95 + seed * 0.13) % 1; return 0.05 + (u < 0.5 ? u : 1 - u); };
    n += hits(run(trace([], {ms: 30000, seed, jaw}))).length;
  }
  assert.equal(n, 0);
});

test('two real people at rest (recorded, 46 s each): blinks are hats, and nothing else sounds', async () => {
  const {pure09, pure10} = JSON.parse(await readFile(new URL('./still-faces.json', import.meta.url)));
  const play = rows => run(rows.map(([t, eyeBlinkLeft, eyeBlinkRight, jawOpen, b, s, mouthPucker]) => ({t: 1000 + t, sample: {yaw: 1,
    scores: {eyeBlinkLeft, eyeBlinkRight, jawOpen, browInnerUp: b, browOuterUpLeft: b, browOuterUpRight: b, mouthSmileLeft: s, mouthSmileRight: s, mouthPucker}}})));
  const a = play(pure09), b = play(pure10);
  assert.ok([...a, ...b].every(e => e.drum === 'hat'), JSON.stringify([...a, ...b].filter(e => e.drum !== 'hat')));
  // pure10 blinks 13 times, one or two of them barely; pure09 blinks once and then shuts both eyes for 4 s and 0.2 s
  assert.ok(b.length >= 9 && b.length <= 13, `${b.length}`);
  assert.ok(a.length >= 1 && a.length <= 3, `${a.length}`);
  const quiet = b.map(e => e.v).sort((x, y) => x - y)[b.length >> 1];
  assert.ok(quiet < 0.6, `a natural blink is a quiet hat: ${quiet}`);
});

test('looking down slowly is not a blink', () => {
  const f = trace([], {ms: 6000}).map(({t, sample}) => {
    const v = 0.7 * Math.min(1, Math.max(0, (t - 2500) / 500));
    Object.assign(sample.scores, {eyeBlinkLeft: v, eyeBlinkRight: v});
    return {t, sample};
  });
  assert.deepEqual(hits(run(f)), []);
});

test('a movement that is over between two frames but one is not skipped', () => {
  // 15 frames a second, a jaw up in 60 ms: one frame shut, the next open
  const moves = [{drum: 'tom', at: 2000, speed: 2}, {drum: 'tom', at: 3000, speed: 2}];
  for (let seed = 1; seed < 20; seed++) assert.deepEqual(hits(run(trace(moves, {ms: 5000, fps: 15, seed}))), ['tom', 'tom']);
});

test('two at once on purpose are two hits', () => {
  // Surprise: mouth and brows, both all the way
  const to = {jawOpen: 0.6, browInnerUp: 0.95, browOuterUpLeft: 0.95, browOuterUpRight: 0.95};
  let both = 0;
  for (let seed = 1; seed <= 20; seed++) both += new Set(hits(run(trace([{drum: 'tom', at: 2000, to}], {ms: 4000, seed})))).size === 2;
  assert.ok(both >= 18, `${both} of 20`);
});

test('velocity follows the speed of the movement', () => {
  // Over the phase of the camera's frames, which a movement of two or three frames depends on
  const v = (drum, how) => {
    let sum = 0;
    for (let i = 0; i < 30; i++) sum += run(trace([{drum, at: 2000 + 1.1 * i, ...how}], {ms: 4000, seed: i}))[0].v;
    return sum / 30;
  };
  for (const drum of ['tom', 'snare', 'hat', 'clap', 'rim']) {
    const [slow, usual, fast] = [0.6, 1, 1.6].map(speed => v(drum, {speed}));
    assert.ok(slow + 0.08 < usual && usual + 0.08 < fast, `${drum} ${slow} ${usual} ${fast}`);
  }
  // A light blink is quieter than a hard one
  assert.ok(v('hat', {scale: 0.75}) + 0.04 < v('hat', {scale: 1.1}));
});

test('a wink rings on its side until the eye opens', () => {
  const e = run(trace([{drum: 'openhat', at: 2000}], {ms: 4000}));
  assert.deepEqual(e.map(x => [x.type, x.side]), [['hit', 'left'], ['choke', 'left']]);
  assert.ok(e[1].t - e[0].t > 250, `${e[1].t - e[0].t}`);
});

test('a lost face ends the open hat, and one that comes back with its mouth open is silent', () => {
  const kit = new FaceKit(), frames = trace([{drum: 'openhat', at: 2000}], {ms: 2300}), t = frames.at(-1).t;
  assert.deepEqual(hits(run(frames, kit)), ['openhat']);
  assert.deepEqual(kit.push(t + 33, null).map(e => e.type), ['choke']);
  const open = trace([], {ms: 2000, jaw: () => 0.8, rest: {eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9, browInnerUp: 0.8}});
  for (const gap of [66, 1000]) assert.deepEqual(run(open.map(f => ({...f, t: f.t - 1000 + t + gap})), gap === 66 ? kit : new FaceKit()), []);
});

test('the head: turning moves no drum, and its controls are smooth and signed', () => {
  const kit = new FaceKit(), yaw = t => 12 * Math.sin(t / 600);
  let step = 0, prev = 0, top = 0;
  for (const f of trace([], {ms: 10000, yaw})) {
    assert.deepEqual(kit.push(f.t, f.sample), []);
    step = Math.max(step, Math.abs(kit.yaw - prev));
    top = Math.max(top, kit.yaw);
    prev = kit.yaw;
  }
  assert.ok(step < 0.15 && top > 0.8, `${step} ${top}`);
});

test('a turn beyond 18 degrees is known to hide the pulse, and is over under 14', () => {
  const kit = new FaceKit(), at = [];
  for (const f of trace([], {ms: 9000, noise: 0, yaw: t => t < 2000 ? 0 : t < 4000 ? 25 : t < 6000 ? 16 : 5})) { kit.push(f.t, f.sample); at.push([f.t - 1000, kit.turned]); }
  const was = ms => at.find(p => p[0] >= ms)[1];
  assert.deepEqual([1900, 3900, 5900, 8900].map(was), [false, true, true, false]);
});

test('the mouth is continuous: shut at rest, open when open, quick, and no tom when slow', () => {
  const kit = new FaceKit(), rows = [], jaw = t => 0.05 + 0.65 * Math.min(1, Math.max(0, (t - 2000) / 500)) - 0.65 * Math.min(1, Math.max(0, (t - 12000) / 500));
  let events = [];
  for (const f of trace([], {ms: 14000, noise: 0.02, jaw})) { events.push(...kit.push(f.t, f.sample)); rows.push([f.t - 1000, kit.mouth]); }
  const at = ms => rows.find(r => r[0] >= ms)[1], rest = rows.filter(r => r[0] < 1900).map(r => r[1]);
  assert.deepEqual(events, []);
  assert.ok(Math.max(...rest) < 0.03 && at(2650) > 0.85 && at(11900) > 0.8 && at(13500) < 0.05, `${Math.max(...rest)} ${at(2650)} ${at(11900)} ${at(13500)}`);
});

test('a wider pop is a wider tom', () => {
  const wide = to => { const kit = new FaceKit(); let w = 0; for (const f of trace([{drum: 'tom', at: 2000, to: {jawOpen: to}}], {ms: 2200, noise: 0})) { kit.push(f.t, f.sample); w = Math.max(w, kit.wide()); } return w; };
  assert.ok(wide(0.45) + 0.3 < wide(0.8));
});

test('the matrix: a nose to the left of the camera picture is to the right of the mirror', () => {
  const a = 20 * Math.PI / 180, m = s => [Math.cos(a), 0, -s * Math.sin(a), 0, 0, 1, 0, 0, s * Math.sin(a), 0, Math.cos(a), 0, 0, 0, -50, 1];
  assert.ok(Math.abs(yawOf(m(-1)) - 20) < 1e-9 && Math.abs(yawOf(m(1)) + 20) < 1e-9);
});

test('One Euro: steady when still, close when moving', () => {
  const f = new OneEuro(1.5, 0.06), r = seeded(3);
  let y = [];
  for (let i = 0; i < 200; i++) y.push(f.push(i * 33, r() - 0.5));
  assert.ok(Math.max(...y.slice(50)) - Math.min(...y.slice(50)) < 0.65);   // of 1
  for (let i = 200; i < 230; i++) y.push(f.push(i * 33, (i - 200) * 4));
  assert.ok(116 - y.at(-1) < 12, `${116 - y.at(-1)}`);
});

test('every key is one hit through the same detector, on the press', () => {
  const kit = new FaceKit(), face = new VirtualFace(seeded(9)), got = [];
  let sounded = [];
  const push = s => { const e = kit.push(s.t, s).filter(x => x.type === 'hit'); sounded.push(...e); return e.length > 0; };
  for (let i = 0; i < 60; i++) push(face.frame(16));
  let now = 0;
  for (let round = 0; round < 25; round++) {
    for (const [key, drum] of Object.entries(KEYS)) {
      sounded = [];
      face.press(drum, now, push);
      assert.deepEqual(sounded.map(e => e.drum), [drum], `${key} round ${round}`);
      got.push(sounded[0].v);
      now += 60 + 5 * round;
      face.release(drum, now, push);
      for (let i = 0; i < 3; i++) push(face.frame(16));
      assert.equal(sounded.length, 1, `${key} once`);
    }
  }
  assert.ok(Math.min(...got) > 0.1 && Math.max(...got) < 1 && new Set(got).size > 50, `${Math.min(...got)}..${Math.max(...got)}`);
});
