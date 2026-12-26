import test from 'node:test';
import assert from 'node:assert/strict';
import {Harp, velocity} from '../src/harp.js';
import {STRINGS} from '../src/strings.js';
import {ASPECT, DT, sx, palms, seeded, gauss, play, line, still, nobody, at} from './hands.js';

const of = (events, type) => events.filter(e => e.type === type);
const strings = events => of(events, 'pluck').map(e => e.string);

test('a tip trembling by 0.05 palm widths on a string plucks nothing', () => {
  for (const noise of [r => 0.1 * r() - 0.05, r => 0.05 * gauss(r)]) for (let seed = 1; seed <= 10; seed++) {
    const r = seeded(seed * 97);
    assert.deepEqual(play(new Harp(), still(900, sx(3) + palms(0.02), 0.5), {jitter: () => noise(r)}), []);
  }
});

test('fast motion between two frames is not skipped', () => {
  const events = play(new Harp(), [...still(4, sx(2) - palms(0.5), 0.3), ...still(4, sx(3) + palms(0.5), 0.7)]);
  assert.deepEqual(strings(events), [2, 3]);
  const [a, b] = of(events, 'pluck');
  assert.ok(a.y > 0.3 && a.y < b.y && b.y < 0.7, 'the height is read at each crossing');
});

test('faster is louder; slower than 0.4 palm widths a second is nothing', () => {
  const vel = speed => {
    const n = Math.ceil(2 / speed * 30);
    return of(play(new Harp(), line(n, [sx(3) - palms(1), 0.5], [sx(3) - palms(1) + palms(speed * n / 30), 0.5])), 'pluck')[0]?.vel;
  };
  const v = [0.8, 1.5, 3, 6, 12].map(vel);
  assert.ok(v.every((x, i) => x > 0 && (!i || x > v[i - 1])), `${v}`);
  assert.equal(vel(0.25), undefined);
  assert.equal(velocity(20), 1);
});

test('fingers that move on their own over one string each pluck it; the hand going over slowly plucks with each', () => {
  // The hand stays, the index and the middle finger cross one after the other
  const frames = Array.from({length: 20}, (_, k) => {
    const [hand] = [at(sx(3) - palms(1), 0.4, 'open')], shift = (tips, u) => tips.forEach(i => { hand.landmarks[i].x -= palms(Math.min(1.4, Math.max(0, u)) * 1); });
    shift([12], (k - 5) * 0.35);
    shift([8], (k - 9) * 0.35);
    return [hand];
  });
  assert.deepEqual(strings(play(new Harp(), frames)).filter(i => i === 3), [3, 3]);
  const slow = play(new Harp(), [...still(5, sx(3) - palms(2), 0.4, 'open'), ...line(120, [sx(3) - palms(2), 0.4], [sx(3) + palms(1.2), 0.4], 'open')]);
  assert.equal(strings(slow).filter(i => i === 3).length, 5);
});

test('the pluck comes in the frame of the crossing', () => {
  const frames = line(20, [sx(3) - palms(1.03), 0.5], [sx(3) + palms(1), 0.5]);
  const first = frames.findIndex(([h]) => 1 - h.landmarks[8].x >= sx(3));
  assert.equal(of(play(new Harp(), frames), 'pluck').find(e => e.string === 3).at, first * DT);
});

test('back and forth plucks each time', () => {
  const frames = [];
  for (let k = 0; k < 60; k++) frames.push([at(sx(4) + palms(0.6 * Math.sin(k / 30 * 2 * Math.PI * 1.5 - 1)), 0.5)]);
  assert.equal(strings(play(new Harp(), frames)).length, 6);
});

