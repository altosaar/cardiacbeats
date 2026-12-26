// Hands on the strings: which strings the fingertips of up to two hands
// pluck, damp, pull and sweep. Pure module.
//
// Positions come in stage units: x 0..1 across the mirrored picture as
// shown, y 0..1 down it. Everything is measured in palm widths, so it holds
// at any distance from the camera.
//
// A pluck is found in the frame it happens: a tip that was clearly on one
// side of a string (ARM away) is now on the other. Raw positions are used,
// so nothing lags. A trembling finger is silent because after a crossing
// the tip must get ARM away before it can pluck again, and because the
// move across must stand out from how it trembled before (Tip.speeds).
//
//   const harp = new Harp();
//   for (const e of harp.push({t, aspect, hands: [{pts, world}]})) ...
//   harp.state     near, lean, held strings and hands, for drawing
//
// Events: {type, string, ...}
//   pluck  {string, vel 0..1, speed, y, dir ±1, snap 0..1}
//   bloom  {strings, level 0..2, dir}   a sweep over five or more
//   damp   {strings, x, y}              a palm held still over ringing strings
//   grab   {string, x, y}               a pinch has hold of a string
//   pull   {string, x, y, pull}         every frame while it does
//   drop   {string}                     the holding hand was lost: no pluck
//
// SPDX-License-Identifier: GPL-3.0-only

import {OneEuro} from './euro.js';
import {STRINGS} from './strings.js';

// MediaPipe hand landmarks
const WRIST = 0, THUMB_TIP = 4, INDEX_MCP = 5, INDEX_TIP = 8, MIDDLE_MCP = 9, PINKY_MCP = 17;
export const TIPS = [8, 12, 16, 20, 4];
const PALM = [0, 5, 9, 13, 17];
const ALL = STRINGS.map((_, i) => i);

// Lengths in palm widths, speeds in palm widths a second, times in ms
export const MIN_SPEED = 0.4;    // slower than this does not pluck
const FULL_SPEED = 20;           // this fast is as loud as a pluck gets
const ARM = 0.15, ARM_NEW = 0.3; // how far from a string a tip must have been; for a hand just found, whose points still settle
const SETTLE_MS = 60;
const ACROSS = 0.17, ACROSS_MS = 170; // or, whatever it did before: from this far on one side to this far on the other, in this time
const JUMP = [0.1, 0.4], NOISE = 0.03;   // a jump that counts, by how much the tip trembled before; taken until that is known
const PATH_MS = 700, DRIFT_MS = 270;
const REPLUCK_MS = 70;           // one tip, one string; and one string, tips side by side
// The fingers of a hand that goes over a string follow each other within this time: one strum, so a hand's sweep is a
// clean glissando. Fingers that move on their own each pluck; and so do those of a hand slow enough to hear them apart
const WAKE_MS = 190, WHOLE_HAND = 0.5;
export const NEAR = 0.35;
const LOST_MS = 80;              // a hand unseen this long is gone; a shorter gap is a frame the tracker missed
const SAME_HAND = 3.5, SAME_HAND_H = 0.45;   // a hand moves at most this far between frames (palm widths; picture heights)
const SWEEP_STRINGS = 5, SWEEP_MS = 700, SWEEP_END_MS = [130, 260], SWEEP_SAME_MS = 700;
const LEVEL_MS = 2000;           // sweeps closer than this climb
const OPEN_MS = 250, STILL = 0.3, COVER = 0.1;
// Thumb to index tip, in palm sizes (3-D): touching tips read about 0.2, a relaxed hand 0.5 or more
const PINCH_ON = 0.3, PINCH_OFF = 0.42, PINCH_APART = 0.05, GRAB = 0.3;
const CLOSING = 0.5, CLOSING_BY = 0.03;   // a gap this small and falling this much a frame: a pinch on its way, not a pluck
const AFTER_SNAP_MS = 150;
const FULL_PULL = 0.5;           // pulled this far, a string is let go at full strength
const TIP_BETA = 5;              // Hz of cutoff per palm width a second
const FOLD = 1, UNFOLD = 1.15, STRAIGHT = 1.2;   // finger reach: folded reads 0.6 to 1.1, straight about 1.35
const THUMB_OUT = 1.05;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const dist = (p, a, b, aspect) => Math.hypot((p[a].x - p[b].x) * aspect, p[a].y - p[b].y, aspect === 1 ? (p[a].z ?? 0) - (p[b].z ?? 0) : 0);
const palmSize = (p, aspect) => Math.max(dist(p, WRIST, MIDDLE_MCP, aspect), dist(p, INDEX_MCP, PINKY_MCP, aspect));
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

