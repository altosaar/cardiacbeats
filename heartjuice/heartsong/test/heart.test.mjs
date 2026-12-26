// The heart's states, beats, depth and mood, on scripted pulses and on
// made-up model output through the root's own pipeline.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Heart, Reading, Simulated, Trace, artery, FAINT} from '../src/heart.js';

const STEP = 1000 / 60;
// Steps the heart from one time to another (ms); its beats, and the phases passed through
function run(heart, from, to, each = () => {}) {
  const beats = [], phases = [];
  for (let now = from; now < to; now += STEP) {
    each(now);
    const r = heart.step(now);
    beats.push(...r.beats.map(b => ({...b, now})));
    if (heart.status.phase !== phases.at(-1)) phases.push(heart.status.phase);
  }
  return {beats, phases};
}
const gaps = beats => beats.slice(1).map((b, i) => b.t - beats[i].t);

test('at 60 and at 90 BPM: one beat per period, ahead of its time, the first marked', () => {
  for (const bpm of [60, 90]) {
    const {beats} = run(new Heart(new Simulated({bpm})), 0, 20000);
    assert.ok(Math.abs(beats.length - 20 * bpm / 60) <= 1.5);
    for (const g of gaps(beats)) assert.ok(Math.abs(g - 60000 / bpm) < 1e-6);
    for (const b of beats) assert.ok(b.t - b.now > 50 && b.t - b.now <= 400 && Math.abs(b.period - 60 / bpm) < 1e-9);
    assert.deepEqual(beats.map(b => b.first).indexOf(true), 0);
    assert.equal(beats.filter(b => b.first).length, 1);
    assert.equal(beats[0].depth, 1);
  }
});

test('a rate that changes has reached the sound within three beats', () => {
  const source = new Simulated({bpm: 60}), heart = new Heart(source);
  const {beats} = run(heart, 0, 20000, now => source.set({bpm: now < 10000 ? 60 : 90}));
  const i = beats.findIndex(b => b.bpm === 90);
  assert.ok(beats[i].period < 1 && beats[i].t < 11500);
  for (const b of beats.slice(i + 2)) assert.ok(Math.abs(b.period - 2 / 3) < 1e-9);
});

test('coasting: the beats go on, the depth falls slowly to a third, and comes back', () => {
  const source = new Simulated({bpm: 72}), heart = new Heart(source);
  run(heart, 0, 5000);
  source.set({good: false});
  const out = run(heart, 5000, 20000);
  assert.deepEqual(out.phases, ['coasting']);
  const d = out.beats.map(b => b.depth);
  assert.ok(d[0] > 0.75 && Math.abs(d.at(-1) - FAINT) < 0.02);
  for (let i = 1; i < d.length; i++) assert.ok(d[i] < d[i - 1] && d[i - 1] - d[i] < 0.21);
  assert.ok(gaps(out.beats).every(g => Math.abs(g - 60000 / 72) < 1e-6));
  source.set({good: true});
  const back = run(heart, 20000, 30000);
  assert.deepEqual(back.phases, ['beating']);
  assert.ok(back.beats.at(-1).depth > 0.95 && back.beats[0].depth < 0.6);
});

test('the resting rate is the median of the first 30 s; the mood follows after three beats, and holds on the edge', () => {
  const source = new Simulated({bpm: 70}), heart = new Heart(source);
  assert.ok(run(heart, 0, 29000).beats.every(b => b.mood === 0));
  assert.equal(heart.status.rest, null);
  run(heart, 29000, 32000);
  assert.equal(heart.status.rest, 70);
  source.set({bpm: 84});
  const quick = run(heart, 32000, 42000).beats, at = quick.findIndex(b => b.mood === 1), fast = quick.findIndex(b => b.bpm === 84);
  assert.ok(at - fast >= 2 && at - fast <= 5, `${at - fast} beats after`);
  // 4 % over the rest: still quick, though it would not have become so
  source.set({bpm: 72.8});
  assert.equal(run(heart, 42000, 60000).beats.at(-1).mood, 1);
  source.set({bpm: 70});
  assert.equal(run(heart, 60000, 75000).beats.at(-1).mood, 0);
  source.set({bpm: 72.8});
  assert.equal(run(heart, 75000, 90000).beats.at(-1).mood, 0);
  source.set({bpm: 62});
  assert.equal(run(heart, 90000, 105000).beats.at(-1).mood, -1);
});

