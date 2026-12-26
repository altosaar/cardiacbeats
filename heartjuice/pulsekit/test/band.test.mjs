import test from 'node:test';
import assert from 'node:assert/strict';
import {Band, STEPS, POCKET_MS, AHEAD_MS, bellNote} from '../src/band.js';
import {Heart, SimHeart} from '../src/heart.js';
import {Mapping, RANGE_DB, VOICE, REWARD} from '../src/mapping.js';
import {FaceKit} from '../src/gestures.js';
import {trace, seeded} from './traces.js';
import {popScale, beatScale} from '../src/view.js';

// Beats at the rates given, [[bpm, how many], ...], from t: [{t, bpm}], bpm being the interval to the next
function stream(parts, t = 10000) {
  const out = [];
  for (const [bpm, n] of parts) for (let i = 0; i < n; i++) { out.push({t, bpm}); t += 60000 / bpm; }
  return out;
}
// The page's loop at 60 Hz: each beat is known 400 ms ahead. Returns the notes, and every step where it was settled
function play(beats, {band = new Band(), sure = 1, coasting = () => false, each = () => {}, ahead = 400} = {}) {
  const queue = [...beats], notes = [], steps = new Map(), end = beats.at(-1).t;
  for (let now = beats[0].t - 500; now < end; now += 1000 / 60) {
    while (queue.length && queue[0].t <= now + ahead) { const b = queue.shift(); band.beat({...b, sure, coasting: coasting(b.t)}); }
    notes.push(...band.schedule(now));
    for (const s of band.grid) if (s.sent) { assert.ok(!steps.has(s.n) || steps.get(s.n) === s.t, 'a settled step does not move'); steps.set(s.n, s.t); }
    each(now, band);
  }
  return {band, notes, steps: [...steps].map(([n, t]) => ({n, t})).sort((a, b) => a.n - b.n)};
}
// How far each step is from dividing its beat's interval in four
const offGrid = (steps, beats) => steps.flatMap(({n, t}) => {
  const k = n >> 2, a = beats[k]?.t, b = beats[k + 1]?.t;
  return b === undefined ? [] : [t - (a + (n % 4) * (b - a) / 4)];
});

test('at 60 and then 90 BPM the steps divide each interval in four, with no jump at the change', () => {
  const beats = stream([[60, 12], [90, 16]]), {steps} = play(beats);
  assert.equal(steps.length, 4 * 28 - 4 + 1, 'every step once');
  const off = offGrid(steps, beats).map(Math.abs);
  assert.ok(Math.max(...off) < 0.01, `${Math.max(...off)} ms`);
  steps.slice(1).forEach((s, i) => assert.ok(s.t > steps[i].t));
});

test('a beat that comes earlier or later than predicted: the open steps are spread anew', () => {
  // Each beat off its prediction by up to ±60 ms, as after a new window
  const r = seeded(4), beats = [];
  for (let i = 0, t = 1000; i < 120; i++) { beats.push({t, bpm: 72}); t += 60000 / 72 + 120 * (r() - 0.5); }
  const {steps} = play(beats), off = offGrid(steps, beats).map(Math.abs);
  assert.ok(Math.max(...off) <= 30, `${Math.max(...off)} ms`);
  const gaps = steps.slice(1).map((s, i) => s.t - steps[i].t);
  assert.ok(Math.min(...gaps) > 100, `never two steps on top of each other: ${Math.min(...gaps)}`);
});