// How hard a tip at this speed plucks: by ratio, as loudness is heard
export const velocity = speed => clamp(Math.log(speed / MIN_SPEED) / Math.log(FULL_SPEED / MIN_SPEED));

// How far out each finger is: tip to wrist over middle joint to wrist (the
// thumb: to the little finger's knuckle), above 1 when it is not folded
function reach(p, tip, aspect) {
  return tip === THUMB_TIP ? dist(p, 4, PINKY_MCP, aspect) / dist(p, 2, PINKY_MCP, aspect)
    : dist(p, tip, WRIST, aspect) / dist(p, tip - 2, WRIST, aspect);
}

// The slope of coordinate k over the points {t, [k]}, per second, by least
// squares, and its standard error (of points that lie on a line, none)
function slope(points, k) {
  const n = points.length, t0 = mean(points.map(p => p.t)), v0 = mean(points.map(p => p[k]));
  let num = 0, den = 0, rest = 0;
  for (const p of points) { num += (p.t - t0) * (p[k] - v0); den += (p.t - t0) ** 2; }
  if (n < 3 || !den) return {by: den ? 1000 * num / den : 0, error: Infinity};
  const by = num / den;
  for (const p of points) rest += (p[k] - v0 - by * (p.t - t0)) ** 2;
  return {by: 1000 * by, error: 1000 * Math.sqrt(rest / (n - 2) / den)};
}
// How much a series trembles, as a standard deviation: the median size of
// its bends (second differences), which a steady move has none of, and one
// that has just begun few
function tremble(a) {
  const bends = a.slice(2).map((x, i) => Math.abs(x - 2 * a[i + 1] + a[i])).sort((x, y) => x - y);
  return bends[bends.length >> 1] / 1.65;
}

// One fingertip against the strings
class Tip {
  constructor(id) {
    this.id = id;
    this.fx = new OneEuro();
    this.fy = new OneEuro();
    this.playing = false;
    this.reset();
  }

  reset() {
    this.path = [];                          // {t, x, y} of the last PATH_MS, in picture heights
    this.at = null;                          // {x, y} in stage units
    this.side = ALL.map(() => 0);            // the side of each string it can pluck from; 0: none
    this.beyond = ALL.map(() => ({}));       // when it was last ACROSS away on each side, {-1: t, 1: t}
    this.late = ALL.map(() => null);         // a crossing not yet sure to be one, {t, y}
    this.plucked = ALL.map(() => -Infinity);
    this.run = null;                         // the sweep it is on
    this.fx.reset();
    this.fy.reset();
  }

  // Is it going sideways, and how fast in all (palm widths a second)?
  // Going means either a jump in the last 75 ms that its trembling before
  // that does not explain, or a drift too steady to be a tremble
  speeds(palm) {
    const p = this.path, now = p.at(-1);
    const since = ms => p.find(q => now.t - q.t <= ms && q !== now) ?? p.at(-2);
    const over = q => { const s = palm * (now.t - q.t) / 1000; return [(now.x - q.x) / s, (now.y - q.y) / s]; };
    const from = since(75), [vx, vy] = over(from), [ux, uy] = over(since(40));
    const all = Math.max(Math.hypot(vx, vy / 2), 0.8 * Math.hypot(ux, uy / 2));
    const before = p.slice(0, p.indexOf(from) + 1), noise = before.length < 6 ? NOISE : tremble(before.map(q => q.x)) / palm;
    const jump = Math.abs(now.x - from.x) / palm;
    const quick = jump >= clamp(8 * noise, ...JUMP) && Math.max(Math.abs(vx), Math.abs(ux)) >= MIN_SPEED;
    const recent = p.filter(q => now.t - q.t <= DRIFT_MS), {by, error} = slope(recent, 'x');
    return {moving: quick || (Math.abs(by) / palm >= MIN_SPEED && Math.abs(by) > 6 * error), all};
  }
}

