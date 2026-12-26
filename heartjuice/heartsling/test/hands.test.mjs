import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Hands, OneEuro, readHand, toStage} from '../src/hands.js';
import {handAt} from '../src/synthetic.js';
import {Game} from '../src/game.js';
import {ASPECT, PALM, shot, frame, random} from './script.js';

const run = (poses, target = new Hands()) => poses.flatMap(p => (target instanceof Game
  ? target.frame(p.t, frame([p])) : target.push(p.t, frame([p]), ASPECT)).map(e => ({...e, t: p.t})));
const of = (events, type) => events.filter(e => e.type === type);

test('a made-up hand reads back as it was made', () => {
  for (const gap of [0.1, 0.3, 0.8]) {
    const h = readHand(handAt({x: 0.6, y: 0.4, gap, palm: 0.13}), ASPECT, ASPECT);
    assert.ok(Math.abs(h.gap - gap) < 0.02 && Math.abs(h.palm - 0.13) < 0.002, `${h.gap} ${h.palm}`);
    assert.ok(Math.abs(h.x - 0.6) < 1e-6 && Math.abs(h.y - 0.4) < 1e-6);
    assert.ok(h.indexPinch);
  }
});

test('the stage shows the picture mirrored and cut as object-fit: cover does', () => {
  assert.deepEqual(toStage({x: 0, y: 0.5}, 4 / 3, 4 / 3), {x: 4 / 3, y: 0.5});
  const p = toStage({x: 0.5, y: 0}, 4 / 3, 16 / 9);   // wider stage: top and bottom are cut
  assert.ok(Math.abs(p.x - 8 / 9) < 1e-9 && p.y < 0);
});

test('pinch, pull 2 palm widths in 0.5 s, let go: one catch, a rising band, one launch in its own frame, one spark', () => {
  const game = new Game(ASPECT), poses = shot({dy: 2, y: 0.2}), events = run(poses, game);
  assert.equal(of(events, 'catch').length, 1);
  assert.equal(of(events, 'launch').length, 1);
  assert.equal(game.flight.sparks.length, 1);
  const pulls = of(events, 'pull').map(e => e.pull);
  assert.equal(pulls.length, 15);
  pulls.slice(1).forEach((p, i) => assert.ok(p > pulls[i], `${p} after ${pulls[i]}`));
  const open = poses.findIndex((p, i) => i > 5 && p.gap >= 0.4);
  assert.equal(of(events, 'launch')[0].t, poses[open].t);
  assert.ok(Math.abs(of(events, 'launch')[0].pull - 2) < 0.02);
  assert.equal(of(events, 'drop').length + of(events, 'sigh').length, 0);
});

test('the smoothed pull is near the hand while it moves', () => {
  const pulls = of(run(shot({dy: 2.6, pullMs: 400})), 'pull');
  for (const e of pulls) assert.ok(e.raw - e.pull < 0.9, `${e.raw} ${e.pull}`);
  assert.ok(pulls.at(-1).raw - pulls.at(-1).pull < 0.5);
});

test('distance from the camera does not matter', () => {
  for (const palm of [0.05, 0.1, 0.13]) {
    const l = of(run(shot({palm, dy: 2.5, y: 0.3})), 'launch')[0];
    assert.ok(Math.abs(l.pull - 2.5) < 0.05);
  }
});

test('tips jittering by 0.03 around 0.3 catch and release nothing', () => {
  const r = random();
  const poses = Array.from({length: 1800}, (_, i) => ({t: i * 33.3, x: 0.9 + 0.004 * r(), y: 0.5, gap: i < 10 ? 0.7 : 0.3 + 0.03 * (2 * r() - 1), palm: PALM}));
  assert.deepEqual(run(poses), []);
  // Nor when they jitter there in the middle of a pull
  const hands = new Hands();
  run([{t: 0, gap: 0.7}, {t: 33, gap: 0.15}].map(p => ({x: 0.9, y: 0.5, palm: PALM, ...p})), hands);
  const held = run(poses.slice(10).map(p => ({...p, t: p.t + 100})), hands);
  assert.ok(held.every(e => e.type === 'pull'));
});