test('fast playing on one string, and a pluck straight after another move, are not taken for trembling', () => {
  for (const [hz, reach] of [[2, 0.4], [3, 0.25], [4, 0.4], [5, 0.3]]) {
    const r = seeded(3), frames = Array.from({length: 120}, (_, k) => [at(sx(3) + palms(reach * Math.sin(2 * Math.PI * hz * k / 30 - 1.2)), 0.5)]);
    const n = strings(play(new Harp(), frames, {jitter: () => 0.008 * gauss(r)})).length;
    assert.ok(n >= 0.9 * 8 * hz && n <= 8 * hz + 1, `${hz} Hz: ${n} of ${8 * hz}`);
  }
  const x = d => sx(3) + palms(d), jerky = [-0.6, -0.2, -0.5, -0.25, -0.22, -0.2, 0.05, 0.5].map(d => [at(x(d), 0.5)]);
  assert.deepEqual(strings(play(new Harp(), jerky)), [3]);
});

test('a hand that appears, vanishes and comes back elsewhere plucks nothing', () => {
  const frames = [...still(5, 0.3, 0.5, 'open'), ...nobody(5), ...still(5, 0.8, 0.5, 'open'), ...nobody(5), ...still(5, 0.4, 0.4)];
  assert.deepEqual(play(new Harp(), frames), []);
  // One hand goes in the frame another comes, far away
  assert.deepEqual(play(new Harp(), [...still(5, 0.1, 0.5), ...still(5, 0.9, 0.5)]), []);
});

test('a pinch takes hold of a string, pulls it, and lets go with the hardest pluck', () => {
  const x = sx(2) + palms(0.1), far = x + palms(0.8);
  const events = play(new Harp(), [...still(5, x, 0.4), ...still(3, x, 0.4, 'pinch'), ...line(10, [x, 0.4], [far, 0.4], 'pinch'),
    ...still(5, far, 0.4, 'pinch'), ...still(10, far, 0.4)]);
  assert.equal(of(events, 'grab').length, 1);
  assert.equal(events[0].type, 'grab');
  assert.ok(Math.abs(of(events, 'pull').at(-1).pull - 0.9) < 0.1);
  const plucks = of(events, 'pluck');
  assert.equal(plucks.length, 1);
  assert.deepEqual([plucks[0].string, plucks[0].vel, plucks[0].snap], [2, 1, 1]);
});

test('a pinch away from a string takes nothing; a hand lost while holding lets go in silence', () => {
  const x = (sx(2) + sx(3)) / 2;
  assert.deepEqual(play(new Harp(), [...still(5, x, 0.4), ...still(5, x, 0.4, 'pinch'), ...still(5, x, 0.4)]), []);
  const events = play(new Harp(), [...still(5, sx(2), 0.4), ...line(5, [sx(2), 0.4], [sx(2) + palms(0.5), 0.4], 'pinch'), ...nobody(5), ...still(5, sx(2) + palms(0.5), 0.4)]);
  assert.equal(of(events, 'drop').length, 1);
  assert.equal(of(events, 'pluck').length, 0);
});

test('the pinch hysteresis: a gap that trembles about one level grabs once', () => {
  const r = seeded(5), events = play(new Harp(), [...still(5, sx(4), 0.4), ...still(300, sx(4), 0.4, 'pinch')], {jitter: () => 0.04 * gauss(r)});
  assert.equal(of(events, 'grab').length, 1);
  assert.equal(of(events, 'pluck').length, 0);
});

test('near strings, by palm widths', () => {
  const harp = new Harp();
  play(harp, still(10, sx(5) + palms(0.1), 0.5));
  assert.ok(Math.abs(harp.state.near[5] - (1 - 0.1 / 0.35)) < 0.05);
  play(harp, still(10, sx(5) + palms(0.4), 0.5), {t0: 400});
  assert.equal(harp.state.near[5], 0);
});

test('the strings: four in each outer third, low to high', () => {
  assert.ok(STRINGS.slice(0, 4).every(s => s.x < 1 / 3) && STRINGS.slice(4).every(s => s.x > 2 / 3));
  assert.ok(STRINGS.every((s, i) => !i || (s.midi > STRINGS[i - 1].midi && s.x > STRINGS[i - 1].x)));
  assert.deepEqual([STRINGS[0].decay, STRINGS[0].pan, STRINGS[7].pan], [4, -0.6, 0.6]);
});

