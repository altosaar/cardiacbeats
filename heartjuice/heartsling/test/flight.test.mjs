import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Flight, CHIMES, MAX_AGE_S, MAX_BOUNCES, MAX_SPARKS, fullSpeed, RADIUS, air} from '../src/flight.js';
import {ASPECT} from './script.js';

function fly(launch, dt = 1 / 60, flight = new Flight(ASPECT)) {
  const events = [...flight.launch(launch)];
  for (let t = 0; t < 6 && flight.sparks.length; t += dt) events.push(...flight.step(dt).map(e => ({...e, t})));
  return events;
}
const at = (x, y, dx, dy, pull = 3, more = {}) => ({x, y, ax: x + dx, ay: y + dy, pull, ...more});
// Nearly flat through the three chimes in the middle, from the left
export const THREE = at(0.22, 0.19, 1, -0.005);
const strip = events => events.map(({t, ...e}) => e);

test('the same launch flies the same, whatever the display rate', () => {
  const a = strip(fly(THREE)), b = strip(fly(THREE)), c = strip(fly(THREE, 1 / 144));
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
});

test('a launch through three chimes rings three, counted up', () => {
  const events = fly(THREE), wall = events.findIndex(e => e.type === 'bounce');
  const rung = events.slice(0, wall).filter(e => e.type === 'chime');
  assert.deepEqual(rung.map(e => e.index), [1, 2, 3]);
  assert.deepEqual(rung.map(e => e.count), [1, 2, 3]);
  assert.ok(rung[1].speed < rung[0].speed && rung[1].speed > 0.85 * rung[0].speed);
});

test('a full pull crosses the picture in about 0.35 s', () => {
  const f = new Flight(ASPECT);
  f.launch(at(RADIUS, 0.7, 1, 0));
  let t = 0;
  while (!f.step(1 / 240 + 1e-9).some(e => e.type === 'bounce')) t += 1 / 240;
  assert.ok(Math.abs(t - 0.35) < 0.02, `${t}`);
});

test('a bounce keeps 72 % of the speed; a heartshot, all of it three times', () => {
  const speeds = charged => {
    const f = new Flight(ASPECT), kept = [];
    f.launch(at(0.9, 0.75, 1, 0, 3, {shot: charged ? 2 : 0}));
    for (let i = 0; i < 2000 && f.sparks.length; i++) for (const e of f.step(1 / 240 + 1e-9)) if (e.type === 'bounce' && f.sparks[0]) kept.push(f.speed(f.sparks[0]) / e.speed);
    return kept;
  };
  assert.ok(Math.abs(speeds(false)[0] - 0.72) < 0.01);
  const c = speeds(true);
  [1, 1, 1, 0.72].forEach((k, i) => assert.ok(Math.abs(c[i] - k) < 0.01, `${c}`));
});

test('every spark ends, in one burst, by 6 bounces or 5 s, inside the picture', () => {
  for (let i = 0; i < 300; i++) {
    const a = i * 2.399, f = new Flight(ASPECT);
    const events = fly(at(0.2 + (i % 14) / 10, 0.2 + (i % 7) / 10, Math.cos(a), Math.sin(a), 0.3 + (i % 27) / 10, {shot: i % 3, climb: i % 6}), 1 / 60, f);
    const bursts = events.filter(e => e.type === 'burst');
    assert.equal(bursts.length, 1 + events.filter(e => e.type === 'split').length);
    assert.equal(f.sparks.length, 0);
    assert.ok(events.at(-1).t <= MAX_AGE_S && bursts.every(b => b.bounces <= MAX_BOUNCES));
    for (const e of events) assert.ok(e.x >= 0 && e.x <= ASPECT && e.y >= 0 && e.y <= 1);
  }
});

test('a chime is not jumped over by a full shot between two frames', () => {
  for (const dt of [1 / 60, 1 / 20]) for (const c of CHIMES) {
    const x = c.x * ASPECT, side = c.index > 2 ? -1 : 1, y = c.top + c.len / 2;
    const first = fly(at(x - side * 0.1, y, side, 0), dt).find(e => e.type === 'chime');
    assert.equal(first?.index, c.index);
  }
});