class Hand {
  constructor(t) {
    this.since = t;
    this.tips = TIPS.map(id => new Tip(id));
    this.palm = null;
    this.gap = null;
    this.wasOpen = false;                    // its thumb and index finger have been seen apart
    this.pinched = false;
    this.hold = null;                        // {string, x, y, pull}
    this.px = new OneEuro(2);
    this.py = new OneEuro(2);
    this.quietUntil = -Infinity;
    this.centres = [];                       // where the open palm has been
    this.plucked = ALL.map(() => ({t: -Infinity, dir: 0}));
    this.lastPluck = -Infinity;
    this.bloomed = {t: -Infinity, dir: 0};
    this.damping = false;
    this.v = {x: 0, y: 0};
  }
}

export class Harp {
  constructor() {
    this.hands = [];
    this.pluckedAt = ALL.map(() => -Infinity);
    this.ringsUntil = ALL.map(() => -Infinity);
    this.sweeps = {t: -Infinity, level: -1};
    this.keys = {run: null};
    this.late = [];                          // blooms of sweeps a new one cut short: after this frame's plucks
    this.state = {near: ALL.map(() => 0), lean: ALL.map(() => null), hands: []};
  }

  // One frame: t (ms), aspect (the stage's width / height), hands
  // [{pts: 21 stage points, world: 21 world landmarks or null}]
  push({t, aspect, hands}) {
    const events = [];
    this.hands = this.hands.filter(h => {
      if (t - h.t <= LOST_MS) return true;
      if (h.hold) events.push({type: 'drop', string: h.hold.string});
      // Swept, and out of the picture: the bloom is still due
      for (const {run} of h.tips) if (run?.full && !run.done) this.finish(t, run, h, events);
      return false;
    });
    const seen = this.follow(t, hands, aspect);
    const plucks = [];
    for (const [hand, {pts, world}] of seen) this.hand(t, hand, pts, world, aspect, plucks, events);
    // Two tips over one string in one frame are one pluck, the harder
    plucks.sort((a, b) => a.t - b.t);
    for (const p of plucks) {
      const twin = events.find(e => e.type === 'pluck' && e.string === p.string);
      if (twin) { twin.vel = Math.max(twin.vel, p.vel); continue; }
      if (t - this.pluckedAt[p.string] < REPLUCK_MS || this.held(p.string)) continue;
      events.push(p);
      this.pluckedAt[p.string] = t;
      this.ring(t, p.string);
    }
    for (const hand of this.hands) for (const tip of hand.tips) this.endSweep(t, tip, hand, events);
    events.push(...this.late.splice(0));
    this.damp(t, seen, aspect, events);
    this.look(aspect);
    return events;
  }

  // A key: string i at a middle velocity. Up or down the keys is a sweep too
  key(t, i) {
    const events = [];
    this.endSweep(t, this.keys, null, events);
    if (this.held(i)) return events;
    events.push({type: 'pluck', string: i, vel: 0.55, speed: null, y: 0.4, dir: i % 2 ? -1 : 1, snap: 0, t});
    this.pluckedAt[i] = t;
    this.ring(t, i);
    this.sweep(t, i, Math.sign(i - (this.keys.run?.strings.at(-1) ?? i)), this.keys);
    this.endSweep(t, this.keys, null, events);
    events.push(...this.late.splice(0));
    return events;
  }

  // For the keys' sweeps, which no frame ends
  tick(t) {
    const events = [];
    this.endSweep(t, this.keys, null, events);
    return events;
  }

  held(i) { return this.hands.some(h => h.hold?.string === i); }
  ring(t, i) { this.ringsUntil[i] = t + 1000 * STRINGS[i].decay; }

