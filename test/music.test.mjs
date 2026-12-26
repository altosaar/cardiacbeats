// The music's logic without a browser: gestures from landmarks, chords and
// voice leading, and what hangs from each heartbeat.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {poseFeatures, Gestures, REST} from '../src/gestures.js';
import {Harmony, MODES} from '../src/harmony.js';
import {Conductor} from '../src/conductor.js';

const seeded = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

// A person facing the camera, shoulders 0.3 of the height apart (4:3)
function person({left = null, right = null} = {}) {
  const lm = Array.from({length: 33}, () => ({x: 0.5, y: 0.5, visibility: 0}));
  const put = (i, x, y) => { lm[i] = {x: 0.5 + x / (4 / 3), y, visibility: 1}; };
  put(0, 0, 0.35); put(7, 0.06, 0.33); put(8, -0.06, 0.33); put(11, 0.15, 0.6); put(12, -0.15, 0.6);
  if (left) { put(15, ...left); put(19, ...left); }
  if (right) { put(16, ...right); put(20, ...right); }
  return poseFeatures(lm, 4 / 3);
}

test('gestures: hands by the head, overhead, and out of the picture', () => {
  const rest = person(), head = person({left: [0.13, 0.33], right: [-0.13, 0.33]});
  assert.deepEqual([rest.near, rest.raised], [0, 0]);
  assert.ok(head.near > 0.95 && head.raised > 0.5, JSON.stringify(head));
  const one = person({left: [0.13, 0.33]});
  assert.ok(Math.max(...one.each.near) > 0.95 && Math.min(...one.each.near) === 0, 'each hand on its own');
  assert.ok(one.near > 0.5 && one.near < 0.75, `one hand ${one.near}`);
  const wide = person({left: [0.5, 0.55], right: [-0.5, 0.55]});
  assert.ok(wide.near < 0.05, JSON.stringify(wide));
  const up = person({left: [0.4, 0.1], right: [-0.4, 0.1]});
  assert.ok(up.raised > 0.95 && up.near < 0.1, JSON.stringify(up));
  const lap = person({left: [0.1, 0.95], right: [-0.1, 0.95]});
  assert.ok(lap.near === 0 && lap.raised === 0, JSON.stringify(lap));
  // A person close to the camera, head 0.55 shoulder widths over the shoulders: a hand on the chest is
  // as near the head as one on the cheek, and is not by the head
  const close = (hand, visibility = 1) => {
    const lm = Array.from({length: 33}, () => ({x: 0.5, y: 0.5, visibility: 0}));
    const put = (i, x, y, v = 1) => { lm[i] = {x: 0.5 + x / (4 / 3), y, visibility: v}; };
    put(0, 0, 0.32); put(7, 0.08, 0.3); put(8, -0.08, 0.3); put(11, 0.3, 0.63); put(12, -0.3, 0.63);
    put(15, ...hand, visibility); put(19, ...hand, visibility);
    return poseFeatures(lm, 4 / 3);
  };
  assert.equal(close([0.05, 0.7]).near, 0, 'on the chest');
  assert.equal(close([0.2, 0.64]).near, 0, 'on the shoulder');
  assert.ok(close([0.15, 0.42]).each.near[0] > 0.9, 'on the cheek');
  assert.equal(close([0.15, 0.42], 0.6).hands[0], null, 'a wrist the model is not sure of');
  assert.equal(poseFeatures(Array.from({length: 33}, () => ({x: 0, y: 0, visibility: 0})), 1), null);
});

test('gestures: leaning in, and motion above the camera noise, move smoothly and let go', () => {
  const g = new Gestures();
  let now = 0, biggest = 0;
  const run = (s, height, diff, f = null) => {
    for (const end = now + 1000 * s; now < end; now += 33) {
      g.face(height, 0.033);
      if (Math.round(now / 33) % 3 === 0) g.pose(f, diff);
      const before = {...g.value};
      g.step(now);
      for (const k in before) biggest = Math.max(biggest, Math.abs(g.value[k] - before[k]));
    }
  };
  run(5, 0.4, 1);
  assert.ok(Math.abs(g.value.lean) < 0.01 && g.value.motion < 0.05, JSON.stringify(g.value));
  run(3, 0.52, 8, person({left: [0.13, 0.33], right: [-0.13, 0.33]}));
  assert.ok(g.value.lean > 0.6 && g.value.motion > 0.7 && g.value.near > 0.9, JSON.stringify(g.value));
  run(8, 0.4, 1);
  assert.ok(Math.abs(g.value.lean) < 0.25 && g.value.motion < 0.1 && g.value.near < 0.05, JSON.stringify(g.value));
  // In 33 ms steps (the page takes them twice as often, and the synths' own lags smooth what is left)
  assert.ok(biggest < 0.25, `largest step ${biggest}`);
});