test('no pulse, no beats: a reading that never succeeds stays a reading', () => {
  const {beats, phases} = run(new Heart(new Simulated({bpm: 0})), 0, 60000);
  assert.deepEqual([beats.length, phases], [0, ['reading']]);
  assert.deepEqual(run(new Heart(new Simulated({bpm: 0, face: false})), 0, 1000).phases, ['looking']);
});

// ME-rPPG's output for a heart at bpm, frame by frame, as the model worker sends it
function camera(heart, {bpm = 72, noise = 0, face = () => true, still = () => true} = {}) {
  let next = 0, s = 9;
  const r = () => 2 * ((s = (s * 16807) % 2147483647) / 2147483647) - 1;
  return now => {
    while (next <= now) {
      const p = (next / 60000 * bpm) % 1, clean = Math.exp(-0.5 * ((p - 0.5) / 0.13) ** 2);
      heart.source.sample(next, face(next) ? (still(next) ? clean : 0) + (still(next) ? noise : 3) * r() : null, now);
      next += 1000 / 30;
    }
  };
}

test('the real path: looking, reading for ten seconds without a beat, then beating at the heart\'s rate and time', () => {
  const heart = new Heart(new Reading());
  assert.deepEqual(run(heart, 0, 500).phases, ['looking']);
  const fresh = new Heart(new Reading()), {beats, phases} = run(fresh, 0, 40000, camera(fresh, {noise: 0.1}));
  assert.deepEqual(phases, ['reading', 'beating']);
  assert.ok(beats[0].now > 9900 && beats[0].now < 11500, `${beats[0].now}`);
  const T = 60000 / 72, late = beats.slice(10).map(b => ((b.t - T / 2) % T + 1.5 * T) % T - T / 2);
  assert.ok(late.every(v => Math.abs(v) < 40), late.map(Math.round).join(' '));
  assert.ok(Math.abs(fresh.status.bpm - 72) < 1);
});

test('the real path: no beat before a window has passed the gate, however long that takes', () => {
  // Restless for 25 s, then still
  const heart = new Heart(new Reading()), feed = camera(heart, {noise: 0.1, still: t => t > 25000});
  let first = null, passed = null;
  for (let now = 0; now < 45000; now += STEP) {
    feed(now);
    if (heart.source.pipe.last?.gate.good) passed ??= now;
    if (heart.step(now).beats.length) first ??= now;
  }
  assert.ok(passed > 25000, `a window of noise passed at ${passed} ms`);
  assert.ok(first >= passed && first < passed + 1500, `${first}, ${passed}`);
});

test('the real path: a face hidden for 8 s: the beats go on from memory, and the reading comes back', () => {
  const heart = new Heart(new Reading());
  const {beats, phases} = run(heart, 0, 45000, camera(heart, {noise: 0.1, face: t => t < 20000 || t > 28000}));
  assert.deepEqual(phases, ['reading', 'beating', 'coasting', 'beating']);
  assert.ok(Math.max(...gaps(beats)) < 60000 / 72 + 60);
});

test('the real path: windows full of noise do not move the rate', () => {
  const heart = new Heart(new Reading()), {beats} = run(heart, 0, 60000, camera(heart, {noise: 0.1, still: t => t < 20000 || t > 40000}));
  for (const b of beats.filter(b => b.t > 15000)) assert.ok(Math.abs(60 / b.period - 72) < 72 * 0.07, `${(60 / b.period).toFixed(1)} BPM at ${(b.t / 1000).toFixed(0)} s`);
  assert.equal(heart.status.phase, 'beating');
});

