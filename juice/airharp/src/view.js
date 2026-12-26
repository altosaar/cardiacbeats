// The drawing over the mirrored camera: strings of light that shake, lean
// and bend, the fingertips, sparks, and the bloom's slow gold wave. Drawn
// at the display's rate; main.js says what happened. Positions come in
// stage units (0..1 each way).
//
// SPDX-License-Identifier: GPL-3.0-only

import {STRINGS} from './strings.js';
import {Vibration} from './vibration.js';

const WARM = [255, 241, 220], GOLD = [255, 190, 82];
const FOOT = 0.925;              // the strings end here; the note names are under it
const POINTS = 56;
const FLASH_MS = 420, RING_MS = 520;
const WAVE_MS = 1500, WAVE_WIDTH = 0.13;
const HINT_MS = 4200, HINT = [2, 5];    // the ghost crosses strings 3 to 5
const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${Math.min(1, Math.max(0, a)).toFixed(3)})`;
const mix = (a, b, u) => a.map((x, i) => Math.round(x + (b[i] - x) * Math.min(1, Math.max(0, u))));
const ease = u => u < 0 ? 0 : u > 1 ? 1 : u * u * (3 - 2 * u);
const REST = {flash: -Infinity, level: 0, lean: 0, leanY: 0.5, glow: 0, hush: 0};

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.strings = STRINGS.map(s => ({...REST, shake: new Vibration(s.decay)}));
    this.sparks = [];
    this.rings = [];
    this.waves = [];
    this.dots = [];
    this.state = null;
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.hintFrom = null;
    this.hintCrossed = 0;
    this.drawn = 0;
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    [this.w, this.h] = [r.width || 1, r.height || 1];
    [this.canvas.width, this.canvas.height] = [Math.round(this.w * dpr), Math.round(this.h * dpr)];
    this.dpr = dpr;
    this.gap = this.w * (STRINGS[1].x - STRINGS[0].x);
  }

  // ---- what happened --------------------------------------------------------

  // An event of harp.js, at t
  event(e, t) {
    const calm = this.still.matches ? 0.4 : 1, s = this.strings[e.string];
    if (e.type === 'pluck') {
      const y = e.y / FOOT, x = STRINGS[e.string].x * this.w;
      const reach = e.pull ? e.pull * (this.palm ?? 0.2) * this.h : e.dir * this.gap * (0.05 + 0.2 * e.vel);
      s.shake.pluck(t, y, Math.sign(reach) * Math.min(Math.abs(reach), 0.6 * this.gap) * calm);
      Object.assign(s, {flash: t, level: 0.35 + 0.65 * e.vel, lean: 0});
      this.rings.push({x, y: e.y * this.h, t, size: this.gap * (0.12 + 0.3 * e.vel), level: 0.3 + 0.6 * e.vel});
      if (e.vel > 0.6) this.burst(x, e.y * this.h, e.dir, e.vel + (e.snap ? 0.5 : 0), t, WARM);
    } else if (e.type === 'damp') {
      for (const i of e.strings) { this.strings[i].shake.damp(t); this.strings[i].hush = 1; this.strings[i].flash = -Infinity; }
      this.rings.push({x: e.x * this.w, y: e.y * this.h, t, size: this.gap * 0.9, level: 0.35, soft: true});
    } else if (e.type === 'grab') {
      s.shake.modes = [];
      this.rings.push({x: e.x * this.w, y: e.y * this.h, t, size: this.gap * 0.18, level: 0.8});
    } else if (e.type === 'drop') {
      s.shake.pluck(t, 0.5, 0.05 * this.gap);
    } else if (e.type === 'bloom') {
      this.waves.push({t, dir: e.dir, level: e.level, passed: new Set()});
    }
  }

  burst(x, y, dir, power, t, colour) {
    const n = Math.round((this.still.matches ? 3 : 14) * power);
    for (let k = 0; k < n; k++) {
      const v = this.gap * (1.2 + 3.2 * Math.random()) * power, a = (Math.random() - 0.5) * 1.5;
      this.sparks.push({x, y, vx: dir * v * Math.cos(a), vy: v * Math.sin(a) - 0.3 * this.gap, t, life: 260 + 460 * Math.random(), colour});
    }
    if (this.sparks.length > 260) this.sparks.splice(0, this.sparks.length - 260);
  }

  // The harp's state after a frame
  hands(state) {
    this.state = state;
    if (state.hands.length) this.palm = state.hands[0].palm;
  }

  // The looping ghost: on from t, or off (null)
  hint(t) {
    if ((t === null) === (this.hintFrom === null)) return;
    this.hintFrom = t;
    this.hintCrossed = 0;
  }

  // ---- drawing --------------------------------------------------------------

  draw(t) {
    const {ctx, w, h} = this, dt = Math.min(100, t - (this.last ?? t));
    this.last = t;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = ctx.lineJoin = 'round';
    const ghost = this.ghost(t);
    this.drawWaves(t);
    const holds = new Map((this.state?.hands ?? []).filter(k => k.hold).map(k => [k.hold.string, k.hold]));
    this.strings.forEach((s, i) => this.drawString(i, s, holds.get(i), t, dt));
    this.drawHands(dt);
    this.drawRings(t);
    this.drawSparks(t, dt);
    if (ghost) this.drawGhost(ghost);
    ctx.globalCompositeOperation = 'source-over';
    this.drawn++;
  }

  drawString(i, s, hold, t, dt) {
    const {ctx, h} = this, x0 = STRINGS[i].x * this.w, foot = FOOT * h;
    const near = hold ? 0 : this.state?.near[i] ?? 0, at = this.state?.lean[i];
    // Leaning toward a near finger, quick to come and slow to go
    const target = near && at ? Math.max(-1, Math.min(1, (at.x * this.w - x0) / (0.35 * (this.palm ?? 0.2) * h))) * 0.16 * (this.palm ?? 0.2) * h * near : 0;
    s.lean += (target - s.lean) * (1 - Math.exp(-dt / (target ? 45 : 110)));
    if (at) s.leanY += (Math.min(0.95, Math.max(0.05, at.y / FOOT)) - s.leanY) * (1 - Math.exp(-dt / 50));
    s.glow += (near - s.glow) * (1 - Math.exp(-dt / (near > s.glow ? 35 : 180)));
    s.hush *= Math.exp(-dt / 300);
    let gold = 0, swell = 0;
    for (const wave of this.waves) {
      const d = Math.abs(this.crest(wave, t) - STRINGS[i].x) / WAVE_WIDTH, g = Math.exp(-d * d);
      gold = Math.max(gold, g);
      swell += g * (0.05 + 0.02 * wave.level) * this.gap * (this.still.matches ? 0.3 : 1);
      if (d < 0.4 && !wave.passed.has(i)) {
        wave.passed.add(i);
        if (!this.still.matches) this.burst(x0, h * (0.15 + 0.65 * Math.random()), wave.dir, 0.35 + 0.2 * wave.level, t, GOLD);
      }
    }
    const flash = Math.max(0, 1 - (t - s.flash) / FLASH_MS) ** 2 * s.level, size = s.shake.size(t), blur = size / this.gap;
    const colour = mix(WARM, GOLD, gold);
    const light = 0.5 + 0.5 * s.glow + 0.5 * flash + 0.4 * gold + (hold ? 0.4 : 0) - 0.3 * s.hush;
    const bend = hold && {x: hold.x * this.w - x0, s: Math.min(0.96, Math.max(0.04, hold.y / FOOT))};
    const shape = (time, sy) => {
      if (bend) {
        const tremor = 0.012 * this.gap * Math.min(1.5, Math.abs(hold.pull)) * Math.sin(time * 0.19) * Math.sin(Math.PI * sy);
        return bend.x * (sy < bend.s ? sy / bend.s : (1 - sy) / (1 - bend.s)) + tremor;
      }
      const d = (sy - s.leanY) / 0.3;
      return s.shake.at(sy, time) + (s.lean * Math.exp(-d * d) + swell * Math.sin(3 * Math.PI * sy + t / 160)) * Math.min(1, 8 * sy, 8 * (1 - sy));
    };
    const line = (time, width, alpha) => {
      ctx.beginPath();
      for (let k = 0; k <= POINTS; k++) {
        const sy = k / POINTS;
        ctx.lineTo(x0 + shape(time, sy), sy * foot);
      }
      ctx.strokeStyle = rgba(colour, alpha);
      ctx.lineWidth = width;
      ctx.stroke();
    };
    // Low strings are a little thicker
    const thick = 2.1 - 0.12 * i;
    line(t, thick * 7, 0.05 + 0.24 * s.glow + 0.2 * flash + 0.16 * gold);
    line(t, thick * 3, 0.1 + 0.4 * s.glow + 0.25 * flash + 0.2 * gold);
    // A fast string is a ribbon: where it has just been, laid over itself
    const copies = Math.min(20, Math.round(blur * 110));
    for (let k = 1; k <= copies; k++) line(t - k * 4, thick * 1.5, light * 0.2 * (1 - k / (copies + 1)));
    line(t, thick, light);
    // Its name, at its foot
    ctx.font = `500 ${Math.max(12, Math.min(18, h * 0.02))}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = rgba(colour, 0.45 + 0.5 * Math.max(flash, s.glow, gold));
    ctx.fillText(STRINGS[i].name, x0, foot + (h - foot) * 0.55);
  }

  crest(wave, t) {
    const u = (t - wave.t) / WAVE_MS;
    // From where the sweep began to where it went
    const x = -0.2 + 1.4 * (1 - (1 - Math.min(1, u)) ** 1.6);
    return wave.dir > 0 ? x : 1 - x;
  }

  drawWaves(t) {
    const {ctx, w, h} = this;
    this.waves = this.waves.filter(v => t - v.t < WAVE_MS);
    for (const v of this.waves) {
      const x = this.crest(v, t) * w, r = 2.2 * WAVE_WIDTH * w, a = (0.13 + 0.06 * v.level) * Math.sin(Math.PI * Math.min(1, (t - v.t) / WAVE_MS)) ** 0.5;
      const g = ctx.createLinearGradient(x - r, 0, x + r, 0);
      [[0, 0], [0.25, 0.18], [0.5, 1], [0.75, 0.18], [1, 0]].forEach(([p, q]) => g.addColorStop(p, rgba(GOLD, a * q)));
      ctx.fillStyle = g;
      ctx.fillRect(x - r, 0, 2 * r, h);
    }
  }

  glow(x, y, r, colour, a) {
    const g = this.ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(colour, a));
    g.addColorStop(0.25, rgba(colour, a * 0.55));
    g.addColorStop(1, rgba(colour, 0));
    this.ctx.fillStyle = g;
    this.ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }

  // A dot on each fingertip; those of folded fingers, which do not play, faint.
  // Between camera frames they glide
  drawHands(dt) {
    const {ctx, w, h} = this, follow = 1 - Math.exp(-dt / 18);
    const tips = (this.state?.hands ?? []).flatMap((k, n) => k.tips.map((tip, j) => ({...tip, key: `${n}.${j}`, palm: k.palm, pinching: k.hold && (j === 0 || j === 4)})));
    this.dots = tips.filter(p => p.x !== undefined).map(p => {
      const was = this.dots.find(q => q.key === p.key), far = was && Math.hypot((was.x - p.x) * w, (was.y - p.y) * h) > 0.4 * h;
      return !was || far ? {...p, a: 0} : {...p, x: was.x + (p.x - was.x) * follow, y: was.y + (p.y - was.y) * follow,
        a: was.a + ((p.playing || p.pinching ? 1 : 0.22) - was.a) * (1 - Math.exp(-dt / 90))};
    });
    for (const p of this.dots) {
      const r = Math.max(9, 0.11 * p.palm * h);
      this.glow(p.x * w, p.y * h, 2 * r, WARM, 0.42 * p.a);
      ctx.fillStyle = rgba(WARM, 0.85 * p.a);
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 0.26 * r, 0, 2 * Math.PI);
      ctx.fill();
    }
    // A palm at rest: a soft veil over what it hushes
    for (const k of this.state?.hands ?? []) if (k.damping) this.glow(k.centre.x * w, k.centre.y * h, 1.3 * k.palm * h, [150, 175, 235], 0.5);
  }

  drawRings(t) {
    const {ctx} = this;
    this.rings = this.rings.filter(r => t - r.t < RING_MS);
    for (const r of this.rings) {
      const u = (t - r.t) / RING_MS, out = 1 - (1 - u) ** 3;
      if (r.soft) { this.glow(r.x, r.y, r.size * (1.2 - 0.4 * out), [150, 170, 220], r.level * (1 - u)); continue; }
      this.glow(r.x, r.y, r.size * 1.1, WARM, r.level * (1 - u) ** 2);
      ctx.strokeStyle = rgba(WARM, 0.7 * r.level * (1 - u) ** 1.5);
      ctx.lineWidth = 2 * (1 - u) + 0.3;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.size * out, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }

  drawSparks(t, dt) {
    const {ctx} = this, s = dt / 1000;
    this.sparks = this.sparks.filter(p => t - p.t < p.life);
    for (const p of this.sparks) {
      const a = 1 - (t - p.t) / p.life;
      p.vx *= Math.exp(-3 * s);
      p.vy = p.vy * Math.exp(-3 * s) + 1.6 * this.gap * s;
      p.x += p.vx * s;
      p.y += p.vy * s;
      ctx.strokeStyle = rgba(p.colour, a);
      ctx.lineWidth = 0.8 + 1.4 * a;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.022, p.y - p.vy * 0.022);
      ctx.stroke();
    }
  }

  // Where the hint's ghost is; the strings it crosses shake, in silence
  ghost(t) {
    if (this.hintFrom === null) return null;
    const u = ((t - this.hintFrom) % HINT_MS) / HINT_MS;
    const from = STRINGS[HINT[0]].x - 0.075, to = STRINGS[HINT[1] - 1].x + 0.075;
    const go = ease((u - 0.12) / 0.5), x = from + (to - from) * go, y = 0.5 - 0.07 * Math.sin(Math.PI * go);
    if (u < 0.12) this.hintCrossed = 0;
    for (let i = HINT[0]; i < HINT[1]; i++) {
      if (x <= STRINGS[i].x || this.hintCrossed > i - HINT[0]) continue;
      this.hintCrossed = i - HINT[0] + 1;
      const s = this.strings[i];
      if (s.shake.size(t) < 0.01 * this.gap) {
        s.shake.pluck(t, y / FOOT, 0.13 * this.gap * (this.still.matches ? 0.4 : 1));
        Object.assign(s, {flash: t, level: 0.4});
      }
    }
    return {x, y, a: Math.min(1, u / 0.1, Math.max(0, (0.8 - u) / 0.14)), go};
  }

  // A drawn index finger, its tip where the ghost is
  drawGhost({x, y, a, go}) {
    if (a <= 0) return;
    const {ctx, w, h} = this, k = 0.0105 * h;
    ctx.save();
    ctx.translate(x * w, y * h);
    ctx.rotate(-0.2 + 0.24 * go);
    this.glow(0, 0, 9 * k, WARM, 0.35 * a);
    ctx.beginPath();
    // A pointing hand, tip at the origin
    ctx.moveTo(-1.5 * k, 1.6 * k);
    ctx.quadraticCurveTo(-1.5 * k, -0.4 * k, 0, -0.4 * k);
    ctx.quadraticCurveTo(1.5 * k, -0.4 * k, 1.5 * k, 1.6 * k);
    ctx.lineTo(1.6 * k, 8.6 * k);
    ctx.quadraticCurveTo(3.2 * k, 7.4 * k, 4.4 * k, 8.8 * k);
    ctx.quadraticCurveTo(6.2 * k, 7.9 * k, 7.2 * k, 9.5 * k);
    ctx.quadraticCurveTo(9.2 * k, 9 * k, 9.6 * k, 11.4 * k);
    ctx.quadraticCurveTo(10 * k, 16.5 * k, 7.4 * k, 20 * k);
    ctx.lineTo(-0.6 * k, 20 * k);
    ctx.quadraticCurveTo(-3.4 * k, 16.6 * k, -5.6 * k, 13 * k);
    ctx.quadraticCurveTo(-5.4 * k, 10.6 * k, -3.2 * k, 11.8 * k);
    ctx.lineTo(-1.6 * k, 13.2 * k);
    ctx.closePath();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = rgba(WARM, 0.13 * a);
    ctx.fill();
    ctx.strokeStyle = rgba(WARM, 0.75 * a);
    ctx.lineWidth = Math.max(1.5, 0.22 * k);
    ctx.stroke();
    ctx.restore();
  }
}