test('gestures: eyebrows against your own resting face, not moved by blinks', () => {
  for (const rest of [{up: 0, down: 0.75}, {up: 0.45, down: 0}, {up: 0.01, down: 0.2}]) {
    const g = new Gestures();
    let now = 0;
    const run = (s, scores, blinking = false) => {
      for (const end = now + 1000 * s; now < end; now += 33) { g.brow(scores, blinking, 0.033); g.step(now); }
      return g.value.brow;
    };
    assert.ok(Math.abs(run(5, rest)) < 0.01);
    g.take();
    g.brow({up: rest.up + 0.5, down: 0}, false, 0.033);
    assert.deepEqual(g.take(), [], 'one frame is not yet a raise');
    g.brow({up: rest.up + 0.5, down: 0}, false, 0.033);
    assert.deepEqual(g.take(), ['brow'], 'noted on the second frame the eyebrows are up');
    assert.ok(run(1, {up: rest.up + 0.5, down: 0}) > 0.9 && g.flashes === 1, 'raised');
    assert.ok(run(4, {up: rest.up + 0.5, down: 0}) > 0.8 && g.flashes === 1, 'held, one flash');
    assert.ok(Math.abs(run(4, rest)) < 0.05, 'back to rest');
    run(0.2, {up: rest.up, down: rest.down + 0.5}, true);
    assert.ok(Math.abs(g.value.brow) < 0.05, 'a blink');
    assert.ok(run(1, {up: rest.up, down: rest.down + 0.5}) < -0.8, 'frown');
    assert.ok(Math.abs(run(4, rest)) < 0.05, 'back to rest again');
    // Eyes kept closed: the lids move the scores, the brows are still read
    const lids = {up: rest.up + 0.1, down: rest.down + 0.3};
    assert.ok(Math.abs(run(2, lids, true)) < 0.05, 'eyes closed, brows at rest');
    assert.ok(run(1, {up: lids.up + 0.5, down: lids.down}, true) > 0.9, 'raised with the eyes closed');
    assert.ok(Math.abs(run(4, lids, true)) < 0.05, 'and back');
    assert.ok(Math.abs(run(1, rest)) < 0.05, 'eyes open again');
    run(3, null);
    assert.ok(Math.abs(g.value.brow) < 0.05, 'no face');
  }
});

test('gestures: a resting face whose brow scores wander does not raise its eyebrows; a real raise still does', () => {
  // Rest at 0.3, straying by 0.1 or so, with a jump of 0.3 for one frame every 2 s and slow swells of 0.2
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  const g = new Gestures();
  let k = 0;
  const run = (s, more = 0) => {
    for (const end = k + 30 * s; k < end; k++) {
      g.brow({up: 0.3 + 0.2 * rand() + 0.2 * Math.max(0, Math.sin(k / 70)) + (k % 60 === 30 ? 0.3 : 0) + more, down: 0.1}, false, 1 / 30);
      g.step(k * 1000 / 30);
    }
  };
  run(120);
  assert.equal(g.flashes, 0, `${g.flashes} raises at rest`);
  run(1, 0.7);
  assert.equal(g.flashes, 1, 'raised');
  run(3);
  run(1, 0.7);
  assert.equal(g.flashes, 2, 'and again');
});

test('harmony: every chord is in its key, clean, in range, and reached by small steps', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const random = seeded(seed), h = new Harmony({random});
    let last = null, moves = 0;
    for (let i = 0; i < 150; i++) {
      const c = h.next({brightness: random(), trend: 2 * random() - 1, spread: random(), lean: 2 * random() - 1, raised: random(), energy: random()});
      const mode = MODES.find(([name]) => c.key.split(' ')[1] === name)[1], scale = mode.map(n => (n + h.tonic) % 12);
      assert.ok(c.pcs.every(p => scale.includes(p)), `${c.name} in ${c.key}`);
      const notes = [c.bass, ...[...c.voices].sort((a, b) => a - b)];
      for (let a = 0; a < 5; a++) for (let b = a + 1; b < 5; b++) {
        const d = notes[b] - notes[a];
        assert.ok(d > 0 && d !== 1 && !(d > 12 && d % 12 === 1), `${c.name}: ${notes}`);
      }
      assert.ok(notes[0] >= 33 && notes[1] >= 50 && notes[4] <= 82, `${notes}`);
      if (last) c.voices.forEach((n, k) => { moves += Math.abs(n - last[k]); });
      last = c.voices;
    }
    assert.ok(moves / 149 / 4 < 3, `seed ${seed}: ${(moves / 149 / 4).toFixed(2)} semitones per voice`);
  }
});