test('six sparks at most: the oldest bursts for a seventh', () => {
  const f = new Flight(ASPECT);
  for (let i = 0; i < MAX_SPARKS; i++) assert.deepEqual(f.launch(at(0.9, 0.8, 1, 0)), []);
  const early = f.launch(at(0.9, 0.8, 1, 0));
  assert.equal(early.length, 1);
  assert.equal(early[0].spark, 0);
  assert.equal(f.sparks.length, MAX_SPARKS);
});

test('the aim shows the chimes the shot will hit before its first edge', () => {
  const f = new Flight(ASPECT), {points, chimes} = f.aim(THREE);
  assert.deepEqual([...chimes], [1, 2, 3]);
  assert.ok(points.length > 5);
  assert.equal(f.sparks.length, 0);
});

test('all five from one spark is possible, and rare', () => {
  let five = 0, three = 0, n = 0;
  for (let x = 0.15; x < 1.7; x += 0.08) for (let y = 0.35; y < 0.95; y += 0.1) for (let a = 0; a < 6.28; a += 0.13) for (const pull of [1.2, 1.9, 2.6]) {
    n++;
    const events = fly(at(x, y, Math.cos(a), Math.sin(a), pull));
    if (events.some(e => e.five)) five++;
    if (events.at(-1).hits >= 3) three++;
  }
  console.log(`of ${n} shots ${(100 * three / n).toFixed(1)} % ring three or more, ${(100 * five / n).toFixed(1)} % all five`);
  assert.ok(five > 0 && five / n < 0.06 && three / n > 0.1);
});

test('speeds are shares of a full launch', () => {
  const f = new Flight(ASPECT);
  f.launch(at(0.9, 0.8, 0, -1, 1.5));
  assert.ok(Math.abs(f.speed(f.sparks[0]) - 0.5) < 1e-9);
  assert.ok(Math.abs(fullSpeed(ASPECT) - ASPECT / 0.35) < 1e-9);
});

test('a heartshot is faster than a near one, and that than a plain one', () => {
  const v = [0, 1, 2].map(shot => { const f = new Flight(ASPECT); f.launch(at(0.9, 0.8, 0, -1, 2, {shot})); return f.speed(f.sparks[0]); });
  assert.ok(v[0] < v[1] && v[1] < v[2]);
});

test('the fourth heartshot in a row splits in two at its first bounce, and only there', () => {
  const splits = climb => fly(at(0.9, 0.7, 1, -0.3, 3, {shot: 2, climb}));
  assert.equal(splits(3).filter(e => e.type === 'split').length, 0);
  const events = splits(4), i = events.findIndex(e => e.type === 'split');
  assert.equal(events.filter(e => e.type === 'split').length, 1);
  assert.equal(events[i - 1].type, 'bounce');
  assert.equal(events[i - 1].n, 1);
  assert.equal(events.filter(e => e.type === 'burst').length, 2);
});

test('splitting keeps to six sparks', () => {
  const f = new Flight(ASPECT);
  for (let i = 0; i < 6; i++) f.launch(at(0.9, 0.3 + 0.1 * i, 1, 0, 3, {shot: 2, climb: 5}));
  for (let i = 0; i < 300; i++) { f.step(1 / 60); assert.ok(f.sparks.length <= MAX_SPARKS); }
});

test('a calm heart: lighter, slower, longer; a quick one the other way', () => {
  const levels = [-2, -1, 0, 1, 2].map(air);
  levels.slice(1).forEach((a, i) => assert.ok(a.gravity > levels[i].gravity && a.speed > levels[i].speed && a.age < levels[i].age));
  const lasts = settle => { const f = Object.assign(new Flight(ASPECT), {settle}); return fly(at(0.9, 0.8, 0.5, -1, 1.2), 1 / 60, f).at(-1).t; };
  assert.ok(lasts(-2) > lasts(0) && lasts(0) > lasts(2), `${lasts(-2)} ${lasts(0)} ${lasts(2)}`);
});