test('a still open hand for a minute triggers nothing', () => {
  const r = random(3);
  assert.deepEqual(run(Array.from({length: 1800}, (_, i) => ({t: i * 33.3, x: 0.9 + 0.01 * r(), y: 0.5 + 0.01 * r(), gap: 0.62 + 0.1 * (r() - 0.5), palm: PALM * (1 + 0.05 * r())}))), []);
});

test('a hand that appears closed catches nothing until it has opened', () => {
  const poses = Array.from({length: 20}, (_, i) => ({t: i * 33, x: 0.9, y: 0.5, gap: 0.15, palm: PALM}));
  assert.deepEqual(run(poses), []);
});

test('a fist is not a pinch', () => {
  const hands = new Hands(), open = frame([{x: 0.9, y: 0.5, gap: 0.7, palm: PALM}]), fist = frame([{x: 0.9, y: 0.5, gap: 0.15, palm: PALM}]);
  for (const tip of [12, 16, 20]) fist.hands[0].world[tip] = {...fist.hands[0].world[8], x: fist.hands[0].world[8].x + 0.005};
  assert.deepEqual([...hands.push(0, open, ASPECT), ...hands.push(33, fist, ASPECT)], []);
});

test('let go with almost no pull: a drop, no launch', () => {
  const events = run(shot({dy: 0.2, pullMs: 200}));
  assert.equal(of(events, 'drop').length, 1);
  assert.equal(of(events, 'launch').length, 0);
});

test('a pull and release between two frames is still one launch with the whole pull', () => {
  const events = run([{t: 0, gap: 0.7}, {t: 33, gap: 0.15}, {t: 66, gap: 0.6, y: 0.8}].map(p => ({x: 0.9, y: 0.5, palm: PALM, ...p})));
  assert.ok(Math.abs(of(events, 'launch')[0].pull - 3) < 0.05);
});

test('strain above 2.4, once; and nothing more for holding it there', () => {
  const events = run(shot({y: 0.3, dy: 2.8, holdMs: 2300}));
  assert.equal(of(events, 'strain').length, 1);
  assert.deepEqual([...new Set(events.map(e => e.type))].sort(), ['catch', 'launch', 'pull', 'strain']);
  assert.equal(of(run(shot({y: 0.3, dy: 2.2, holdMs: 1000})), 'strain').length, 0);
});

test('the moment of letting go is where the gap crossed 0.4, between the frames', () => {
  const go = (gap, dt = 33) => of(run([{t: 0, gap: 0.7}, {t: 33, gap: 0.15}, {t: 66, gap: 0.2, y: 0.6}, {t: 66 + dt, gap, y: 0.6}].map(p => ({x: 0.9, y: 0.5, palm: PALM, ...p}))), 'launch')[0];
  assert.ok(Math.abs(go(0.6).at - (66 + 33 / 2)) < 0.6, `${go(0.6).at}`);
  assert.ok(Math.abs(go(0.41).at - (66 + 33 * 20 / 21)) < 0.6);
  assert.equal(go(0.6, 140).at, 206);     // frames missing between: only when it was seen is known
});

test('a hand lost while pulling: one sigh after 0.3 s, nothing fired, nothing on coming back', () => {
  const hands = new Hands(), poses = shot({dy: 2}).slice(0, 14);
  run(poses, hands);
  const t = poses.at(-1).t, none = frame([]);
  assert.deepEqual([...hands.push(t + 100, none, ASPECT), ...hands.push(t + 250, none, ASPECT)], []);
  assert.deepEqual(hands.push(t + 310, none, ASPECT).map(e => e.type), ['sigh']);
  assert.deepEqual(hands.push(t + 500, frame([{x: 0.9, y: 0.7, gap: 0.7, palm: PALM}]), ASPECT), []);
});

test('lost for 0.2 s and back open: it did not let go in sight, so nothing flies', () => {
  const hands = new Hands(), poses = shot({dy: 2}).slice(0, 14), last = poses.at(-1);
  run(poses, hands);
  assert.deepEqual(hands.push(last.t + 100, frame([]), ASPECT), []);
  assert.deepEqual(hands.push(last.t + 200, frame([{...last, gap: 0.7}]), ASPECT).map(e => e.type), ['sigh']);
  // One missed frame is not that
  const again = new Hands();
  run(poses, again);
  again.push(last.t + 33, frame([]), ASPECT);
  assert.deepEqual(again.push(last.t + 66, frame([{...last, gap: 0.7}]), ASPECT).map(e => e.type), ['launch']);
  // Nor is a stalled camera, which showed nothing at all
  const stalled = new Hands();
  run(poses, stalled);
  assert.deepEqual(stalled.push(last.t + 250, frame([{...last, gap: 0.7}]), ASPECT).map(e => e.type), ['launch']);
});