  // Which hand of the last frame each hand is: the nearest to where it was
  // heading. A hand too far from any is new
  follow(t, hands, aspect) {
    const pairs = [], out = [];
    hands.forEach(({pts}, i) => {
      const x = mean(PALM.map(k => pts[k].x)) * aspect, y = mean(PALM.map(k => pts[k].y)), size = palmSize(pts, aspect);
      hands[i].centre = {x, y, size};
      for (const h of this.hands) {
        const dt = (t - h.t) / 1000;
        const moved = Math.hypot(x - h.centre.x, y - h.centre.y), off = Math.hypot(x - h.centre.x - h.v.x * dt, y - h.centre.y - h.v.y * dt);
        if (moved < Math.max(SAME_HAND * h.palm, SAME_HAND_H)) pairs.push({h, i, d: Math.min(moved, off)});
      }
    });
    const taken = new Set(), got = new Map();
    for (const {h, i} of pairs.sort((a, b) => a.d - b.d)) if (!taken.has(h) && !got.has(i)) { taken.add(h); got.set(i, h); }
    hands.forEach((input, i) => {
      let h = got.get(i);
      const {centre} = input;
      if (!h) this.hands.push(h = new Hand(t));
      else {
        const dt = (t - h.t) / 1000;
        if (dt > 0) h.v = {x: (centre.x - h.centre.x) / dt, y: (centre.y - h.centre.y) / dt};
      }
      h.t = t;
      h.centre = centre;
      // A hand's size changes slowly; its reading does not always
      h.palm = h.palm === null ? centre.size : h.palm + 0.3 * (centre.size - h.palm);
      out.push([h, input]);
    });
    return out;
  }

