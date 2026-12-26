// What is drawn over the camera, at the display's rate: the face's outline
// and the hand's bones, the lips and the rings that leave them (and come back
// as the echo does, a beat later), the ladder, the heart on the chest with
// its wave across the stage and its thread to the lips, the halo of a held
// note, and the wordless hints. Draws only; main.js says what happens.
// Nothing large gets brighter on a beat: a screen that flashes lights the
// face, and the camera would read that as its pulse.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp, mix, ease} from './filters.js';
import {RUNGS, HOME, LADDER, HOLD_BEATS} from './gestures.js';
import {Trace} from './heart.js';
import {BONES, INDEX_TIP} from './mesh.js';
import {puppetHand} from './puppet.js';

const ROSE = [255, 146, 184], LILAC = [196, 164, 255], MINT = [120, 238, 214], CREAM = [255, 238, 196], INK = [22, 14, 34], BLOOD = [255, 84, 122];
const CALM = [44, 70, 200], WARM = [255, 140, 60];   // the whole stage, below and above the resting rate
const css = ([r, g, b], a = 1) => `rgb(${r | 0} ${g | 0} ${b | 0} / ${clamp(a)})`;
const blend = (a, b, u) => a.map((v, i) => mix(v, b[i], u));
// Low notes are rose, high ones mint, by way of lilac
export const colour = rung => { const u = 2 * rung / (RUNGS - 1); return u < 1 ? blend(ROSE, LILAC, u) : blend(LILAC, MINT, u - 1); };