// The whole path: a made-up pulse through ME-rPPG's windows and the beat filter
function live(ms, script, each = () => {}) {
  const heart = new Heart(), sim = new SimHeart(60), band = new Band(), beats = [], notes = [], steps = new Map(), modes = [];
  for (let now = 1000; now < ms; now += 1000 / 60) {
    script(now, sim);
    for (const {t, v} of sim.samples(now)) heart.sample(t, v, now);
    for (const b of heart.advance(now)) { beats.push(b); band.beat(b); }
    const s = heart.pipe.filter.state(now);
    if (s.haveRate) band.predict(s.bpm);
    notes.push(...band.schedule(now));
    for (const g of band.grid) if (g.sent) steps.set(g.n, g.t);
    modes.push([now, heart.state(now).mode]);
    each(now, {heart, band, sim});
  }
  return {heart, sim, band, beats, notes, modes, steps: [...steps].map(([n, t]) => ({n, t})).sort((a, b) => a.n - b.n)};
}
const modeAt = (r, t) => r.modes.find(m => m[0] >= t)[1];

test('through the beat filter, 60 to 90 BPM in 40 s: beats on the heart, steps within 35 ms, the tempo is the heart rate', () => {
  const r = live(85000, (now, sim) => { sim.bpm = 60 + 30 * Math.min(1, Math.max(0, (now - 25000) / 40000)); });
  const near = r.beats.filter(b => b.t < 84000).map(b => r.sim.beats.reduce((m, u) => Math.abs(u - b.t) < Math.abs(m) ? u - b.t : m, Infinity));
  if (process.env.SHOW) console.log(near.map(v => v.toFixed(0)).join(' '), 'steps', Math.max(...offGrid(r.steps, r.beats).map(Math.abs)));
  assert.ok(Math.max(...near.map(Math.abs)) < 70, `kick to true beat, at most ${Math.max(...near.map(Math.abs)).toFixed(0)} ms`);
  const off = offGrid(r.steps, r.beats).map(Math.abs);
  // The filter's own correction as the change sets in, 63 ms on one beat, is the most there is
  assert.ok(Math.max(...off) < 35, `${Math.max(...off)} ms`);
  const late = r.beats.filter(b => b.t > 78000);
  assert.ok(Math.abs(late.at(-1).bpm - 90) < 1.5, `${late.at(-1).bpm}`);
  // Every beat is a beat of the bar
  r.beats.slice(1).forEach((b, i) => assert.ok(b.t - r.beats[i].t > 550 && b.t - r.beats[i].t < 1100));
});

test('before the first good window there is no beat and no bed; a noisy window gives none either', () => {
  const quiet = live(9500, () => {});
  assert.deepEqual([quiet.beats.length, quiet.notes.length, modeAt(quiet, 5000)], [0, 0, 'reading']);
  // Noise and a hidden face
  const noise = live(40000, (now, sim) => { sim.noise = 40; });
  assert.ok(noise.beats.length === 0 || noise.heart.pipe.solid);
  const none = live(20000, (now, sim) => { sim.face = false; });
  assert.deepEqual([none.beats.length, none.notes.length, modeAt(none, 15000)], [0, 0, 'looking']);
});

test('the four states: looking, reading, beating, coasting, and back; the beats never stop once they are there', () => {
  const r = live(60000, (now, sim) => { sim.face = now > 3000 && !(now > 25000 && now < 32000); });
  assert.deepEqual([2000, 8000, 16000, 30000, 38000, 50000].map(t => modeAt(r, t)), ['looking', 'reading', 'beating', 'coasting', 'coasting', 'beating']);
  assert.ok(r.beats[0].first && r.beats.filter(b => b.first).length === 1 && r.beats[0].t > 12500);
  r.beats.slice(1).forEach((b, i) => assert.ok(Math.abs(b.t - r.beats[i].t - 1000) < 120, `${b.t - r.beats[i].t}`));
  const sure = t => r.beats.find(b => b.t > t).sure;
  assert.ok(sure(22000) > 0.8 && sure(31000) < 0.4 && sure(52000) > 0.8, `${sure(22000)} ${sure(31000)} ${sure(52000)}`);
  // From memory: the bass alone
  const memory = r.notes.filter(n => n.t > 30500 && n.t < 41000);
  assert.ok(memory.length >= 2 && memory.every(n => n.kind === 'bass'), `${memory.map(n => n.kind)}`);
  assert.ok(r.notes.some(n => n.kind === 'shaker' && n.t > 48000), 'the shaker is back');
});