  hand(t, hand, pts, world, aspect, plucks, events) {
    const w = world ?? pts, wa = world ? 1 : aspect, palm = hand.palm;
    hand.pts = pts;
    hand.spread = [Math.min(...pts.map(p => p.x)), Math.max(...pts.map(p => p.x))];

    // The pinch
    const gap = dist(w, THUMB_TIP, INDEX_TIP, wa) / palmSize(w, wa);
    const closing = gap < CLOSING && hand.gap !== null && hand.gap - gap > CLOSING_BY;
    const others = Math.min(...[12, 16, 20].map(k => dist(w, THUMB_TIP, k, wa))) / palmSize(w, wa);
    hand.gap = gap;
    hand.px.beta = hand.py.beta = TIP_BETA / palm;
    const x = hand.px.push(t, (pts[THUMB_TIP].x + pts[INDEX_TIP].x) / 2 * aspect) / aspect;
    const y = hand.py.push(t, (pts[THUMB_TIP].y + pts[INDEX_TIP].y) / 2);
    if (gap > PINCH_OFF) {
      hand.wasOpen = true;
      hand.pinched = false;
      if (hand.hold) this.letGo(t, hand, events);
    } else if (!hand.pinched && hand.wasOpen && gap < PINCH_ON && others - gap >= PINCH_APART) {
      hand.pinched = true;
      const string = ALL.reduce((a, b) => Math.abs(x - STRINGS[b].x) < Math.abs(x - STRINGS[a].x) ? b : a);
      if (Math.abs(x - STRINGS[string].x) * aspect / palm <= GRAB && y > 0 && y < 1 && !this.held(string)) {
        hand.hold = {string, x, y, pull: 0};
        this.ringsUntil[string] = -Infinity;
        events.push({type: 'grab', string, x, y});
      }
    }
    if (hand.hold) {
      Object.assign(hand.hold, {x, y, pull: (x - STRINGS[hand.hold.string].x) * aspect / palm});
      events.push({type: 'pull', ...hand.hold});
    }

    // The fingertips
    const quiet = hand.hold || t < hand.quietUntil;
    const arm = t - hand.since < SETTLE_MS ? ARM_NEW : ARM;
    let straight = 0;
    for (const tip of hand.tips) {
      const p = pts[tip.id], r = reach(w, tip.id, wa);
      if (r > STRAIGHT || (tip.id === THUMB_TIP && r > THUMB_OUT)) straight++;
      const inside = p.x > -0.05 && p.x < 1.05 && p.y > -0.03 && p.y < 1.03;
      const playing = inside && !quiet && r > (tip.playing ? FOLD : tip.id === THUMB_TIP ? THUMB_OUT : UNFOLD);
      if (playing !== tip.playing) tip.reset();
      tip.playing = playing;
      const now = {t, x: p.x * aspect, y: p.y};
      tip.fx.beta = tip.fy.beta = TIP_BETA / palm;
      tip.at = {x: tip.fx.push(t, now.x) / aspect, y: tip.fy.push(t, now.y)};
      if (!playing) { tip.path = []; continue; }
      const before = tip.path.at(-1), was = tip.last;
      tip.last = {x: p.x, y: p.y, t};
      tip.path = tip.path.filter(q => t - q.t <= PATH_MS);
      if (before && !tip.path.includes(before)) tip.path.push(before);
      tip.path.push(now);
      const pinching = closing && (tip.id === THUMB_TIP || tip.id === INDEX_TIP);
      let speeds = null;
      const strike = (i, dir, at, y) => {
        tip.late[i] = null;
        if (pinching || t - tip.plucked[i] < REPLUCK_MS) return;
        const mine = hand.plucked[i], follows = mine.dir === dir && mine.tip !== tip.id && Math.abs(at - mine.t) < WAKE_MS && hand.v.x * dir / palm > WHOLE_HAND * speeds.all;
        if (!follows) plucks.push({type: 'pluck', string: i, vel: velocity(speeds.all), speed: speeds.all, y, dir, snap: 0, t: at});
        tip.plucked[i] = hand.lastPluck = t;
        hand.plucked[i] = {t: Math.max(at, mine.dir === dir ? mine.t : at), dir, tip: tip.id};
      };
      for (const i of ALL) {
        const d = (p.x - STRINGS[i].x) * aspect / palm, from = tip.side[i], here = Math.sign(d);
        if (from && d * from <= 0) {
          // Crossed: between the last frame and this one, at u of the way
          speeds ??= tip.speeds(palm);
          const span = p.x - was.x, u = span ? clamp((STRINGS[i].x - was.x) / span) : 1;
          const at = was.t + u * (t - was.t), y = clamp(was.y + u * (p.y - was.y));
          tip.side[i] = 0;
          if (speeds.moving) strike(i, -from, at, y);
          else tip.late[i] = {t: at, y, dir: -from};
        }
        if (Math.abs(d) > ACROSS) {
          const late = tip.late[i];
          if (late && late.dir === here && t - tip.beyond[i][-here] <= ACROSS_MS) { speeds ??= tip.speeds(palm); strike(i, here, late.t, late.y); }
          tip.late[i] = null;
          tip.beyond[i][here] = t;
        }
        if (Math.abs(d) > arm) tip.side[i] = here;
      }
    }
    // The sweeps, in the order the strings were crossed
    for (const tip of hand.tips) {
      const crossed = ALL.filter(i => tip.plucked[i] === t);
      if (!crossed.length) continue;
      const dir = Math.sign(tip.path.at(-1).x - tip.path.at(-2).x);
      if (dir < 0) crossed.reverse();
      for (const [k, i] of crossed.entries()) {
        this.sweep(tip.path.at(-2).t + (k + 1) / crossed.length * (t - tip.path.at(-2).t), i, dir, tip, hand);
      }
    }

    // An open palm at rest
    const open = straight === TIPS.length && !hand.pinched;
    if (!open) hand.centres = [];
    hand.centres.push({t, x: hand.centre.x, y: hand.centre.y});
    const c = hand.centres;
    while (c.length > 2 && t - c[1].t >= OPEN_MS) c.shift();
    hand.damping = open && t - hand.lastPluck >= OPEN_MS && t - c[0].t >= OPEN_MS && Math.hypot(slope(c, 'x').by, slope(c, 'y').by) / palm < STILL;
  }

