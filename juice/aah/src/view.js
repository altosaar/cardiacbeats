// What is drawn over the camera, at the display's rate: the lips, the rings
// that leave them, the ladder, the halo of a held note, and the wordless
// hint. Draws only; main.js says what happens.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp, mix, ease} from './filters.js';
import {RUNGS, HOME} from './gestures.js';

const ROSE = [255, 146, 184], LILAC = [196, 164, 255], MINT = [120, 238, 214], CREAM = [255, 238, 196], INK = [22, 14, 34];
const css = ([r, g, b], a = 1) => `rgb(${r | 0} ${g | 0} ${b | 0} / ${clamp(a)})`;
const blend = (a, b, u) => a.map((v, i) => mix(v, b[i], u));
// Low notes are rose, high ones mint, by way of lilac
export const colour = rung => { const u = 2 * rung / (RUNGS - 1); return u < 1 ? blend(ROSE, LILAC, u) : blend(LILAC, MINT, u - 1); };

const RING_S = 1.7, MAX_RINGS = 48;
const LADDER = {top: 0.17, bottom: 0.83};    // of the stage's height
const IDLE_MS = 4000, HEAD_IDLE_MS = 9000;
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
    this.presence = this.halo = this.level = this.choir = this.hint = this.headHint = 0;
    this.phase = 0;
    this.seenAt = this.actedAt = this.headAt = performance.now();
    this.sung = false;
    this.t = null;
    this.stats = {rings: 0, steps: 0, blooms: 0};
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
  placeAt(y) { return (RUNGS - 1) * (LADDER.bottom - y / this.h) / (LADDER.bottom - LADDER.top); }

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
      if (e.type !== 'face') this.actedAt = now;
      if (e.type === 'face') this.actedAt = this.headAt = now;
      if (e.type === 'open') {
        this.sung = true;
        this.mouthFlash.open = now;
        this.phase = 0;
        this.ring(now, 0, 0.35 + 0.65 * e.velocity);
      } else if (e.type === 'close') {
        this.mouthFlash.close = now;
      } else if (e.type === 'step') {
        this.headAt = now;
        this.stats.steps++;
        // Every rung passed on the way lights up, the one reached the most
        for (let i = Math.min(e.from, e.to); i <= Math.max(e.from, e.to); i++) if (i !== e.from) this.swell[i] = Math.max(this.swell[i], 0.5);
        this.kick[e.to] = now;
        for (let i = 0; i < (few ? 2 : 6); i++) this.spark(this.ladderX(), this.rungY(e.to), now, colour(e.to), 0.5, -Math.PI * (0.65 + 0.7 * Math.random()));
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
    this.rings.push({x: m.x + side * m.rx * 1.7, y: m.y, t0: now, side, level, ghost, wide, tall,
      from: m.rx * (side ? 0.5 : 0.9), reach: f.h * (0.22 + 0.5 * level) * small, rgb: side ? CREAM : colour(rung),
      drift: (ghost ? 0 : s.pan * 0.5 + side * 0.22) * f.h, vib: ghost ? 0 : s.vib});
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

  ladderX() { return this.w - Math.max(54, Math.min(130, this.w * 0.1)); }

  // Per display frame. waking: the model or the camera is still on its way
  draw(now, {live = true} = {}) {
    this.resize();
    const {ctx, w, h, s} = this, dt = this.t === null ? 0 : clamp((now - this.t) / 1000, 0, 0.1);
    this.t = now;
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = ctx.lineJoin = 'round';
    if (this.shape && this.face) {
      const a = ease(dt, 0.022);
      for (const k of Object.keys(this.face)) this.face[k].forEach((p, i) => { p.x += (this.shape[k][i].x - p.x) * a; p.y += (this.shape[k][i].y - p.y) * a; });
    }
    const seen = !!s?.seen, to = (k, v, tau) => this[k] += (v - this[k]) * ease(dt, tau);
    if (!seen) this.seenAt = now;
    to('presence', seen ? 1 : 0, 0.25);
    to('level', s?.singing ? s.open : 0, s?.singing ? 0.03 : 0.12);
    to('choir', s?.choir ? 1 : 0, 0.12);
    to('halo', s?.blooming ? 1 : 0, s?.blooming ? 0.9 : 0.6);
    const idle = live && seen && !s.singing && now - Math.max(this.actedAt, this.seenAt) > IDLE_MS;
    to('hint', idle && s.near < 0.7 ? 1 : 0, idle ? 0.5 : 0.08);
    to('headHint', live && seen && this.sung && now - this.headAt > HEAD_IDLE_MS && !s.blooming ? 1 : 0, 0.3);

    if (!live || this.presence < 0.99) this.searching(now, live ? 1 - this.presence : 1);
    if (this.face && this.presence > 0.01) {
      ctx.globalAlpha = this.presence;
      this.drawHalo(now);
      if (this.drawn) this.drawPuppet();
      this.emit(now, dt);
    }
    this.drawRings(now);
    if (this.face && this.presence > 0.01) {
      ctx.globalAlpha = this.presence;
      this.drawLips(now);
      this.drawLadder(now, dt);
    }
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
    for (const [k, a] of [[4.5, 0.1], [2.4, 0.18], [1, 0.9]]) {
      c.lineWidth = width * k;
      c.strokeStyle = css(rgb, alpha * a);
      c.stroke();
    }
  }

  drawRings(now) {
    this.rings = this.rings.filter(r => now - r.t0 < RING_S * 1000);
    for (const r of this.rings) {
      const u = (now - r.t0) / 1000 / RING_S, g = r.from + r.reach * outQuad(u);
      // The vibrato is seen, too
      const wave = 1 + 0.05 * r.vib * Math.sin(now / 1000 * 2 * Math.PI * 5.5 + u * 9);
      this.ellipse(r.x + r.drift * u, r.y, g * r.wide * wave, g * r.tall * wave);
      this.ctx.globalAlpha = 1;
      this.glow(r.rgb, (2 + 5 * r.level) * (1 - 0.6 * u), (1 - u) ** 1.4 * (r.ghost ? 0.4 * this.hint : r.side ? 0.5 : 0.85));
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
    this.glow(rgb, (1.6 + 1.2 * near + 6 * this.level + 3 * flash) * unit, 0.4 + 0.4 * near + 0.2 * this.level);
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
    const c = this.ctx, s = this.s, x = this.ladderX(), gap = this.rungY(0) - this.rungY(1);
    const half = Math.max(24, Math.min(58, this.w * 0.045)), thick = Math.min(15, gap * 0.17), few = this.calm.matches;
    this.dot += (s.place - this.dot) * ease(dt, 0.03);
    for (let i = 0; i < RUNGS; i++) {
      const on = i === s.rung, near = clamp(1.25 - Math.abs(this.dot - i)) * 0.35;
      this.swell[i] += ((on ? 1 : near) - this.swell[i]) * ease(dt, on ? 0.04 : 0.22);
      const v = this.swell[i], since = (now - this.kick[i]) / 1000;
      // Stepped on, it springs
      const spring = few || since > 0.8 ? 0 : Math.exp(-6 * since) * Math.cos(26 * since) * 0.35;
      const sung = on ? this.level : 0, hw = half * (0.72 + 0.28 * v + spring * 0.6 + 0.25 * sung), ht = thick * (0.55 + 0.6 * v + spring + 0.5 * sung);
      const y = this.rungY(i), rgb = colour(i);
      for (const [k, a] of [[3.4, 0.1 * v], [2, 0.16 * v], [1, 0.42 + 0.55 * v]]) {
        c.beginPath();
        c.roundRect(x - hw - ht * (k - 1) / 2, y - ht * k / 2, 2 * hw + ht * (k - 1), ht * k, ht * k / 2);
        c.fillStyle = css(rgb, a);
        c.fill();
      }
    }
    // Where the head is, within its rung: beside the ladder, on its own rail
    const rail = x - half * 1.55;
    c.beginPath();
    c.moveTo(rail, this.rungY(0) + gap * 0.4);
    c.lineTo(rail, this.rungY(RUNGS - 1) - gap * 0.4);
    c.strokeStyle = css(CREAM, 0.14);
    c.lineWidth = 2;
    c.stroke();
    const y = this.rungY(this.dot), r = thick * 0.55;
    for (const [k, a] of [[2.6, 0.14], [1.7, 0.2], [1, 1]]) { this.ellipse(rail, y, r * k, r * k); c.fillStyle = css(CREAM, a); c.fill(); }
    // The head's hint: a ghost of the dot nods up and down the rail
    if (this.headHint > 0.02) {
      const u = Math.sin(now / 600);
      this.ellipse(rail, y - gap * 1.3 * u, r * 1.4, r * 1.4);
      this.glow(CREAM, 2.5, 0.8 * this.headHint);
      for (const side of [-1, 1]) {
        const at = y - side * gap * 1.9;
        c.beginPath();
        c.moveTo(rail - r, at + side * r); c.lineTo(rail, at); c.lineTo(rail + r, at + side * r);
        this.glow(CREAM, 3, this.headHint * clamp(0.3 + 0.7 * side * u));
      }
    }
  }

  // The bloom: light behind the head. The mesh ends at the hairline and
  // before the ears, so the light starts, softly, at an ellipse about the
  // whole head
  drawHalo(now) {
    if (this.halo < 0.01) return;
    const c = this.ctx, f = this.box(), rgb = blend(colour(this.s.rung), CREAM, 0.12);
    const [rx, ry, up] = this.drawn ? [0.46 * f.w, 0.47 * f.h, 0] : [0.68 * f.w, 0.7 * f.h, 0.13 * f.h];
    const grow = Math.min(1, this.halo * (0.75 + 0.06 * Math.min(5, this.s.heldS)));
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

  // Nobody there yet: where a face would be, breathing
  searching(now, alpha) {
    const c = this.ctx, k = 0.5 + 0.5 * Math.sin(now / 700), r = this.h * (0.27 + 0.008 * k);
    c.globalAlpha = 1;
    this.ellipse(this.w / 2, this.h / 2, r * 0.76, r);
    c.setLineDash([3, 14]);
    this.glow(CREAM, 4, alpha * (0.25 + 0.3 * k));
    c.setLineDash([]);
  }
}