const RING_S = 1.7, MAX_RINGS = 90;
const IDLE_MS = 5000, FIRST_IDLE_MS = 900;   // the hints wait this long; while the heart is read, hardly at all
const CLIMB_MS = 3000;                       // the hint's hand, once up the ladder
const TURN_MS = 4500;                        // the two hints take turns
const AHEAD_MS = 35;                         // the wave's peak, after its beat
const THREAD_MS = 280;                       // a beat leaves the heart this long before it reaches the lips
const WAVE_S = 3.2;                          // how much time the stage is wide
const FONT = 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif';
const outQuad = u => 1 - (1 - u) * (1 - u), outCubic = u => 1 - (1 - u) ** 3;
const smooth = u => u * u * (3 - 2 * u);

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    this.w = this.h = 1;
    this.frame = {w: 640, h: 480};
    this.shape = null;           // as last received, in stage pixels
    this.face = null;            // as drawn: eased from frame to frame
    this.drawn = null;           // the puppet's eyes and brows
    this.s = null;               // the singer's state
    this.rings = [];
    this.sparks = [];
    this.swell = Array(RUNGS).fill(0);        // each rung's glow, eased
    this.kick = Array(RUNGS).fill(-Infinity); // when it was last stepped on
    this.mouthFlash = {open: -Infinity, close: -Infinity, choir: -Infinity};
    this.dot = HOME;
    this.presence = this.halo = this.level = this.choir = this.hint = this.handHint = 0;
    this.sides = {'-1': 0, 1: 0.4};           // how much of a ladder there is on each side
    this.phase = 0;
    this.seenAt = this.actedAt = performance.now();
    this.sung = this.handed = false;          // whether each gesture has been found
    this.hand = null;                         // its 21 points on the stage
    this.handSeen = 0;
    this.trace = new Trace();
    this.heart = {phase: 'looking', fill: 0, depth: 0};
    this.arrivedAt = -Infinity;
    this.solid = this.tint = this.pulse = 0;  // how full the heart mark is; the stage's colour; the wave now
    this.spot = null;                         // where the heart is
    this.t = null;
    this.stats = {rings: 0, steps: 0, blooms: 0, beats: 0};
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) [this.canvas.width, this.canvas.height] = [w, h];
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    [this.w, this.h] = [r.width, r.height];
  }

  // The camera's picture (normalized) on the stage: mirrored, and cut as
  // object-fit: cover cuts it
  point({x, y}) {
    const {w, h} = this.frame, k = Math.max(this.w / w, this.h / h);
    return {x: this.w / 2 - (x - 0.5) * w * k, y: this.h / 2 + (y - 0.5) * h * k};
  }

  rungY(place) { return this.h * mix(LADDER.bottom, LADDER.top, place / (RUNGS - 1)); }

  // One frame of the singer, with what the face worker sent
  push(state, events, data, now) {
    this.s = state;
    if (data?.frame) this.frame = data.frame;
    if (data?.shape) {
      this.shape = Object.fromEntries(Object.entries(data.shape).map(([k, list]) => [k, list.map(p => this.point(p))]));
      this.drawn = data.drawn && {blink: data.drawn.blink, eyes: data.drawn.eyes.map(e => ({centre: this.point(e.centre), brow: e.brow.map(p => this.point(p))}))};
      this.face ??= structuredClone(this.shape);
    }
    const few = this.calm.matches;
    for (const e of events) {
      this.actedAt = now;
      if (e.type === 'hand') this.handed = true;
      if (e.type === 'open') {
        this.sung = true;
        this.mouthFlash.open = now;
        this.phase = 0;
        this.ring(now, 0, 0.35 + 0.65 * e.velocity);
      } else if (e.type === 'close') {
        this.mouthFlash.close = now;
      } else if (e.type === 'step') {
        this.stats.steps++;
        // Every rung passed on the way lights up, the one reached the most
        for (let i = Math.min(e.from, e.to); i <= Math.max(e.from, e.to); i++) if (i !== e.from) this.swell[i] = Math.max(this.swell[i], 0.5);
        this.kick[e.to] = now;
        for (let i = 0; i < (few ? 2 : 6); i++) this.spark(this.ladderX(state.side), this.rungY(e.to), now, colour(e.to), 0.5, -Math.PI * (0.65 + 0.7 * Math.random()));
      } else if (e.type === 'choir' && e.on) {
        this.mouthFlash.choir = now;
        for (const side of [-1, 1]) this.ring(now, side, 0.6);
      } else if (e.type === 'bloom') {
        this.stats.blooms++;
        this.burst(now, few ? 4 : 14, 0.8);
      } else if (e.type === 'bell') {
        this.burst(now, few ? 2 : 6, 1.2, -Math.PI / 2 + (e.n % 2 ? 0.6 : -0.6));
      }
    }
  }

  // The hand, as the hand worker sent it; null: none
  pushHand(points) { this.hand = points?.map(p => this.point(p)) ?? null; }

  // A beat of the heart, ahead of its time; and no heart any more
  beat(beat) {
    this.trace.push(beat);
    this.stats.beats++;
    if (beat.first) this.arrivedAt = beat.t;
  }
  still() { this.trace.clear(); }

  // Sparks off the halo, all round or about one direction
  burst(now, n, speed, towards = null) {
    const f = this.box();
    if (!f) return;
    for (let i = 0; i < n; i++) {
      const a = towards === null ? 2 * Math.PI * i / n : towards + 0.5 * (Math.random() - 0.5);
      this.spark(f.x + 0.6 * f.h * Math.cos(a), f.y + 0.62 * f.h * Math.sin(a), now, CREAM, speed, a);
    }
  }

  spark(x, y, t0, rgb, speed, angle) {
    const v = this.h * 0.16 * speed * (0.6 + 0.8 * Math.random());
    this.sparks.push({x, y, t0, rgb, vx: v * Math.cos(angle), vy: v * Math.sin(angle), r: 2 + 3 * Math.random(), life: 700 + 700 * Math.random()});
  }

  // A ring leaves the mouth. side 0: the singer; −1, 1: the choir
  ring(now, side, level, ghost = false) {
    const m = this.mouth(), f = this.box();
    if (!m || !f || this.rings.length >= MAX_RINGS) return;
    const s = this.s, v = ghost ? 0 : s.vowel, rung = ghost ? HOME : s.rung;
    const small = mix(1.25, 0.72, rung / (RUNGS - 1)) * (side ? 0.75 : 1);
    const wide = v > 0 ? mix(1, 1.45, v) : mix(1, 0.72, -v), tall = v > 0 ? mix(0.9, 0.5, v) : mix(0.9, 1.2, -v);
    if (!ghost) this.stats.rings++;
    const ring = {x: m.x + side * m.rx * 1.7, y: m.y, t0: now, side, level, ghost, wide, tall, echo: 0,
      from: m.rx * (side ? 0.5 : 0.9), reach: f.h * (0.22 + 0.5 * level) * small, rgb: side ? CREAM : colour(rung),
      drift: (ghost ? 0 : side * 0.22) * f.h};
    this.rings.push(ring);
    // The echo sings it again, a beat later, and once more: fainter and larger
    const [beat] = this.trace.around(now);
    if (!beat || ghost || side) return;
    for (const k of this.choir > 0.5 ? [1] : [1, 2]) this.rings.push({...ring, echo: k, t0: now + 1000 * k * beat.period, depth: beat.depth, reach: ring.reach * (1 + 0.45 * k), from: ring.from * (1 + 0.3 * k)});
  }

  mouth() {
    const o = this.face?.outer;
    if (!o) return null;
    const a = o[0], b = o[10];
    let top = Infinity, bottom = -Infinity;
    for (const p of o) { top = Math.min(top, p.y); bottom = Math.max(bottom, p.y); }
    return {x: (a.x + b.x) / 2, y: (top + bottom) / 2, rx: Math.hypot(a.x - b.x, a.y - b.y) / 2, ry: (bottom - top) / 2};
  }

  box() {
    const o = this.face?.oval;
    if (!o) return null;
    const a = o[0], b = o[18], c = o[9], d = o[27];
    return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, h: Math.hypot(a.x - b.x, a.y - b.y), w: Math.hypot(c.x - d.x, c.y - d.y)};
  }

  ladderX(side) { const d = Math.max(44, Math.min(130, this.w * 0.1)); return side > 0 ? this.w - d : d; }

  // The chest: under the chin, and always on the stage
  chest() {
    const f = this.box(), low = this.h - Math.max(64, 0.1 * this.h);
    return f && this.presence > 0.5 ? {x: f.x, y: Math.min(low, f.y + 0.5 * f.h + 0.3 * f.h)} : {x: this.w / 2, y: low};
  }

  // Per display frame. live: a picture has come; heart: heart.js's status
  draw(now, {live = true, heart = this.heart, warm = 0} = {}) {
    this.resize();
    const {ctx, w, h, s} = this, dt = this.t === null ? 0 : clamp((now - this.t) / 1000, 0, 0.1);
    this.t = now;
    this.heart = heart;
    this.pulse = this.trace.at(now);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = ctx.lineJoin = 'round';
    if (this.shape && this.face) {
      const a = ease(dt, 0.022);
      for (const k of Object.keys(this.face)) this.face[k].forEach((p, i) => { p.x += (this.shape[k][i].x - p.x) * a; p.y += (this.shape[k][i].y - p.y) * a; });
    }
    const seen = !!s?.seen, reading = heart.phase === 'reading', to = (k, v, tau) => this[k] += (v - this[k]) * ease(dt, tau);
    if (!seen) this.seenAt = now;
    to('presence', seen ? 1 : 0, 0.25);
    to('level', s?.singing ? s.open : 0, s?.singing ? 0.03 : 0.12);
    to('choir', s?.choir ? 1 : 0, 0.12);
    to('halo', s?.blooming ? 1 : 0, s?.blooming ? 0.9 : 0.6);
    to('handSeen', this.hand ? 1 : 0, 0.08);
    to('tint', warm, 5);
    // The hints: the mouth, and a hand beside the face, in turn until each has been found
    const idle = live && seen && !s.singing && now - Math.max(this.actedAt, this.seenAt) > (reading || !this.sung ? FIRST_IDLE_MS : IDLE_MS);
    const forHand = !this.handed && !this.hand && (this.sung || (now - this.seenAt) % (2 * TURN_MS) > TURN_MS);
    to('hint', idle && !forHand && s.near < 0.7 ? 1 : 0, idle ? 0.35 : 0.08);
    to('handHint', live && forHand && (idle || (seen && this.sung)) ? 1 : 0, 0.3);

    if (Math.abs(this.tint) > 0.01) { ctx.fillStyle = css(this.tint < 0 ? CALM : WARM, (this.tint < 0 ? 0.2 : 0.15) * Math.abs(this.tint)); ctx.fillRect(0, 0, w, h); }
    if (!live || this.presence < 0.99) this.searching(now, live ? 1 - this.presence : 1);
    const there = this.face && this.presence > 0.01;
    if (there) {
      ctx.globalAlpha = this.presence;
      this.drawHalo(now);
      if (this.drawn) this.drawPuppet(); else this.drawOutline();
      this.emit(now, dt);
    }
    if (live) this.drawWave(now, dt);
    this.drawRings(now);
    if (live && s) this.drawLadder(now, dt);
    if (there) { ctx.globalAlpha = this.presence; this.drawLips(now); }
    if (live) { this.drawThread(now); this.drawHeart(now, dt); }
    this.drawHand(now);
    this.drawSparks(now);
    ctx.globalAlpha = 1;
  }

  // Rings while it sings: the higher the note, the faster
  emit(now, dt) {
    const s = this.s, slow = this.calm.matches ? 0.5 : 1;
    if (s.singing) {
      const rate = 2.2 * 2 ** (s.rung / 5) * slow;
      this.phase += rate * dt;
      if (this.phase >= 1) {
        this.phase %= 1;
        this.ring(now, 0, s.open);
        if (s.choir) for (const side of [-1, 1]) this.ring(now, side, s.open * 0.8);
      }
    } else if (this.hint > 0.3) {
      // The ghost sings along with the hint's mouth
      const u = this.ghost(now);
      this.phase += dt * 1.6 * u;
      if (this.phase >= 1) { this.phase %= 1; this.ring(now, 0, 0.3 * u, true); }
    }
  }

  // The hint's mouth: opens and shuts in a slow loop, 0..1
  ghost(now) { return smooth(clamp(0.5 - 0.75 * Math.cos(now / 480))); }

  ellipse(x, y, rx, ry) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, 2 * Math.PI);
  }

  // A line with a soft glow about it
  glow(rgb, width, alpha) {
    const c = this.ctx;
    // Dark under it, so that it reads on a bright picture
    c.lineWidth = width * 1.9 + 1.5;
    c.strokeStyle = css(INK, 0.28 * alpha);
    c.stroke();
    for (const [k, a] of [[4.5, 0.1], [2.4, 0.18], [1, 0.9]]) {
      c.lineWidth = width * k;
      c.strokeStyle = css(rgb, alpha * a);
      c.stroke();
    }
  }

  drawRings(now) {
    this.rings = this.rings.filter(r => now - r.t0 < RING_S * 1000);
    for (const r of this.rings) {
      if (now < r.t0) continue;
      const fresh = r.ghost ? 0.4 * this.hint : r.side ? 0.5 : r.echo ? 0.36 * r.depth / r.echo : 0.85;
      const u = (now - r.t0) / 1000 / RING_S, g = r.from + r.reach * outQuad(u);
      // The vibrato is seen, too: four to a beat
      const [beat] = this.trace.around(now), wave = beat && !this.calm.matches ? 1 + 0.02 * beat.depth * Math.sin(8 * Math.PI * (now - beat.t) / (1000 * beat.period) + u * 9) : 1;
      this.ellipse(r.x + r.drift * u, r.y, g * r.wide * wave, g * r.tall * wave);
      this.ctx.globalAlpha = 1;
      this.glow(r.rgb, (2 + 5 * r.level) * (1 - 0.6 * u) * (1 + 0.6 * this.pulse), (1 - u) ** 1.4 * fresh);
    }
  }

  // A closed curve through the points; dy(i) moves each
  curve(points) {
    const c = this.ctx, n = points.length, mid = (a, b) => [(a.x + b.x) / 2, (a.y + b.y) / 2];
    c.moveTo(...mid(points[n - 1], points[0]));
    for (let i = 0; i < n; i++) c.quadraticCurveTo(points[i].x, points[i].y, ...mid(points[i], points[(i + 1) % n]));
    c.closePath();
  }

  drawLips(now) {
    const c = this.ctx, s = this.s, f = this.box(), unit = f.h / 260;
    const since = k => (now - this.mouthFlash[k]) / 1000;
    const flash = Math.max(0, 1 - since('open') / 0.25), shut = Math.max(0, 1 - since('close') / 0.45);
    const rgb = colour(s.rung);
    // Nearly open: the outline brightens before anything sounds
    const near = s.singing ? 1 : s.near;
    c.beginPath();
    this.curve(this.face.outer);
    this.curve(this.face.inner);
    c.fillStyle = css(rgb, 0.1 + 0.12 * near + 0.25 * this.level + 0.4 * flash + 0.3 * shut);
    c.fill('evenodd');
    c.beginPath();
    this.curve(this.face.outer);
    this.glow(rgb, (1.6 + 1.2 * near + 6 * this.level + 3 * flash) * (1 + 0.4 * this.pulse) * unit, 0.4 + 0.4 * near + 0.2 * this.level);
    // Shut: the "m", a line that closes in on the lips
    if (shut > 0) {
      const m = this.mouth(), u = 1 - shut;
      this.ellipse(m.x, m.y, m.rx * (1.9 - 0.9 * outCubic(u)), m.rx * (0.9 - 0.8 * outCubic(u)));
      this.glow(rgb, 3 * unit, 0.8 * shut);
    }
    // The choir: a pair of fainter mouths to either side
    const joined = Math.max(this.choir, 1 - since('choir') / 0.5);
    if (joined > 0.02) {
      const m = this.mouth(), pop = 1 + 0.35 * Math.max(0, 1 - since('choir') / 0.3);
      for (const side of [-1, 1]) {
        const x = m.x + side * m.rx * 1.7 * outCubic(this.choir);
        this.ellipse(x, m.y, m.rx * 0.42 * pop, (0.12 * m.rx + 0.6 * m.ry * (0.3 + this.level)) * pop);
        this.glow(CREAM, (1.5 + 2.5 * this.level) * unit, 0.65 * joined);
      }
    }
    if (this.hint > 0.02) {
      const m = this.mouth(), u = this.ghost(now);
      this.ellipse(m.x, m.y + 0.35 * m.rx * u, m.rx * (1.15 - 0.2 * u), m.rx * (0.3 + 0.75 * u));
      c.setLineDash([2 * unit, 9 * unit]);
      this.glow(CREAM, 4 * unit, 0.9 * this.hint);
      c.setLineDash([]);
    }
  }

  drawLadder(now, dt) {
    const s = this.s;
    this.dot += ((s.hand ? s.place : s.rung) - this.dot) * ease(dt, 0.03);
    const hinted = this.handHint > 0.02 ? mix(-0.5, RUNGS - 0.6, this.climb(now)) : null;
    for (let i = 0; i < RUNGS; i++) {
      const on = i === s.rung, near = s.hand ? clamp(1.25 - Math.abs(this.dot - i)) * 0.35 : 0;
      const lit = hinted === null ? 0 : this.handHint * clamp(1.3 - Math.abs(hinted - i));
      this.swell[i] += (Math.max(on ? 1 : near, lit) - this.swell[i]) * ease(dt, on ? 0.04 : 0.18);
    }
    for (const side of [-1, 1]) {
      const want = side !== s.side ? 0 : s.hand || this.handHint > 0.3 ? 1 : 0.55;
      this.sides[side] += (want - this.sides[side]) * ease(dt, 0.15);
      if (this.sides[side] > 0.02) this.drawRungs(now, side, this.sides[side]);
    }
  }

  drawRungs(now, side, shown) {
    const c = this.ctx, s = this.s, x = this.ladderX(side), gap = this.rungY(0) - this.rungY(1);
    const half = Math.max(24, Math.min(58, this.w * 0.045)), thick = Math.min(15, gap * 0.19), few = this.calm.matches;
    c.globalAlpha = shown;
    for (let i = 0; i < RUNGS; i++) {
      const on = i === s.rung, v = this.swell[i], since = (now - this.kick[i]) / 1000;
      // Stepped on, it springs
      const spring = few || since > 0.8 ? 0 : Math.exp(-6 * since) * Math.cos(26 * since) * 0.35;
      const sung = on ? this.level * (1 + 0.6 * this.pulse) : 0, hw = half * (0.72 + 0.28 * v + spring * 0.6 + 0.25 * sung), ht = thick * (0.55 + 0.6 * v + spring + 0.5 * sung);
      const y = this.rungY(i), rgb = colour(i);
      for (const [k, a, ink] of [[1.7, 0.3, INK], [3.4, 0.1 * v], [2, 0.16 * v], [1, 0.5 + 0.5 * v]]) {
        c.beginPath();
        c.roundRect(x - hw - ht * (k - 1) / 2, y - ht * k / 2, 2 * hw + ht * (k - 1), ht * k, ht * k / 2);
        c.fillStyle = css(ink ?? rgb, a);
        c.fill();
      }
    }
    // Where the finger is, within its rung: beside the ladder, on its own rail
    if (s.hand && s.side === side) {
      const rail = x - side * half * 1.5, y = this.rungY(this.dot), r = thick * 0.55;
      for (const [k, a] of [[2.6, 0.2], [1.7, 0.3], [1, 1]]) { this.ellipse(rail, y, r * k, r * k); c.fillStyle = css(CREAM, a); c.fill(); }
    }
    // The hint: a ghost hand rises beside the face, and the rungs light as it passes
    if (this.handHint > 0.02 && side === s.side) {
      const u = this.climb(now), frame = {w: this.w, h: this.h}, y = mix(LADDER.bottom + 0.04, LADDER.top + 0.03, u);
      const points = puppetHand({x: (x - side * half * 2.1) / this.w, y}, frame).points.map(p => ({x: p.x * this.w, y: p.y * this.h}));
      c.globalAlpha = 0.85 * this.handHint * smooth(clamp(4 * ((now % CLIMB_MS) / CLIMB_MS))) * smooth(clamp(5 * (1 - (now % CLIMB_MS) / CLIMB_MS)));
      this.bones(points, CREAM, Math.max(5, this.h * 0.011), 0.75);
    }
    c.globalAlpha = 1;
  }

  // How far the hint's hand has climbed, 0..1
  climb(now) { return smooth(clamp(1.5 * ((now % CLIMB_MS) / CLIMB_MS) - 0.2)); }

  bones(points, rgb, width, alpha) {
    const c = this.ctx;
    c.beginPath();
    for (const bone of BONES) bone.forEach((i, k) => c[k ? 'lineTo' : 'moveTo'](points[i].x, points[i].y));
    this.glow(rgb, width, alpha);
  }

  // The hand that is seen: thin bones, a dot on each tip, and a bright one on
  // the finger that plays
  drawHand() {
    if (!this.hand) return;
    const c = this.ctx, at = !!this.s?.hand, tip = this.hand[INDEX_TIP], size = Math.hypot(this.hand[0].x - this.hand[9].x, this.hand[0].y - this.hand[9].y);
    c.globalAlpha = this.handSeen;
    this.bones(this.hand, at ? CREAM : LILAC, Math.max(1.5, size * 0.025), at ? 0.55 : 0.4);
    for (const i of [4, 12, 16, 20]) { this.ellipse(this.hand[i].x, this.hand[i].y, size * 0.05, size * 0.05); c.fillStyle = css(CREAM, 0.7); c.fill(); }
    const rgb = at ? colour(this.s.rung) : CREAM;
    for (const [k, a] of [[2.2, 0.25], [1.5, 0.35], [1, 1]]) { this.ellipse(tip.x, tip.y, size * 0.11 * k, size * 0.11 * k); c.fillStyle = css(rgb, a); c.fill(); }
    c.globalAlpha = 1;
  }

  drawOutline() {
    this.ctx.beginPath();
    this.curve(this.face.oval);
    this.glow(CREAM, 1.8, 0.45);
  }

  // The pulse wave, the same that moves the sound: a line through the heart,
  // running to the right, each beat's peak passing the heart as it is heard
  drawWave(now, dt) {
    const c = this.ctx, at = this.chest();
    this.spot ??= at;
    for (const k of ['x', 'y']) this.spot[k] += (at[k] - this.spot[k]) * ease(dt, 0.12);
    const {x, y} = this.spot, tall = Math.min(0.1 * this.h, 90), alive = this.trace.beats.length > 0, points = 6;
    c.beginPath();
    for (let px = 0; px <= this.w + points; px += points) c[px ? 'lineTo' : 'moveTo'](px, y - tall * this.trace.at(now + AHEAD_MS - 1000 * WAVE_S * (px - x) / this.w));
    this.glow(BLOOD, alive ? 3 : 2, alive ? mix(0.4, 0.85, this.heart.depth) : 0.3);
  }

  // From the heart to the lips: a light that sets out before the beat and
  // arrives on it
  drawThread(now) {
    const m = this.mouth(), [last, next] = this.trace.around(now);
    if (!m || !next || this.presence < 0.5) return;
    const c = this.ctx, a = this.spot, size = this.heartSize(), depth = next.depth;
    const from = {x: a.x, y: a.y - size}, to = {x: m.x, y: m.y + m.ry + 6}, bend = {x: (a.x + m.x) / 2 + 0.06 * this.h, y: (from.y + to.y) / 2};
    const on = u => ({x: (1 - u) ** 2 * from.x + 2 * u * (1 - u) * bend.x + u * u * to.x, y: (1 - u) ** 2 * from.y + 2 * u * (1 - u) * bend.y + u * u * to.y});
    c.beginPath();
    c.moveTo(from.x, from.y);
    c.quadraticCurveTo(bend.x, bend.y, to.x, to.y);
    this.glow(BLOOD, 1.5, 0.25 + 0.35 * depth);
    const u = 1 - (next.t - now) / THREAD_MS;
    if (u > 0) for (let i = 0; i < 6; i++) {
      const v = smooth(u) - 0.05 * i;
      if (v < 0) break;
      const p = on(v), r = size * 0.24 * (1 - i / 7) * (0.6 + 0.4 * depth);
      this.ellipse(p.x, p.y, r, r);
      c.fillStyle = css(blend(CREAM, BLOOD, i / 6), 0.9 - 0.14 * i);
      c.fill();
    }
    // It lands
    const since = last ? (now - last.t) / 350 : 1;
    if (since < 1) { this.ellipse(m.x, m.y, m.rx * (1.1 + 0.7 * outQuad(since)), (m.ry + 0.2 * m.rx) * (1.1 + 0.7 * outQuad(since))); this.glow(BLOOD, 3 * (1 - since) + 0.5, 0.6 * depth * (1 - since)); }
  }

  heartSize() { return Math.max(20, Math.min(36, this.h * 0.04)); }

  heartPath(x, y, r) {
    const c = this.ctx;
    c.beginPath();
    c.moveTo(x, y + r * 0.95);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.05, x - r * 0.95, y - r * 1.15, x, y - r * 0.45);
    c.bezierCurveTo(x + r * 0.95, y - r * 1.15, x + r * 1.5, y - r * 0.05, x, y + r * 0.95);
    c.closePath();
  }

  // The heart mark. Looking: an empty outline. Reading: it fills, and so does
  // the ring about it. Beating: full. Coasting: hollow, and beating still
  drawHeart(now, dt) {
    const c = this.ctx, {phase, fill, left, bpm, depth, simulated} = this.heart, {x, y} = this.spot, size = this.heartSize();
    const alive = phase === 'beating' || phase === 'coasting';
    this.solid += ((phase === 'beating' ? 1 : 0) - this.solid) * ease(dt, 0.35);
    // It draws in a little before it beats
    const [, next] = this.trace.around(now), before = next ? clamp(1 - Math.abs(next.t - now - 90) / 90) : 0;
    const r = size * (1 + (this.calm.matches ? 0.18 : 0.5) * this.pulse - 0.08 * before);
    this.ellipse(x, y, size * 2.1, size * 2.1);
    c.fillStyle = css(INK, 0.35);
    c.fill();
    if (alive) { this.ellipse(x, y, size * 1.6 + size * 1.4 * this.pulse, size * 1.6 + size * 1.4 * this.pulse); c.fillStyle = css(BLOOD, 0.2 * this.pulse); c.fill(); }
    this.heartPath(x, y, r);
    c.fillStyle = css(INK, 0.45);
    c.fill();
    if (phase === 'reading') {
      // It fills from the bottom
      c.save();
      this.heartPath(x, y, r);
      c.clip();
      c.fillStyle = css(BLOOD, 0.55);
      c.fillRect(x - 2 * r, y + r - 1.9 * r * fill, 4 * r, 2 * r);
      c.restore();
    }
    if (this.solid > 0.01) { this.heartPath(x, y, r); c.fillStyle = css(BLOOD, this.solid); c.fill(); }
    this.heartPath(x, y, r);
    if (phase === 'looking') c.setLineDash([4, 7]);
    this.glow(phase === 'looking' ? CREAM : BLOOD, phase === 'coasting' ? 3.5 : 2.2, phase === 'looking' ? 0.6 : 0.95);
    c.setLineDash([]);
    if (phase === 'reading' || (phase === 'coasting' && fill < 1)) {
      c.beginPath();
      c.arc(x, y, size * 1.95, 0, 2 * Math.PI);
      this.glow(CREAM, 2, 0.25);
      c.beginPath();
      c.arc(x, y, size * 1.95, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * fill);
      this.glow(CREAM, 4, 0.95);
    }
    // The first beat: it arrives
    const u = (now - this.arrivedAt) / 1600;
    if (u >= 0 && u < 1) for (const k of [0, 0.18, 0.36]) {
      const v = clamp((u - k) / (1 - k));
      if (v > 0) { this.ellipse(x, y, size * (2 + 16 * outCubic(v)), size * (2 + 16 * outCubic(v))); this.glow(k ? CREAM : BLOOD, 7 * (1 - v), 0.9 * (1 - v)); }
    }
    // Its rate, beside it
    const text = (words, tx, ty, px, rgb, a, weight = 700) => {
      c.font = `${weight} ${px}px ${FONT}`;
      c.textBaseline = 'middle';
      c.lineWidth = px * 0.22;
      c.strokeStyle = css(INK, 0.75 * a);
      c.strokeText(words, tx, ty);
      c.fillStyle = css(rgb, a);
      c.fillText(words, tx, ty);
    };
    const tx = x + size * 2.6;
    if (alive && bpm) {
      const px = size * 1.35, words = String(Math.round(bpm));
      text(words, tx, y - size * 1.75, px, CREAM, phase === 'beating' ? 1 : 0.6);
      const wide = c.measureText(words).width;
      text(phase === 'coasting' ? 'BPM, from memory' : 'BPM', tx + wide + 8, y - size * 1.6, size * 0.5, CREAM, phase === 'beating' ? 0.9 : 0.7, 600);
    } else if (phase === 'reading' && left > 0.05 && fill < 1) text(`${Math.ceil(left)} s`, tx, y - size * 1.75, size * 0.9, CREAM, 0.9);
    if (simulated) {
      const words = 'SIMULATED PULSE', px = Math.max(12, size * 0.48);
      c.font = `700 ${px}px ${FONT}`;
      text(words, Math.min(tx, this.w - c.measureText(words).width - 10), y + size * 1.35, px, CREAM, 1, 700);
    }
    // A held note, counted in beats
    if (this.s?.singing && alive) for (let i = 0; i < HOLD_BEATS; i++) {
      const a = Math.PI * (1.28 + 0.147 * i), on = this.s.held > i, d = size * 2.5, q = size * (on ? 0.2 : 0.13);
      this.ellipse(x + d * Math.cos(a), y + d * Math.sin(a), q, q);
      c.fillStyle = css(on ? CREAM : INK, on ? 1 : 0.6);
      c.fill();
      this.glow(CREAM, 1.2, on ? 0.9 : 0.6);
    }
    c.globalAlpha = 1;
  }

  // The bloom: light behind the head. The mesh ends at the hairline and
  // before the ears, so the light starts, softly, at an ellipse about the
  // whole head
  drawHalo(now) {
    if (this.halo < 0.01) return;
    const c = this.ctx, f = this.box(), rgb = blend(colour(this.s.rung), CREAM, 0.12);
    const [rx, ry, up] = this.drawn ? [0.46 * f.w, 0.47 * f.h, 0] : [0.68 * f.w, 0.7 * f.h, 0.13 * f.h];
    const grow = Math.min(1, this.halo * (0.75 + 0.06 * Math.min(6, Math.max(0, this.s.held - HOLD_BEATS))));
    const far = (1.3 + 1.1 * grow) * (1 + (this.calm.matches ? 0 : 0.02 * Math.sin(now / 420))), at = r => r / far;
    c.save();
    c.translate(f.x, f.y - up);
    c.scale(rx, ry);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, far);
    for (const [r, k, a] of [[0.9, 0.5, 0], [1.02, 0.5, 0.45], [1.14, 0.4, 0.75], [1.45, 0.1, 0.38], [far, 0, 0]]) g.addColorStop(at(Math.min(r, far)), css(blend(rgb, CREAM, k), a * this.halo));
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, far, 0, 2 * Math.PI);
    c.fill();
    c.restore();
    for (const k of [0.35, 0.65, 0.95]) {
      const r = mix(1.1, far, k);
      this.ellipse(f.x, f.y - up, rx * r, ry * r);
      this.glow(CREAM, 2, 0.35 * this.halo * (1.15 - k));
    }
  }

  drawSparks(now) {
    this.sparks = this.sparks.filter(p => now - p.t0 < p.life);
    for (const p of this.sparks) {
      const u = (now - p.t0) / p.life, d = outCubic(u) * p.life / 1000;
      this.ellipse(p.x + p.vx * d, p.y + p.vy * d, p.r * (1 - u) + 0.5, p.r * (1 - u) + 0.5);
      this.ctx.globalAlpha = 1;
      this.ctx.fillStyle = css(p.rgb, 0.9 * (1 - u));
      this.ctx.fill();
    }
  }

  // The stand-in for a camera's face
  drawPuppet() {
    const c = this.ctx, f = this.box(), unit = f.h / 260;
    c.beginPath();
    this.curve(this.face.oval);
    c.fillStyle = css(blend(INK, ROSE, 0.22), 1);
    c.fill();
    this.glow(ROSE, 2 * unit, 0.35);
    for (const e of this.drawn.eyes) {
      this.ellipse(e.centre.x, e.centre.y, 8 * unit, 9 * unit * (1 - this.drawn.blink) + 1);
      c.fillStyle = css(CREAM, 0.85);
      c.fill();
      const [a, b] = e.brow;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 - 9 * unit, b.x, b.y);
      this.glow(CREAM, 3 * unit, 0.7);
    }
  }

  // Nobody there: where a face would be, breathing
  searching(now, alpha) {
    const c = this.ctx, k = 0.5 + 0.5 * Math.sin(now / 700), r = this.h * (0.27 + 0.008 * k);
    c.globalAlpha = 1;
    this.ellipse(this.w / 2, this.h / 2, r * 0.76, r);
    c.setLineDash([3, 14]);
    this.glow(CREAM, 4, alpha * (0.25 + 0.3 * k));
    c.setLineDash([]);
  }
}