test('a heart just found is beating, not coasting, though the next window is weak', () => {
  const heart = new Heart(), sim = new SimHeart(70), modes = [];
  for (let now = 1000; now < 14000; now += 1000 / 60) {
    for (const {t, v} of sim.samples(now)) heart.sample(t, v, now);
    // As on a recording: the readings fail as soon as the first window has passed
    heart.good = () => false;
    heart.advance(now);
    if (heart.alive) modes.push(heart.state(now).mode);
  }
  assert.equal(modes[0], 'beating');
  assert.equal(modes[60], 'beating');
  assert.equal(modes.at(-1), 'coasting');
});

test('on an output 170 ms late (Bluetooth), the bed is sent in time and the grid stays even', () => {
  const heart = new Heart(), sim = new SimHeart(60), band = new Band(), beats = [], steps = new Map();
  let least = Infinity, first = null;
  for (let now = 1000; now < 60000; now += 1000 / 60) {
    sim.bpm = 60 + 30 * Math.min(1, Math.max(0, (now - 25000) / 30000));
    for (const {t, v} of sim.samples(now)) heart.sample(t, v, now);
    for (const b of heart.advance(now, 170)) { first ??= b.t - now; beats.push(b); band.beat(b); }
    const s = heart.pipe.filter.state(now);
    if (s.haveRate) band.predict(s.bpm);
    for (const n of band.schedule(now, 170)) least = Math.min(least, n.t - now);
    for (const g of band.grid) if (g.sent) steps.set(g.n, g.t);
  }
  assert.ok(first >= 240, `first beat ${first}`);
  assert.ok(least > 170, `a note sent ${least.toFixed(0)} ms ahead`);
  const off = Math.max(...offGrid([...steps].map(([n, t]) => ({n, t})).sort((a, b) => a.n - b.n), beats).map(Math.abs));
  if (process.env.SHOW) console.log('bluetooth: least lead', least, 'off grid', off);
  assert.ok(off < 45, `${off} ms off the grid`);
});

test('the first beat is always known 200 ms ahead or more', () => {
  for (let phase = 0; phase < 1; phase += 0.07) {
    let lead = null;
    const heart = new Heart(), sim = new SimHeart(72);
    sim.phase = phase;
    for (let now = 1000; now < 14000 && lead === null; now += 1000 / 60) {
      for (const {t, v} of sim.samples(now)) heart.sample(t, v, now);
      const [b] = heart.advance(now);
      if (b) { assert.ok(b.first); lead = b.t - now; }
    }
    assert.ok(lead >= 200, `${lead}`);
  }
});

test('on a sixteenth of the heart is in the pocket, 70 ms off is not', () => {
  for (const [off, want] of [[0, true], [POCKET_MS - 1, true], [1 - POCKET_MS, true], [70, false], [-70, false]]) {
    const beats = stream([[72, 12]]), hits = [];
    // Judged as the camera reports it: 40 ms after it happened
    play(beats, {each: (now, band) => {
      const n = hits.length, k = 4 + n, at = beats[k >> 2]?.t + (k % 4) * 60000 / 72 / 4 + off;
      if (k < 40 && now >= at + 40) hits.push(band.hit(at));
    }});
    assert.equal(hits.length, 36);
    assert.ok(hits.every(h => h.pocket === want), `${off}`);
  }
});

test('four in a row start the streak, each rises, a bar of the heart without one ends it', () => {
  const beats = stream([[80, 20]]), hits = [];
  let ended = null, had = false;
  play(beats, {each: (now, band) => {
    const b = beats[4 + hits.length];
    if (hits.length < 8 && now >= b.t) hits.push(band.hit(b.t));
    band.tick(now);
    had ||= band.streak;
    if (had && !band.streak) ended ??= now;
  }});
  assert.deepEqual(hits.map(h => h.streakStarts).indexOf(true), 3);
  const notes = hits.map(h => h.note).filter(n => n !== null);
  assert.ok(notes.length === 5 && notes.every((m, i) => !i || m > notes[i - 1]), `${notes}`);
  assert.ok(ended > beats[15].t && ended < beats[16].t + 200, `${ended - beats[11].t} ms after the last`);
});

