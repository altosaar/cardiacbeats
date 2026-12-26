import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Heart, GLIDE_BEATS} from '../src/heart.js';
import {SimPulse, CameraPulse} from '../src/pulse.js';
import {Game} from '../src/game.js';
import {frame, shot, ASPECT} from './script.js';

// Beats at a steady rate from t0, each committed 400 ms ahead; returns the last one's time
function feed(heart, bpm, seconds, t0 = 0, more = {}) {
  let t = t0;
  const out = [];
  for (; t < t0 + 1000 * seconds; t += 60000 / bpm) out.push(...heart.commit({t, bpm, ...more}, t - 400));
  return Object.assign(out, {next: t});
}
const near = (a, b, e) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b} ± ${e}`);

test('at 60: 0, +50 and −60 ms are heartshots, ±100 near, ±200 plain', () => {
  const heart = new Heart();
  feed(heart, 60, 6);
  assert.deepEqual([0, 50, -60, 70, -70, 100, -100, 140, 141, 200, -200, 500].map(d => heart.judge(4000 + d).shot), [2, 2, 2, 2, 2, 1, 1, 1, 0, 0, 0, 0]);
  assert.equal(heart.judge(3950).off, -50);
});

test('the same through the hands: a release on a beat, in a frame between beats', () => {
  for (const [d, want] of [[0, 2], [50, 2], [-60, 2], [100, 1], [-100, 1], [200, 0], [-200, 0]]) {
    const game = new Game(ASPECT);
    for (let t = 0; t < 7000; t += 1000) game.beat({t, bpm: 60}, t - 400);
    // 30 frames a second; the gap goes from 0.14 to 0.55 in the frame that lets go, and crosses 0.4 at 63 % of it
    const poses = shot({dy: 2}), at = poses.findIndex((p, i) => i > 5 && p.gap >= 0.4), shift = 4000 + d - (poses[at].t - 0.366 * 1000 / 30);
    const launch = poses.flatMap(p => game.frame(p.t + shift, frame([p]))).find(e => e.type === 'launch');
    near(launch.off, d, 1);
    assert.equal(launch.shot, want, `${d}`);
  }
});

test('nothing before the first beat: no ring, no heartshot; and after it both', () => {
  const heart = new Heart();
  assert.equal(heart.phase(100), null);
  assert.equal(heart.judge(100).shot, 0);
  heart.commit({t: 1000, bpm: 60}, 600);
  assert.equal(heart.phase(900), null);
  assert.equal(heart.judge(960).shot, 0);
  assert.ok(heart.phase(1010).u < 0.02);
  assert.equal(heart.judge(1030).shot, 2);
  assert.equal(heart.judge(1990).shot, 2, 'the next is foreseen before it is committed');
});

test('the climb: four in a row count 1 2 3 4; near holds it, plain ends it', () => {
  const heart = new Heart();
  feed(heart, 60, 20);
  const go = t => { const {climb, ended} = heart.shoot(t); return [climb, ended]; };
  assert.deepEqual([17000, 18010, 18980, 20000].map(go), [[1, 0], [2, 0], [3, 0], [4, 0]]);
  assert.deepEqual(go(19100), [0, 0]);
  assert.equal(heart.streak, 4);
  assert.deepEqual(go(19500), [0, 4]);
  assert.deepEqual(go(19000), [1, 0]);
});

test('the ring closes on every beat, at 60 and at 90, and never jumps', () => {
  for (const bpm of [60, 90]) {
    const heart = new Heart(), T = 60000 / bpm;
    const beats = Array.from({length: 12}, (_, i) => ({t: i * T, bpm}));
    let last = null, k = 0;
    for (let now = 0; now < 10 * T; now += 5) {
      while (k < beats.length && beats[k].t <= now + 400) heart.commit(beats[k++], now);
      const p = heart.phase(now);
      if (last && p.prev === last.prev) assert.ok(p.u >= last.u && p.u - last.u < 0.03, `${last.u} → ${p.u}`);
      if (last && p.prev !== last.prev) assert.ok(last.u > 0.98 && p.u < 0.02, `${last.u} → ${p.u}`);
      last = p;
    }
  }
});

test('a rate that changes is followed at the next beat, bending and not jumping', () => {
  const heart = new Heart(), times = [];
  let t = 0;
  for (let i = 0; i < 16; i++) { times.push({t, bpm: i < 8 ? 60 : 90}); t += i < 7 ? 1000 : 60000 / 90; }
  let k = 0, last = null;
  const closes = [];
  for (let now = 0; now < times.at(-2).t; now += 2) {
    while (k < times.length && times[k].t <= now + 400) heart.commit(times[k++], now);
    const p = heart.phase(now);
    if (last && p.prev !== last.prev) closes.push([p.prev, last.u]);
    else if (last) assert.ok(p.u - last.u < 0.02);
    last = p;
  }
  assert.deepEqual(closes.map(c => c[0]), times.slice(1, 1 + closes.length).map(b => b.t));
  assert.ok(closes.every(c => c[1] > 0.97), `${closes}`);
});

test('beats that stop: the ring goes, nothing counts; when they come back so does it', () => {
  const heart = new Heart();
  const {next} = feed(heart, 60, 10);
  assert.equal(heart.phase(next + 2000), null);
  assert.equal(heart.judge(next + 3000).shot, 0);
  feed(heart, 60, 4, next + 5000);
  assert.equal(heart.judge(next + 7000).shot, 2);
  assert.ok(heart.phase(next + 7100).u < 0.15);
});

test('from memory: ring and heartshots go on, but the rates do not learn from it', () => {
  const heart = new Heart(), {next} = feed(heart, 60, 35);
  const rest = heart.rest, running = heart.running;
  const after = feed(heart, 50, 30, next, {good: false, sure: 0.3});
  assert.equal(heart.rest, rest);
  assert.equal(heart.running, running);
  assert.equal(heart.level, 0);
  assert.equal(heart.phase(after.next - 1000).good, false);
  assert.equal(heart.judge(after.next - 1200).shot, 2);
});

test('rest is the median of the first 30 s; 6 under it is level −2, reached over eight beats', () => {
  const heart = new Heart(), first = feed(heart, 72, 34);
  near(heart.rest, 72, 0.01);
  assert.equal(heart.settle, 0);
  const events = feed(heart, 66, 40, first.next), change = events.filter(e => e.type === 'level');
  assert.ok(change.length >= 1 && change.at(-1).to === -2, JSON.stringify(change));
  assert.equal(heart.settle, -2);
  // Every beat moves the room by an eighth of the step at most
  const s = events.filter(e => e.type === 'beat').map(e => e.settle);
  s.slice(1).forEach((v, i) => assert.ok(s[i] - v >= 0 && s[i] - v <= 2 / GLIDE_BEATS + 1e-9));
  const from = events.findIndex(e => e.type === 'level' && e.to === -2), beats = events.slice(from).filter(e => e.type === 'beat');
  assert.equal(beats.findIndex(b => b.settle === -2), GLIDE_BEATS - 1, 'the eighth beat after the change was announced');
});

test('levels: every 3 BPM one, two at most, and no flutter at their edge', () => {
  for (const [bpm, level] of [[70, 0], [73, 1], [76, 2], [84, 2], [67, -1], [64, -2], [58, -2]]) {
    const heart = new Heart(), {next} = feed(heart, 70, 31);
    feed(heart, bpm, 45, next);
    assert.equal(heart.level, level, `${bpm}`);
  }
  const heart = new Heart();
  let {next} = feed(heart, 70, 31), changes = 0;
  for (let i = 0; i < 8; i++) { const e = feed(heart, i % 2 ? 71.2 : 71.7, 16, next); next = e.next; changes += e.filter(x => x.type === 'level').length; }
  assert.ok(changes <= 1, `${changes}`);
});

test('each beat lands once in the picture', () => {
  const heart = new Heart();
  feed(heart, 90, 4);
  assert.equal(heart.landed(2010).length, 4);
  assert.equal(heart.landed(2020).length, 0);
  assert.equal(heart.landed(2700).length, 1);
});

test('a simulated pulse says that it is one, waits as told, and follows a new rate within two beats', () => {
  const sim = new SimPulse({bpm: 60, read: 5}, 0), beats = [];
  assert.equal(sim.read(2500).state, 'reading');
  near(sim.read(2500).fill, 0.5, 1e-9);
  for (let now = 0; now < 20000; now += 16) { if (now === 9600) sim.set({bpm: 90}); beats.push(...sim.advance(now).map(b => b.t)); }
  assert.ok(beats[0] > 5000 && sim.read(9000).simulated && sim.read(9000).state === 'beating');
  const after = beats.filter(t => t > 9600).map((t, i, a) => a[i + 1] - t).slice(1, -1);
  after.forEach(d => near(d, 666.7, 0.1));
});

test('the face’s pulse: looking, reading, beating, from memory, and back, on a made-up signal', () => {
  const pulse = new CameraPulse(), states = [], heart = new Heart();
  let beats = 0, firstAt = null;
  assert.equal(pulse.read(0).state, 'looking');
  // 72 a minute; the face is gone from 20 to 26 s
  for (let i = 0; i < 45 * 30; i++) {
    const t = i * 1000 / 30, gone = t > 20000 && t < 26000;
    pulse.sample(t, gone ? null : Math.sin(2 * Math.PI * 1.2 * t / 1000), t + 40);
    for (const b of pulse.advance(t + 40)) { heart.commit(b, t + 40); beats++; firstAt ??= t; }
    const {state} = pulse.read(t + 40);
    if (states.at(-1) !== state) states.push(state);
    if (t > 23000 && t < 25900) { assert.equal(state, 'coasting'); assert.ok(pulse.read(t).bpm > 65); }
  }
  assert.deepEqual(states, ['reading', 'beating', 'coasting', 'beating']);
  assert.ok(firstAt > 9500 && firstAt < 11500, `${firstAt}`);
  near(60000 / heart.beats.at(-1).T, 72, 1);
  assert.ok(beats > 38);
});

// ME-rPPG's output as a clean wave, then as noise with a faster wave in it
const noisy = (t, from) => t < from ? Math.sin(2 * Math.PI * 1.2 * t / 1000) : 0.6 * Math.sin(2 * Math.PI * 1.9 * t / 1000) + 3 * Math.sin(t * t * 0.00137) + 2 * Math.sin(t * 0.0431 + 5 * Math.sin(t * 0.0017));

test('windows that fail the gate do not steer the beat, and it keeps near the last good rate', () => {
  const pulse = new CameraPulse(), beats = [];
  for (let i = 0; i < 60 * 30; i++) {
    const t = i * 1000 / 30;
    pulse.sample(t, noisy(t, 20000), t + 40);
    beats.push(...pulse.advance(t + 40));
  }
  assert.ok(pulse.windows.good < pulse.windows.all - 15, `${pulse.windows.good} of ${pulse.windows.all}`);
  beats.slice(1).forEach((b, i) => { near(b.bpm, 72, 5); near(60000 / (b.t - beats[i].t), 72, 12); });
});

test('beats are known 200 ms and the output’s latency ahead, the first one too', () => {
  for (const latency of [0, 250]) for (let phase = 0; phase < 6.2; phase += 0.7) {
    const pulse = new CameraPulse(), leads = [];
    pulse.latency = latency;
    for (let i = 0; i < 20 * 30; i++) {
      const t = i * 1000 / 30;
      pulse.sample(t, Math.sin(2 * Math.PI * 1.2 * t / 1000 + phase), t + 40);
      leads.push(...pulse.advance(t + 40).map(b => b.t - t - 40));
    }
    // A later one may be moved nearer, by its phase's correction
    assert.ok(leads.length > 8 && leads[0] >= 200 + latency && Math.min(...leads) >= 100 + latency && Math.max(...leads) <= 400 + latency, `${Math.min(...leads)} ${Math.max(...leads)}`);
  }
});