test('harmony: brighter gestures give brighter modes; the key wanders with the pulse', () => {
  const run = (brightness, trend, seed) => {
    const h = new Harmony({random: seeded(seed), tonic: 0}), keys = [0];
    let mode = 0, fifths = 0;
    for (let i = 0; i < 80; i++) {
      h.next({brightness, trend});
      mode += h.mode / 80;
      if (h.tonic !== keys.at(-1)) { fifths += (h.tonic - keys.at(-1) + 12) % 12 === 7 ? 1 : -1; keys.push(h.tonic); }
    }
    return {mode, fifths, moves: keys.length - 1};
  };
  for (const seed of [1, 2, 3, 4, 5]) {
    const bright = run(1, 0, seed), rest = run(0.7, 0, seed), dark = run(0.2, 0, seed);
    assert.ok(bright.mode < 0.2 && rest.mode > 0.8 && rest.mode < 2 && dark.mode > 2.5, `${bright.mode} ${rest.mode} ${dark.mode}`);
    assert.ok(rest.moves >= 2 && rest.moves <= 25, `${rest.moves} keys in 80 chords at rest`);
    assert.ok(run(0.7, 1, seed).fifths > 5 && run(0.7, -1, seed).fifths < -5, 'up by fifths speeding up, down slowing');
  }
});

// Beats at `bpm(t)` for `s` seconds under gesture g
function play(c, from, s, bpm, g = REST) {
  const out = [];
  let t = from;
  for (; t < from + 1000 * s; t += 60000 / bpm) out.push(...c.beat({tPlay: t, bpm}, 1, g));
  return [out, t];
}

test('conductor: one kick per beat at exactly its time; everything else around it', () => {
  const c = new Conductor({random: seeded(3)});
  const moving = {near: 0.8, raised: 0.5, spread: 0.9, lean: 0, motion: 0.9};
  let t = 0;
  for (const g of [REST, moving]) {
    const beats = [], events = [];
    for (let i = 0; i < 100; i++, t += 812.345) { beats.push(t); events.push(...c.beat({tPlay: t, bpm: 60000 / 812.345}, 1, g)); }
    assert.deepEqual(events.filter(e => e.kind === 'kick').map(e => e.t), beats);
    assert.ok(events.filter(e => e.kind === 'chord').every(e => beats.includes(e.t)));
    for (const e of events.filter(e => e.kind === 'pluck')) assert.ok(beats.every(b => Math.abs(b - e.t) > 100), 'plucks leave the beat alone');
  }
});

test('conductor: moving quickens and brightens the harmony; stillness after it lets go once', () => {
  const c = new Conductor({random: seeded(5)});
  const count = (e, kind) => e.filter(x => x.kind === kind).length;
  const [rest, t1] = play(c, 0, 60, 66);
  const [moving, t2] = play(c, t1, 30, 72, {near: 0.9, raised: 0.5, spread: 0.5, lean: 0, motion: 0.8});
  assert.ok(c.releases === 0 && c.tension > 0.5);
  assert.ok(count(moving, 'chord') / 30 > 2 * count(rest, 'chord') / 60, 'chords per second');
  assert.ok(count(moving, 'pluck') / 30 > 2 * count(rest, 'pluck') / 60, 'plucks per second');
  assert.ok(c.brightness({...REST, near: 1}) > c.brightness(REST));
  const open = c.timbre(REST).t60;
  const [still] = play(c, t2, 40, 70);
  const release = still.filter(e => e.release);
  assert.equal(release.length, 1);
  assert.equal(release[0].chord.degree, 0);
  assert.ok(release[0].t - t2 < 5000 && count(still, 'bell') >= 4);
  c.bloom = 1;
  assert.ok(c.timbre(REST).t60 > open + 5);
});

test('conductor: a blink rings a chord tone, winks to their own side; brows climb the chord', () => {
  const c = new Conductor({random: seeded(9)});
  assert.equal(c.bell('both'), null);
  c.beat({tPlay: 0, bpm: 70}, 1);
  const [l, b, r] = ['left', 'both', 'right'].map(e => c.bell(e));
  for (const x of [l, b, r]) assert.ok(c.harmony.chord.pcs.includes(x.midi % 12));
  const notes = c.flash(1000);
  assert.ok(notes.length === 3 && notes.every((x, i) => x.t === 1000 + 75 * i && c.harmony.chord.pcs.includes(x.midi % 12)));
  assert.ok(c.brightness({...REST, brow: 1}) > c.brightness(REST) && c.brightness({...REST, brow: -1}) < c.brightness(REST));
  assert.ok(l.pan < 0 && b.pan === 0 && r.pan > 0 && l.midi < r.midi);
});