test('before the heart a hit is plain; blinks a bar and more apart are not in a row; two drums on a step count once', () => {
  assert.deepEqual(new Band().hit(5000), {pocket: false, step: null, offMs: null, streakStarts: false, note: null});
  const beats = stream([[72, 60]]);
  let k = 1;
  const a = play(beats, {each: (now, band) => { if (k < 55 && now >= beats[k].t) { band.hit(beats[k].t); k += 5; } }}).band;
  assert.ok(!a.streak && a.inRow <= 1);
  let j = 1;
  const b = play(beats.slice(0, 6), {each: (now, band) => { if (j < 3 && now >= beats[j].t) { band.hit(beats[j].t); band.hit(beats[j].t + 9); j++; } }}).band;
  assert.equal(b.inRow, 2);
});

test('the bed: bass on the bar, A C D C; shaker on the off-beats', () => {
  const beats = stream([[72, 68]]), {notes, steps} = play(beats), at = new Map(steps.map(s => [s.t, s.n]));
  const bass = notes.filter(n => n.kind === 'bass');
  assert.deepEqual(bass.slice(0, 9).map(n => n.midi), [33, 33, 36, 36, 38, 38, 36, 36, 33]);
  assert.ok(bass.every(n => at.get(n.t) % STEPS === 0));
  assert.ok(notes.filter(n => n.kind === 'shaker').every(n => at.get(n.t) % 4 === 2));
});

test('faster than rest the bed tightens, slower it falls into half-time: at a bar line, after a fill', () => {
  const beats = stream([[70, 44], [82, 28], [70, 28], [62, 28]]);
  const feels = [], {notes, steps, band} = play(beats, {each: (now, b) => { if (feels.at(-1)?.feel !== b.feel) feels.push({feel: b.feel, now}); }});
  assert.ok(Math.abs(band.rest - 70) < 0.01);
  assert.deepEqual(feels.map(f => f.feel), ['plain', 'tight', 'plain', 'half']);
  const step = t => steps.find(s => s.t === t).n, fills = notes.filter(n => n.kind === 'fill').map(n => step(n.t));
  assert.ok(fills.every(n => n % STEPS >= 12) && new Set(fills.map(n => n >> 4)).size === 3, `${fills}`);
  // Within a few beats: the change of rate to the change of feel, at most two bars
  const change = beats[44].t;
  assert.ok(feels[1].now - change < 9 * 60000 / 82, `${feels[1].now - change} ms`);
  const count = (from, to) => notes.filter(n => n.kind === 'shaker' && n.t > from && n.t <= to).length / ((to - from) / 1000);
  assert.ok(count(beats[56].t, beats[68].t) > 2 * count(beats[20].t, beats[40].t));
  assert.ok(count(beats[116].t, beats[126].t) < 0.75 * count(beats[20].t, beats[40].t));
  assert.ok(notes.some(n => n.kind === 'bass' && n.midi === 45 + 0 || n.midi === 48 || n.midi === 50), 'the octave');
});

test('nothing is sent further ahead than a beat, or late', () => {
  const beats = stream([[60, 10], [140, 20]]);
  play(beats, {each: (now, band) => { for (const s of band.grid) if (s.sent) assert.ok(s.t < now + AHEAD_MS + 1e-6); }});
  assert.ok(AHEAD_MS < 60000 / 200);
});