test('the real path: a heart that climbs from 66 to 86 in twenty seconds is followed, and turns the mood', () => {
  const heart = new Heart(new Reading()), rate = t => 66 + 20 * Math.min(1, Math.max(0, (t - 45000) / 20000)), truth = [];
  let next = 0, phase = 0, i = 0, s = 5;
  const {beats} = run(heart, 0, 85000, now => {
    for (; next <= now; next = ++i * 1000 / 30) {
      phase += rate(next) / 60 / 30;
      if (Math.floor(phase + 0.5) > truth.length) truth.push(next);
      s = (s * 16807) % 2147483647;
      heart.source.sample(next, Math.exp(-0.5 * (((phase % 1) - 0.5) / 0.13) ** 2) + 0.1 * (2 * s / 2147483647 - 1), now);
    }
  });
  const at = t => { const b = beats.filter(b => b.t > t - 3000 && b.t < t); return 60000 * (b.length - 1) / (b.at(-1).t - b[0].t); };
  for (const t of [40000, 55000, 65000, 75000, 85000]) assert.ok(Math.abs(at(t) - rate(t)) < 7, `${at(t).toFixed(1)} for ${rate(t)} at ${t / 1000} s`);
  assert.equal(beats.at(-1).mood, 1);
  assert.ok(beats.find(b => b.mood === 1).t < 62000);
});

test('the real path: whoever comes back after 15 s is read anew', () => {
  const heart = new Heart(new Reading());
  let stopped = 0;
  const feed = camera(heart, {noise: 0.1, face: t => t < 15000 || t > 35000}), phases = [];
  let first = 0;
  for (let now = 0; now < 50000; now += STEP) {
    feed(now);
    const r = heart.step(now);
    stopped += r.stopped;
    first += r.beats.filter(b => b.first).length;
    if (heart.status.phase !== phases.at(-1)) phases.push(heart.status.phase);
  }
  assert.deepEqual(phases, ['reading', 'beating', 'coasting', 'looking', 'reading', 'beating']);
  assert.deepEqual([stopped, first], [1, 2]);
});

test('the drawn wave: up in 35 ms, down before the next beat, no step from beat to beat', () => {
  for (const T of [0.5, 2 / 3, 1, 1.3]) {
    assert.ok(Math.abs(artery(35, T) - 1) < 1e-9);
    assert.ok(artery(1000 * T - 1, T) < 1e-9);
    for (let u = 0; u < 1000 * T; u++) assert.ok(Math.abs(artery(u + 1, T) - artery(u, T)) < 0.05);
  }
  const trace = new Trace();
  assert.equal(trace.at(5), 0);
  for (const t of [1000, 2000, 2900]) trace.push({t, period: 0.95, depth: 0.5});
  assert.ok(Math.abs(trace.at(2035) - 0.5) < 1e-9);
  // Beyond the last beat known, on at its rate
  assert.ok(Math.abs(trace.at(2900 + 950 + 35) - 0.5) < 1e-9);
  assert.equal(trace.around(2500)[1].t, 2900);
});

test('a slow output: the beats, made up or real, are given out that much sooner', () => {
  for (const [source, feed] of [[new Simulated({bpm: 72}), null], [new Reading(), true]]) for (const latency of [0, 168, 300]) {
    const heart = new Heart(source), leads = [];
    source.reset();
    const each = feed && camera(heart, {});
    for (let now = 0; now < 30000; now += 1000 / 60) {
      each?.(now);
      for (const b of heart.step(now, latency).beats) leads.push(b.t - now);
    }
    assert.ok(Math.min(...leads) >= latency + 59.9, `the soonest ${Math.min(...leads)} at ${latency}`);
    const later = leads.slice(3);
    assert.ok(later.length > 15);
    assert.ok(Math.min(...later) > latency + 250 && Math.max(...later) <= latency + 400, `${Math.min(...later)} to ${Math.max(...later)} at ${latency}`);
  }
});

test('the real path: wherever in a beat the reading is done, the first beat is not too late to send', () => {
  for (const latency of [0, 170]) for (let k = 0; k < 12; k++) {
    const heart = new Heart(new Reading()), each = camera(heart, {}), leads = [];
    for (let now = 0; now < 16000; now += STEP) {
      each(now);
      if (now < 10500 + 70 * k) continue;      // the page comes round to it only now
      for (const b of heart.step(now, latency).beats) leads.push(b.t - now);
    }
    assert.ok(leads.length >= 4 && Math.min(...leads) >= latency + 59.9, `${Math.min(...leads)} at ${latency}, ${k}`);
  }
});