  letGo(t, hand, events) {
    const {string, y, pull} = hand.hold;
    const vel = 0.6 + 0.4 * clamp(Math.abs(pull) / FULL_PULL);
    hand.hold = null;
    hand.quietUntil = t + AFTER_SNAP_MS;
    hand.lastPluck = this.pluckedAt[string] = t;
    this.ring(t, string);
    events.push({type: 'pluck', string, vel, speed: null, y: clamp(y), dir: pull > 0 ? -1 : 1, snap: vel, pull, t});
  }

  // who (a tip, or the keys) has crossed string i at time t, going dir
  sweep(t, i, dir, who, hand = null) {
    const r = who.run;
    if (r && !r.done && dir && (r.dir === dir || !r.dir) && (i - r.strings.at(-1)) * dir > 0 && t - r.times.at(-1) < SWEEP_MS / 2) {
      r.dir = dir;
      r.strings.push(i);
      r.times.push(t);
      if (r.times.length >= SWEEP_STRINGS && t - r.times.at(-SWEEP_STRINGS) <= SWEEP_MS) r.full = true;
    } else {
      if (r?.full && !r.done) this.finish(t, r, hand, this.late);
      who.run = {dir, strings: [i], times: [t]};
    }
  }

  // The bloom follows the sweep's last pluck: at once at the last string of
  // all, else when no other has come for a little longer than they were apart
  endSweep(t, who, hand, events) {
    const r = who.run;
    if (!r?.full || r.done) return;
    const n = r.times.length, gap = (r.times[n - 1] - r.times[0]) / (n - 1);
    const edge = r.strings.at(-1) === (r.dir > 0 ? ALL.length - 1 : 0);
    if (edge || t - r.times[n - 1] >= clamp(1.4 * gap, ...SWEEP_END_MS)) this.finish(t, r, hand, events);
  }

  finish(t, r, hand, events) {
    r.done = true;
    // The other fingers of the hand come over the same strings: one sweep, one bloom
    if (hand) {
      if (t - hand.bloomed.t < SWEEP_SAME_MS && hand.bloomed.dir === r.dir) return;
      hand.bloomed = {t, dir: r.dir};
    }
    this.sweeps = {t, level: t - this.sweeps.t < LEVEL_MS ? Math.min(2, this.sweeps.level + 1) : 0};
    events.push({type: 'bloom', strings: r.strings, level: this.sweeps.level, dir: r.dir});
  }

  damp(t, seen, aspect, events) {
    for (const [hand] of seen) {
      if (!hand.damping) continue;
      const margin = COVER * hand.palm / aspect;
      const under = ALL.filter(i => STRINGS[i].x > hand.spread[0] - margin && STRINGS[i].x < hand.spread[1] + margin);
      const strings = under.filter(i => t < this.ringsUntil[i] && t - this.pluckedAt[i] >= 60);
      if (!strings.length) continue;
      for (const i of strings) this.ringsUntil[i] = -Infinity;
      events.push({type: 'damp', strings, x: mean(PALM.map(k => hand.pts[k].x)), y: mean(PALM.map(k => hand.pts[k].y))});
    }
  }

  look(aspect) {
    const near = ALL.map(() => 0), lean = ALL.map(() => null);
    for (const hand of this.hands) for (const tip of hand.tips) {
      if (!tip.playing || !tip.at) continue;
      for (const i of ALL) {
        const d = (tip.at.x - STRINGS[i].x) * aspect / hand.palm, n = 1 - Math.abs(d) / NEAR;
        if (n > near[i] && !this.held(i)) { near[i] = n; lean[i] = {x: tip.at.x, y: tip.at.y}; }
      }
    }
    this.state = {near, lean, hands: this.hands.map(h => ({tips: h.tips.map(tip => ({...tip.at, playing: tip.playing})),
      palm: h.palm, gap: h.gap, hold: h.hold, damping: h.damping, spread: h.spread, centre: {x: h.centre.x / aspect, y: h.centre.y},
      speed: h.palm ? Math.hypot(h.v.x, h.v.y) / h.palm : 0}))};
  }
}