test('60 ms between a release and the next catch', () => {
  const p = (t, gap, y = 0.5) => ({t, gap, x: 0.9, y, palm: PALM});
  const quick = run([p(0, 0.7), p(16, 0.1), p(32, 0.1, 0.6), p(48, 0.6, 0.6), p(64, 0.1, 0.6), p(80, 0.1, 0.6)]);
  assert.equal(of(quick, 'catch').length, 1);
  const slow = run([p(0, 0.7), p(16, 0.1), p(32, 0.1, 0.6), p(48, 0.6, 0.6), p(80, 0.6, 0.6), p(112, 0.1, 0.6)]);
  assert.equal(of(slow, 'catch').length, 2);
});

test('two hands: two bands, whatever order the model gives them in', () => {
  const game = new Game(ASPECT), a = shot({x: 0.4}), b = shot({x: 1.4, dy: 2.9});
  const events = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const poses = [a[Math.min(i, a.length - 1)], b[Math.min(i, b.length - 1)]];
    if (i % 2) poses.reverse();
    events.push(...game.frame(i * 33.3, frame(poses)));
  }
  assert.equal(of(events, 'catch').length, 2);
  assert.deepEqual(of(events, 'launch').map(e => Math.round(e.pull)).sort(), [2, 3]);
  assert.equal(new Set(of(events, 'catch').map(e => e.hand)).size, 2);
});

test('one hand found twice is one hand', () => {
  const hands = new Hands(), events = shot({}).flatMap(p => hands.push(p.t, frame([p, {...p, x: p.x + 0.01}]), ASPECT));
  assert.equal(of(events, 'catch').length, 1);
});

test('One Euro: steady when still, near when moving', () => {
  const r = random(), still = new OneEuro(2.5, 0.9);
  let far = 0;
  for (let i = 0; i < 300; i++) { const v = still.push(i * 33, 2 + 0.06 * (r() - 0.5)); if (i > 20) far = Math.max(far, Math.abs(v - 2)); }
  assert.ok(far < 0.03, `${far}`);
});

test('a full pull ends with the whole hand still in the picture, near the camera or far', () => {
  for (const palm of [0.08, 0.12, 0.17, 0.2]) for (const y of [0.2, 0.35]) {
    const hands = new Hands(), at = (t, gap, y) => hands.push(t, frame([{x: 1.4, y, gap, palm}]), ASPECT);
    at(0, 0.8, y); at(33, 0.1, y);
    let end = y, t = 33, pull = 0;
    while (pull < 2.99 && end < 1.5) pull = at(t += 33, 0.1, end += 0.004).find(e => e.type === 'pull').raw;
    // The wrist hangs 2.4 palm widths under the tips; the shortest pull is 1.2
    assert.ok(end + 2.4 * palm < Math.max(1.05, y + 3.7 * palm), `palm ${palm} from ${y}: tips at ${end}`);
    if (palm <= 0.12) assert.ok(Math.abs(end - y - 3 * palm) < 0.02);
  }
});

test('0.2 s unseen at the edge, or tips out of the picture there: the band holds, nothing fires', () => {
  const hands = new Hands(), p = (y, gap = 0.12) => frame([{x: 1.4, y, gap, palm: PALM}]);
  hands.push(0, p(0.4, 0.8), ASPECT); hands.push(33, p(0.4), ASPECT); hands.push(66, p(0.6), ASPECT);
  for (const t of [100, 133, 166, 200]) assert.deepEqual(hands.push(t, frame([]), ASPECT), []);
  assert.deepEqual(hands.push(260, p(0.62), ASPECT).map(e => e.type), ['pull']);
  // The model guesses at tips it cannot see, and may guess them open
  assert.deepEqual(hands.push(293, p(1.04, 0.8), ASPECT), []);
  assert.deepEqual(hands.push(326, p(0.63), ASPECT).map(e => e.type), ['pull']);
  assert.deepEqual(hands.push(359, p(0.63, 0.7), ASPECT).map(e => e.type), ['launch']);
});
