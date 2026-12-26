// The spark's flight and what it hits, in picture units (the stage's
// height is 1, its width `aspect`). Stepped at a fixed 240 Hz whatever the
// display does, with every step's path tested whole, so a flight depends
// only on its launch. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {PULL_MAX} from './hands.js';
import {HEART} from './heart.js';

const STEP_S = 1 / 240, MAX_CATCHUP_S = 0.1;
const CROSS_S = 0.35;             // a full pull crosses the picture in this
const GRAVITY = 0.85;             // heights / s²
const KEEP = 0.72, HEART_FREE = 3;     // of the speed, at an edge; a heartshot keeps all on its first bounces
const CHIME_KEEP = 0.9;
export const MAX_BOUNCES = 6, MAX_AGE_S = 5, MAX_SPARKS = 6;
const DEAD = 0.1;                 // of a full launch's speed: slower, a spark bursts
const SLOWEST = 0.16;             // the weakest launch, so that it flies at all
export const RADIUS = 0.018;      // a spark
const HALF_W = 0.009;             // a chime
const LIFT = [1, 1.06, 1.18];     // a near shot and a heartshot start faster
export const SPLIT_FROM = 4;      // heartshots in a row: the spark splits at its first bounce
const SPLIT_ANGLE = 0.24;

// What the settle level (-2 calm .. 2 fast) does to the air
export const air = settle => ({gravity: GRAVITY * 1.32 ** settle, speed: 1.1 ** settle, age: MAX_AGE_S * 0.88 ** settle});

export const fullSpeed = aspect => Math.max(1, aspect) / CROSS_S;
export const launchSpeed = (pull, aspect) => fullSpeed(aspect) * Math.max(SLOWEST, Math.min(1, pull / PULL_MAX));

// Five chimes in an open arc, E4 G4 A4 B4 D5, the lowest and longest on
// the left: x as a share of the width; top and length in heights
const NOTES = [64, 67, 69, 71, 74];
export const CHIMES = [
  {x: 0.12, top: 0.33, len: 0.27}, {x: 0.31, top: 0.13, len: 0.245}, {x: 0.5, top: 0.06, len: 0.22},
  {x: 0.69, top: 0.13, len: 0.2}, {x: 0.88, top: 0.33, len: 0.18},
].map((c, i) => ({...c, midi: NOTES[i], index: i}));

// Shortest distance between the path a→b and a chime's upright bar, and
// how far along the path (0..1) the bar is met
function meets(ax, ay, bx, by, x, top, bottom, reach) {
  const dx = bx - ax, dy = by - ay, far = (px, py) => Math.hypot(px - x, py - Math.min(bottom, Math.max(top, py)));
  // The step is short next to the reach: its ends, and where it crosses the bar's line
  if (far(ax, ay) <= reach) return 0;
  if (dx) {
    const u = (x - ax) / dx;
    if (u >= 0 && u <= 1 && far(x, ay + u * dy) <= reach) return u;
  }
  return far(bx, by) <= reach ? 1 : null;
}

export class Flight {
  constructor(aspect = 16 / 9) { this.aspect = aspect; this.sparks = []; this.ids = 0; this.left = 0; this.settle = 0; }

  chimeX(c) { return c.x * this.aspect; }