test('conductor: the trend follows the heart, not the filter settling at the start', () => {
  const c = new Conductor({random: seeded(2)});
  let t = 0;
  const run = (n, bpm, sure) => { for (let i = 0; i < n; i++, t += 60000 / bpm) c.beat({tPlay: t, bpm}, sure); };
  run(8, 95, 0.2); run(12, 70, 0.9);
  assert.ok(Math.abs(c.trend) < 0.05, `${c.trend}`);
  run(12, 78, 0.9);
  assert.ok(c.trend > 0.6, `${c.trend}`);
  run(30, 66, 0.9);
  assert.ok(c.trend < -0.3, `${c.trend}`);
});

test('gestures: each onset is noted once, at once, and again only after letting go', () => {
  // Each hand's own level: left, right
  const g = new Gestures(), hands = (near, raised = [0, 0]) => ({near: Math.max(...near), raised: Math.max(...raised), each: {near, raised}});
  g.pose(hands([0.1, 0]), 1);
  assert.deepEqual(g.take(), []);
  g.pose(hands([0.6, 0]), 1);
  g.pose(hands([0.9, 0]), 1);
  assert.deepEqual(g.take(), ['near0']);
  g.pose(hands([0.3, 0]), 1);
  g.pose(hands([0.6, 0]), 1);
  assert.deepEqual(g.take(), [], 'not let go yet');
  g.pose(hands([0.6, 0.7]), 1);
  assert.deepEqual(g.take(), ['near1'], 'the other hand, while the first is held');
  g.pose(hands([0.1, 0.7]), 1);
  g.pose(hands([0.6, 0.7], [0, 0.7]), 1);
  assert.deepEqual(g.take(), ['near0', 'raised1']);
  g.pose(null, 1);
  g.pose(hands([0.6, 0.7]), 1);
  assert.deepEqual(g.take(), ['near0', 'near1'], 'out of sight lets go');
  g.fingers(0.9);
  assert.equal(g.target.spread, 0.9);
  g.fingers(null);
  assert.equal(g.target.spread, REST.spread, 'no hand in sight');
  for (let i = 0; i < 40; i++) g.face(0.4);
  g.face(0.5);
  assert.deepEqual(g.take(), ['lean']);
});

test('conductor: a gesture plays its own notes from the chord at once, and the next kick changes the chord', () => {
  const c = new Conductor({random: seeded(4)});
  assert.deepEqual(c.gesture('near', 0), [], 'no chord yet');
  let t = 0;
  for (let i = 0; i < 3; i++, t += 800) c.beat({tPlay: t, bpm: 75}, 1);
  const chords = () => c.harmony.recent.length, before = chords();
  for (const kind of ['near', 'raised', 'spread', 'lean', 'motion', 'frown']) {
    const notes = c.gesture(kind, t + 100);
    assert.ok(notes.length >= 1 && notes.every(e => e.kind === 'pluck' && e.t >= t + 100 && e.t < t + 400), kind);
    assert.ok(notes.every(e => c.harmony.tones(0, 127).includes(e.midi)), `${kind} in the chord`);
  }
  assert.ok(c.gesture('spread', t)[0].pan < -0.8 && c.gesture('spread', t)[1].pan > 0.8);
  assert.ok(c.beat({tPlay: t, bpm: 75}, 1).some(e => e.kind === 'chord'), 'a chord on the next kick');
  assert.equal(chords(), before + 1);
});

test('conductor: with the gestures as they are now, the chord turns at once, at most every 0.4 s', () => {
  const c = new Conductor({random: seeded(4)}), g = {...REST, near: 1};
  assert.deepEqual(c.gesture('near', 0, g), [], 'no chord yet');
  let t = 0;
  for (let i = 0; i < 3; i++, t += 800) c.beat({tPlay: t, bpm: 75}, 1, REST);
  const before = c.harmony.recent.length;
  const [chord, ...notes] = c.gesture('near', t + 100, g);
  assert.ok(chord.kind === 'chord' && chord.t === t + 100 && chord.glideS < 0.5);
  assert.ok(notes.length && notes.every(e => e.kind === 'pluck' && chord.chord.pcs.includes(e.midi % 12)), 'its notes from the new chord');
  assert.ok(c.gesture('raised', t + 300, g).every(e => e.kind === 'pluck'), 'too soon for another');
  assert.equal(c.flash(t + 600, g)[0].kind, 'chord');
  assert.equal(c.harmony.recent.length, before + 2);
  assert.ok(!c.beat({tPlay: t + 800, bpm: 75}, 1, REST).some(e => e.kind === 'chord'), 'the next kick keeps it');
});