test('a tip over the four strings of a side in 3 frames: each once, in order, and the sweep is told as it grows', () => {
  for (const [a, b, order] of [[0.02, 0.33, [0, 1, 2, 3]], [0.98, 0.67, [7, 6, 5, 4]]]) {
    const events = play(new Harp(), [...still(4, a, 0.5), ...line(3, [a, 0.5], [b, 0.5]).slice(1), ...still(10, b, 0.5)]);
    assert.deepEqual(strings(events), order);
    const sweeps = of(events, 'sweep').map(e => e.strings);
    assert.deepEqual(sweeps.at(-1), order);
    assert.ok(sweeps.every(s => s.length >= 3));
  }
});

test('two strings, or a slow walk over four, are no sweep; nor is a hand that goes on to the other side', () => {
  assert.equal(of(play(new Harp(), [...still(3, 0.1, 0.5), ...line(6, [0.1, 0.5], [0.25, 0.5])]), 'sweep').length, 0);
  assert.equal(of(play(new Harp(), [...still(3, 0.02, 0.5), ...line(60, [0.02, 0.5], [0.33, 0.5])]), 'sweep').length, 0);
  const over = play(new Harp(), [...still(3, 0.17, 0.5), ...line(10, [0.17, 0.5], [0.83, 0.5])]);
  assert.deepEqual(strings(over), [2, 3, 4, 5]);
  assert.equal(of(over, 'sweep').length, 0);
});

test('an open hand over a side: one strum, one sweep of all four', () => {
  const events = play(new Harp(), [...still(4, 0.33, 0.5, 'open'), ...line(8, [0.33, 0.5], [-0.12, 0.5], 'open')]);
  assert.deepEqual([...strings(events)].sort(), [0, 1, 2, 3]);
  assert.ok(of(events, 'sweep').some(e => e.strings.length >= 3));
});

test('one frame without the hand does not break a sweep', () => {
  const frames = [...still(3, 0.02, 0.5), ...line(8, [0.02, 0.5], [0.33, 0.5])];
  frames[6] = [];
  assert.deepEqual(strings(play(new Harp(), frames)), [0, 1, 2, 3]);
});

test('two hands, one on each side, each play', () => {
  const l = line(8, [sx(1) - palms(0.6), 0.5], [sx(1) + palms(0.6), 0.5]), r = line(8, [sx(6) + palms(0.6), 0.5], [sx(6) - palms(0.6), 0.5]);
  assert.deepEqual(strings(play(new Harp(), l.map((h, k) => k % 2 ? [h[0], r[k][0]] : [r[k][0], h[0]]))).sort(), [1, 6]);
});

test('an open palm at rest is told once, after 0.4 s, wherever it is; a pointing or moving hand is not', () => {
  for (const x of [0.15, 0.5, 0.8]) {
    const events = play(new Harp(), still(60, x, 0.4, 'open'));
    assert.deepEqual(events.map(e => e.type), ['palm']);
    assert.ok(events[0].at >= 400 && events[0].at < 480, `${events[0].at} ms`);
  }
  assert.deepEqual(play(new Harp(), still(60, 0.4, 0.4)), []);
  assert.equal(of(play(new Harp(), line(40, [0.4, 0.2], [0.4, 0.7], 'open')), 'palm').length, 0);
});

test('a still person, a minute in each of 60 places and three poses: nothing but the one palm', () => {
  let plucks = 0, palms_ = 0, more = 0;
  const r = seeded(11);
  for (let k = 0; k < 60; k++) {
    const pose = ['point', 'open', 'pinch'][k % 3];
    const events = play(new Harp(), still(1800, 0.05 + 0.9 * r(), 0.1 + 0.5 * r(), pose), {jitter: () => 0.02 * gauss(r)});
    plucks += of(events, 'pluck').length;
    palms_ += of(events, 'palm').length;
    more += events.length;
  }
  assert.deepEqual([plucks, more - palms_], [0, 0]);
  assert.equal(palms_, 20, 'one for each open hand');
});