test('a stalled page picks the bar up where the heart is', () => {
  const beats = stream([[72, 30]]), band = new Band();
  band.beat({...beats[0]}); band.schedule(beats[0].t);
  const r = band.beat({...beats[9]});
  assert.equal(r.n, 9);
  assert.equal(r.step, 4);
});

test('the bell stays in A minor pentatonic and in reach', () => {
  for (let n = 0; n < 60; n++) assert.ok([9, 0, 2, 4, 7].includes(bellNote(n) % 12) && bellNote(n) <= 103, `${n}: ${bellNote(n)}`);
});

test('velocity spans 14 dB, no two hits or heartbeats are alike, and pan stays under 0.7', () => {
  const m = new Mapping(seeded(2)), db = a => 20 * Math.log10(a);
  const soft = m.play({drum: 'snare', v: 0}, 0.5)[0].args.amp, hard = m.play({drum: 'snare', v: 1}, 0.5)[0].args.amp;
  assert.ok(Math.abs(db(hard / soft) - RANGE_DB) <= 1.01);
  let before = null, beat = null;
  for (let i = 0; i < 300; i++) {
    const [{args}] = m.play({drum: 'hat', v: 0.7}, i / 300), h = m.heart({bpm: 72, sure: 1});
    assert.ok(args.tune >= 0.985 && args.tune <= 1.015 && Math.abs(args.pan) <= 0.7);
    if (before) assert.ok(args.tune !== before.tune && args.color !== before.color && h.tune !== beat.tune && h.amp !== beat.amp);
    [before, beat] = [args, h];
  }
});

test('the second thump: 0.3 of a beat after the first, under it, and gone when the heart races', () => {
  const m = new Mapping(seeded(3));
  for (const bpm of [55, 72, 90, 120]) {
    const h = m.heart({bpm, sure: 0.8});
    assert.ok(Math.abs(h.gap * bpm / 60 - 0.3) < 0.013 && h.dub < 0.6 && h.conf === 0.8);
  }
  assert.ok(m.heart({bpm: 60, sure: 1}).dub > 2 * m.heart({bpm: 105, sure: 1}).dub && m.heart({bpm: 130, sure: 1}).dub === 0);
});

test('every drum has a voice and a reward; a streak hit rings a bell', () => {
  for (const drum in VOICE) {
    const out = new Mapping(seeded(1)).play({drum, v: 0.5, wide: 0.4}, 0.5, {pocket: true, note: 72});
    assert.deepEqual(out.map(o => o.def), [drum, REWARD[drum].def, 'bell']);
  }
});

test('a face playing eighths of its own heart gets the streak', () => {
  // The movement crosses its level 60 to 90 ms after it sets out; the player has learned that
  const beats = stream([[72, 12]], 1500), eighth = 60000 / 72 / 2, kit = new FaceKit(), band = new Band();
  const moves = Array.from({length: 16}, (_, i) => ({drum: i % 2 ? 'hat' : 'snare', at: 1500 - 1000 + 1666 + i * eighth - (i % 2 ? 45 : 75), speed: 1.4}));
  const frames = trace(moves, {ms: 8500});
  let i = 0;
  play(beats, {band, each: now => { while (i < frames.length && frames[i].t + 30 <= now) { for (const e of kit.push(frames[i].t, frames[i].sample)) if (e.type === 'hit') band.hit(e.t); i++; } }});
  assert.ok(band.streak || band.climb > 0 || band.lit.filter(Number.isFinite).length >= 4);
});

test('a pad goes up 30 % and settles; the heart swells on the beat and again at the second sound', () => {
  const s = Array.from({length: 181}, (_, ms) => popScale(ms));
  assert.ok(Math.abs(Math.max(...s) - 1.3) < 0.01 && Math.min(...s) < 0.985 && Math.abs(s[179] - 1) < 0.01 && s[180] === 1);
  assert.ok(beatScale(-1) === 0 && beatScale(35) > 0.7 && beatScale(290, 833) > beatScale(245, 833) && beatScale(830, 833) < 0.05);
});