  // A spark from (x, y) toward (ax, ay) and beyond. Returns events: a burst
  // of the oldest where there are too many, and {type: 'fly'} of this one
  launch({x, y, ax, ay, pull, shot = 0, climb = 0}) {
    const events = [];
    while (this.sparks.length >= MAX_SPARKS) events.push(this.#burst(this.sparks.shift()));
    const d = Math.hypot(ax - x, ay - y) || 1, v = launchSpeed(pull, this.aspect) * LIFT[shot] * air(this.settle).speed;
    const s = {id: this.ids++, x: this.#in(x, this.aspect), y: this.#in(y, 1), vx: v * (ax - x) / d, vy: v * (ay - y) / d, age: 0,
      bounces: 0, shot, climb, hits: new Set(), touching: new Set(), wallHit: null};
    this.sparks.push(s);
    this.last = s;
    return events;
  }

  // dt seconds later: events chime {spark, index, count, fresh, five,
  // speed, shot, climb, x, y, dir}, bounce {spark, n, speed, x, y, nx, ny,
  // shot}, split {spark, child, shot, x, y}, burst {spark, x, y, hits,
  // bounces, shot, climb}; speeds are shares of a full launch
  step(dt) {
    const events = [];
    this.left = Math.min(MAX_CATCHUP_S, this.left + dt);
    while (this.left >= STEP_S) {
      this.left -= STEP_S;
      for (const s of [...this.sparks]) this.#move(s, events);
    }
    return events;
  }

  speed(s) { return Math.hypot(s.vx, s.vy) / fullSpeed(this.aspect); }
  #in(v, size) { return Math.min(size - RADIUS, Math.max(RADIUS, v)); }

  #move(s, events) {
    s.age += STEP_S;
    const {gravity, age} = air(this.settle);
    s.vy += gravity * STEP_S;
    const x0 = s.x, y0 = s.y;
    let x = x0 + s.vx * STEP_S, y = y0 + s.vy * STEP_S;
    for (const c of CHIMES) {
      const u = meets(x0, y0, x, y, this.chimeX(c), c.top, c.top + c.len, RADIUS + HALF_W);
      if (u === null) { s.touching.delete(c.index); continue; }
      if (s.touching.has(c.index)) continue;
      s.touching.add(c.index);
      const fresh = !s.hits.has(c.index);
      s.hits.add(c.index);
      events.push({type: 'chime', spark: s.id, index: c.index, count: s.hits.size, fresh, five: fresh && s.hits.size === CHIMES.length,
        speed: this.speed(s), shot: s.shot, climb: s.climb, x: this.chimeX(c), y: y0 + u * (y - y0), dir: Math.sign(s.vx) || 1});
      s.vx *= CHIME_KEEP;
      s.vy *= CHIME_KEEP;
    }
    let nx = 0, ny = 0;
    if (x < RADIUS) [x, nx] = [2 * RADIUS - x, 1];
    else if (x > this.aspect - RADIUS) [x, nx] = [2 * (this.aspect - RADIUS) - x, -1];
    if (y < RADIUS) [y, ny] = [2 * RADIUS - y, 1];
    else if (y > 1 - RADIUS) [y, ny] = [2 * (1 - RADIUS) - y, -1];
    s.x = this.#in(x, this.aspect);
    s.y = this.#in(y, 1);
    if (nx || ny) {
      const speed = this.speed(s);
      s.bounces++;
      const keep = s.shot === HEART && s.bounces <= HEART_FREE ? 1 : KEEP;
      if (nx) s.vx = nx * Math.abs(s.vx);
      if (ny) s.vy = ny * Math.abs(s.vy);
      s.vx *= keep;
      s.vy *= keep;
      events.push({type: 'bounce', spark: s.id, n: s.bounces, speed, shot: s.shot, nx, ny,
        x: nx > 0 ? 0 : nx < 0 ? this.aspect : s.x, y: ny > 0 ? 0 : ny < 0 ? 1 : s.y});
      if (s.bounces === 1 && s.climb >= SPLIT_FROM) this.#split(s, nx, ny, events);
    }
    // A weak shot upward ends at the top of its arc, like a firework
    const slow = this.speed(s) < DEAD;
    if (s.bounces >= MAX_BOUNCES || s.age >= age || slow) {
      this.sparks = this.sparks.filter(o => o !== s);
      events.push(this.#burst(s));
    }
  }

  // Two sparks from one, to either side of its way; never back into the wall
  #split(s, nx, ny, events) {
    if (this.sparks.length >= MAX_SPARKS) events.push(this.#burst(this.sparks.splice(this.sparks.findIndex(o => o !== s), 1)[0]));
    const v = Math.hypot(s.vx, s.vy), a = Math.atan2(s.vy, s.vx), child = {...s, id: this.ids++, hits: new Set(), touching: new Set(s.touching)};
    [[s, a + SPLIT_ANGLE], [child, a - SPLIT_ANGLE]].forEach(([o, b]) => {
      [o.vx, o.vy] = [v * Math.cos(b), v * Math.sin(b)];
      if (nx) o.vx = nx * Math.abs(o.vx);
      if (ny) o.vy = ny * Math.abs(o.vy);
    });
    this.sparks.push(child);
    events.push({type: 'split', spark: s.id, child: child.id, shot: s.shot, speed: this.speed(child), x: s.x, y: s.y});
  }

  #burst(s) {
    return {type: 'burst', spark: s.id, x: s.x, y: s.y, hits: s.hits.size, bounces: s.bounces, shot: s.shot, climb: s.climb};
  }

  // Where a launch would go: points every 1/60 s up to the first edge (or
  // `seconds`), and the chimes in its way
  aim(launch, seconds = 0.7) {
    const f = Object.assign(new Flight(this.aspect), {settle: this.settle}), points = [], chimes = new Set();
    f.launch(launch);
    for (let i = 0; i < seconds * 60 && f.sparks.length; i++) {
      for (const e of f.step(1 / 60 + 1e-9)) if (e.type === 'chime') chimes.add(e.index);
      const s = f.sparks[0];
      if (!s || s.bounces) break;
      points.push({x: s.x, y: s.y});
    }
    return {points, chimes};
  }
}