test('conductor: a blink rings a chord tone, winks to their own side; brows climb the chord', () => {
  const c = new Conductor({random: seeded(9)});
  assert.equal(c.bell('both'), null);
  c.beat({tPlay: 0, bpm: 70}, 1);
  const [l, b, r] = ['left', 'both', 'right'].map(e => c.bell(e));
  for (const x of [l, b, r]) assert.ok(c.harmony.chord.pcs.includes(x.midi % 12));
  const notes = c.flash(1000);
  assert.ok(notes.length === 3 && notes.every((x, i) => x.t === 1000 + 75 * i && c.harmony.chord.pcs.includes(x.midi % 12)));
  assert.ok(c.brightness({...REST, brow: 1}) > c.brightness(REST) && c.brightness({...REST, brow: -1}) < c.brightness(REST));
  assert.ok(l.pan < 0 && b.pan === 0 && r.pan > 0 && l.midi < r.midi);
});

test('conductor: the trend follows the heart, not the filter settling at the start', () => {
  const c = new Conductor({random: seeded(2)});
  let t = 0;
  const run = (n, bpm, sure) => { for (let i = 0; i < n; i++, t += 60000 / bpm) c.beat({tPlay: t, bpm}, sure); };
  run(8, 95, 0.2); run(12, 70, 0.9);
  assert.ok(Math.abs(c.trend) < 0.05, `${c.trend}`);
  run(12, 78, 0.9);
  assert.ok(c.trend > 0.6, `${c.trend}`);
  run(30, 66, 0.9);
  assert.ok(c.trend < -0.3, `${c.trend}`);
});

test('gestures: each onset is noted once, at once, and again only after letting go', () => {
  // Each hand's own level: left, right
  const g = new Gestures(), hands = (near, raised = [0, 0]) => ({near: Math.max(...near), raised: Math.max(...raised), each: {near, raised}});
  g.pose(hands([0.1, 0]), 1);
  assert.deepEqual(g.take(), []);
  g.pose(hands([0.6, 0]), 1);
  g.pose(hands([0.9, 0]), 1);
  assert.deepEqual(g.take(), ['near0']);
  g.pose(hands([0.3, 0]), 1);
  g.pose(hands([0.6, 0]), 1);
  assert.deepEqual(g.take(), [], 'not let go yet');
  g.pose(hands([0.6, 0.7]), 1);
  assert.deepEqual(g.take(), ['near1'], 'the other hand, while the first is held');
  g.pose(hands([0.1, 0.7]), 1);
  g.pose(hands([0.6, 0.7], [0, 0.7]), 1);
  assert.deepEqual(g.take(), ['near0', 'raised1']);
  g.pose(null, 1);
  g.pose(hands([0.6, 0.7]), 1);
  assert.deepEqual(g.take(), ['near0', 'near1'], 'out of sight lets go');
  g.fingers(0.9);
  assert.equal(g.target.spread, 0.9);
  g.fingers(null);
  assert.equal(g.target.spread, REST.spread, 'no hand in sight');
  for (let i = 0; i < 40; i++) g.face(0.4);
  g.face(0.5);
  assert.deepEqual(g.take(), ['lean']);
});

test('conductor: a gesture plays its own notes from the chord at once, and the next kick changes the chord', () => {
  const c = new Conductor({random: seeded(4)});
  assert.deepEqual(c.gesture('near', 0), [], 'no chord yet');
  let t = 0;
  for (let i = 0; i < 3; i++, t += 800) c.beat({tPlay: t, bpm: 75}, 1);
  const chords = () => c.harmony.recent.length, before = chords();
  for (const kind of ['near', 'raised', 'spread', 'lean', 'motion', 'frown']) {
    const notes = c.gesture(kind, t + 100);
    assert.ok(notes.length >= 1 && notes.every(e => e.kind === 'pluck' && e.t >= t + 100 && e.t < t + 400), kind);
    assert.ok(notes.every(e => c.harmony.tones(0, 127).includes(e.midi)), `${kind} in the chord`);
  }
  assert.ok(c.gesture('spread', t)[0].pan < -0.8 && c.gesture('spread', t)[1].pan > 0.8);
  assert.ok(c.beat({tPlay: t, bpm: 75}, 1).some(e => e.kind === 'chord'), 'a chord on the next kick');
  assert.equal(chords(), before + 1);
});
