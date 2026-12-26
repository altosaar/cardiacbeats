// The drawing over the mirrored camera: strings of light down both sides,
// the heart on the chest, and threads of light from it to the strings it
// plays; the face's outline and the hands' bones, so a person sees they are
// seen. Drawn at the display's rate; main.js says what happened. Positions
// come in stage units (0..1 each way).
//
// SPDX-License-Identifier: GPL-3.0-only

import {STRINGS} from './strings.js';
import {Vibration} from './vibration.js';

const WARM = [255, 241, 220], GOLD = [255, 190, 82], ROSE = [255, 92, 98], BLUE = [150, 175, 235];
const FOOT = 0.925;              // the strings end here; the note names are under it
const POINTS = 56;
const FLASH_MS = 420, RING_MS = 520;
const WAVE_MS = 1500, WAVE_WIDTH = 0.13;
const HINT_MS = 5200, HINT = 4;         // the string the ghost plucks, and its ghost heart after it
const HEAD = 0.085;              // the bead at a string's head: its place in the sequence, and where its thread ends
const BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [0, 17, 18, 19, 20], [5, 9, 13, 17]];
const TAIL = 0.16;               // of a thread's length, behind the light that travels it
const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${Math.min(1, Math.max(0, a)).toFixed(3)})`;
const mix = (a, b, u) => a.map((x, i) => Math.round(x + (b[i] - x) * Math.min(1, Math.max(0, u))));
const ease = u => u < 0 ? 0 : u > 1 ? 1 : u * u * (3 - 2 * u);
const REST = {flash: -Infinity, level: 0, lean: 0, leanY: 0.5, glow: 0, hush: 0, chosen: 0, tint: 0};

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
    this.heart = null;           // heart.js's state
    this.chest = {x: 0.5, y: 0.8, size: 0.26};
    this.face = null;
    this.order = [];             // the chosen strings
    this.coming = null;          // the light on its way: {t, periodMs, string}
    this.threads = STRINGS.map(() => 0);   // how far out each one is, 0..1
    this.beats = [];             // sent, and still to be seen
    this.beatAt = -Infinity;
    this.beatLevel = 0;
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
      Object.assign(s, {flash: t, level: 0.35 + 0.65 * e.vel, lean: 0, tint: 0});
      this.rings.push({x, y: e.y * this.h, t, size: this.gap * (0.12 + 0.3 * e.vel), level: 0.3 + 0.6 * e.vel});
      if (e.vel > 0.6) this.burst(x, e.y * this.h, e.dir, e.vel + (e.snap ? 0.5 : 0), t, WARM);
    } else if (e.type === 'palm') {
      this.beats = this.beats.filter(b => !b.echo).map(b => ({...b, string: null, double: false}));
      for (const k of this.strings) { k.shake.damp(t); k.hush = 1; k.flash = -Infinity; }
      this.rings.push({x: e.x * this.w, y: e.y * this.h, t, size: this.gap * 1.6, level: 0.5, soft: true});
    } else if (e.type === 'grab') {
      s.shake.modes = [];
      this.rings.push({x: e.x * this.w, y: e.y * this.h, t, size: this.gap * 0.18, level: 0.8});
    } else if (e.type === 'drop') {
      s.shake.pluck(t, 0.5, 0.05 * this.gap);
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

  // A beat has been sent (player.js): it is seen when it is heard, at b.t
  beat(b) { this.beats.push(b); }

  // The face's outline in stage units, or null
  outline(points, t) {
    this.face = points && {points, t};
    if (!points) return;
    const xs = points.map(p => p.x), top = Math.min(...points.map(p => p.y)), chin = Math.max(...points.map(p => p.y)), size = chin - top;
    this.chestTo = {x: Math.min(0.62, Math.max(0.38, (Math.min(...xs) + Math.max(...xs)) / 2)), y: Math.min(0.86, Math.max(0.6, chin + 0.55 * size)), size: Math.min(0.45, size)};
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
    this.play(t);
    if (this.chestTo) {
      const u = 1 - Math.exp(-dt / 220);
      for (const k of ['x', 'y', 'size']) this.chest[k] += u * (this.chestTo[k] - this.chest[k]);
    }
    this.drawFace(t);
    this.drawThreads(t, dt, ghost);
    this.drawWaves(t);
    const holds = new Map((this.state?.hands ?? []).filter(k => k.hold).map(k => [k.hold.string, k.hold]));
    this.strings.forEach((s, i) => this.drawString(i, s, holds.get(i), t, dt));
    // Over the strings, so the numbers can be read
    this.order.forEach((i, k) => this.bead(i, k + 1, this.turn === i));
    this.drawHands(dt);
    this.drawRings(t);
    this.drawSparks(t, dt);
    this.drawHeart(t, ghost);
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
    s.chosen += ((this.order.includes(i) ? 1 : 0) - s.chosen) * (1 - Math.exp(-dt / 140));
    let gold = 0, swell = 0;
    for (const wave of this.waves) {
      const d = Math.abs(this.crest(wave, t) - Math.abs(STRINGS[i].x - this.chest.x)) / WAVE_WIDTH, g = Math.exp(-d * d);
      gold = Math.max(gold, g);
      swell += g * (0.05 + 0.02 * wave.level) * this.gap * (this.still.matches ? 0.3 : 1);
      if (d < 0.4 && !wave.passed.has(i)) {
        wave.passed.add(i);
        if (!this.still.matches) this.burst(x0, h * (0.15 + 0.65 * Math.random()), STRINGS[i].side ? 1 : -1, 0.35 + 0.2 * wave.level, t, GOLD);
      }
    }
    const flash = Math.max(0, 1 - (t - s.flash) / FLASH_MS) ** 2 * s.level, size = s.shake.size(t), blur = size / this.gap;
    const colour = mix(mix(WARM, ROSE, Math.max(0.42 * s.chosen, 0.75 * flash * s.tint)), GOLD, gold);
    const light = 0.62 + 0.2 * s.chosen + 0.5 * s.glow + 0.5 * flash + 0.4 * gold + (hold ? 0.4 : 0) - 0.3 * s.hush;
    const bend = hold && {x: hold.x * this.w - x0, s: Math.min(0.96, Math.max(0.04, hold.y / FOOT))};
    const shape = (time, sy) => {
      if (bend) {
        const tremor = 0.012 * this.gap * Math.min(1.5, Math.abs(hold.pull)) * Math.sin(time * 0.19) * Math.sin(Math.PI * sy);
        return bend.x * (sy < bend.s ? sy / bend.s : (1 - sy) / (1 - bend.s)) + tremor;
      }
      const d = (sy - s.leanY) / 0.3;
      return s.shake.at(sy, time) + (s.lean * Math.exp(-d * d) + swell * Math.sin(3 * Math.PI * sy + t / 160)) * Math.min(1, 8 * sy, 8 * (1 - sy));
    };
    const line = (time, width, alpha, ink = colour) => {
      ctx.beginPath();
      for (let k = 0; k <= POINTS; k++) {
        const sy = k / POINTS;
        ctx.lineTo(x0 + shape(time, sy), sy * foot);
      }
      ctx.strokeStyle = rgba(ink, alpha);
      ctx.lineWidth = width;
      ctx.stroke();
    };
    // Low strings are a little thicker
    const thick = 2.6 - 0.14 * i;
    // A shadow first: the camera behind is bright
    ctx.globalCompositeOperation = 'source-over';
    line(t, thick * 5, 0.28, [20, 12, 10]);
    ctx.globalCompositeOperation = 'lighter';
    line(t, thick * 7, 0.06 + 0.16 * s.chosen + 0.24 * s.glow + 0.2 * flash + 0.16 * gold);
    line(t, thick * 3, 0.12 + 0.2 * s.chosen + 0.4 * s.glow + 0.25 * flash + 0.2 * gold);
    // A fast string is a ribbon: where it has just been, laid over itself
    const copies = Math.min(20, Math.round(blur * 110));
    for (let k = 1; k <= copies; k++) line(t - k * 4, thick * 1.5, light * 0.2 * (1 - k / (copies + 1)));
    line(t, thick, light);
    // Its name, at its foot
    ctx.font = `500 ${Math.max(12, Math.min(18, h * 0.02))}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    this.text(STRINGS[i].name, x0, foot + (h - foot) * 0.55, colour, 0.75 + 0.25 * Math.max(flash, s.glow, gold));
  }

  // How far from the heart the bloom's wave is: it goes out to both sides
  crest(wave, t) { return 0.75 * (1 - (1 - Math.min(1, (t - wave.t) / WAVE_MS)) ** 1.6); }

  drawWaves(t) {
    const {ctx, w, h} = this;
    this.waves = this.waves.filter(v => t - v.t < WAVE_MS);
    for (const v of this.waves) {
      const u = (t - v.t) / WAVE_MS, r = 2.2 * WAVE_WIDTH * w, a = (0.16 + 0.06 * v.level) * Math.sin(Math.PI * u) ** 0.5;
      for (const side of [-1, 1]) {
        const x = (this.chest.x + side * this.crest(v, t)) * w, g = ctx.createLinearGradient(x - r, 0, x + r, 0);
        [[0, 0], [0.25, 0.18], [0.5, 1], [0.75, 0.18], [1, 0]].forEach(([p, q]) => g.addColorStop(p, rgba(GOLD, a * q)));
        ctx.fillStyle = g;
        ctx.fillRect(x - r, 0, 2 * r, h);
      }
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

  // Words over a bright picture: a shadow under them
  text(words, x, y, colour, a) {
    const {ctx} = this;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = 4;
    ctx.strokeStyle = rgba([20, 12, 10], 0.6 * a);
    ctx.strokeText(words, x, y);
    ctx.fillStyle = rgba(colour, a);
    ctx.fillText(words, x, y);
    ctx.globalCompositeOperation = 'lighter';
  }

  // The beats that are due now: the string shakes, its head rings, the heart leaps
  play(t) {
    while (this.beats.length && this.beats[0].t <= t) {
      const b = this.beats.shift();
      if (t - b.t > 400) continue;
      const hit = i => {
        const s = this.strings[i], size = 0.09 + 0.2 * b.sure;
        s.shake.pluck(t, 0.5 - 0.25 * b.sure, (this.side = -(this.side ?? 1)) * size * this.gap * (this.still.matches ? 0.4 : 1));
        Object.assign(s, {flash: t, level: 0.4 + 0.6 * b.sure, tint: 1});
        this.rings.push({x: STRINGS[i].x * this.w, y: HEAD * this.h, t, size: this.gap * (0.35 + 0.4 * b.sure), level: 0.35 + 0.6 * b.sure, colour: ROSE});
      };
      [this.beatAt, this.beatLevel] = [t, 0.4 + 0.6 * b.sure];
      if (b.string !== null) {
        hit(b.string);
        if (b.double) this.beats.push({...b, t: b.t + b.periodMs / 2, echo: true, double: false, bloom: null, first: false});
      } else if (!b.echo) this.rings.push({x: this.chest.x * this.w, y: this.h, t, size: 0.42 * this.h * (0.5 + 0.5 * b.sure), level: 0.5 * b.sure + 0.15, colour: ROSE});
      if (b.bloom !== null) this.waves.push({t, dir: 0, level: b.bloom, passed: new Set()});
      if (b.first) {
        for (let k = 0; k < 3; k++) this.rings.push({x: this.chest.x * this.w, y: this.chest.y * this.h, t: t + 90 * k, size: (0.4 + 0.3 * k) * this.h, level: 0.9, colour: ROSE});
        for (const dir of [-1, 1]) this.burst(this.chest.x * this.w, this.chest.y * this.h, dir, 1.6, t, ROSE);
      }
    }
  }

  drawFace(t) {
    if (!this.face || t - this.face.t > 700) return;
    const {ctx, w, h} = this, p = this.face.points;
    ctx.beginPath();
    p.forEach((q, i) => { const n = p[(i + 1) % p.length]; ctx[i ? 'quadraticCurveTo' : 'moveTo'](q.x * w, q.y * h, (q.x + n.x) / 2 * w, (q.y + n.y) / 2 * h); });
    ctx.closePath();
    ctx.strokeStyle = rgba(WARM, 0.5);
    ctx.lineWidth = 1.6;
    ctx.setLineDash([2, 7]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // A thread's points: from the heart out along the chest, then up inside
  // the string to its head, so it keeps clear of the face
  thread(i, n = 40) {
    const {w, h} = this, a = {x: this.chest.x * w, y: this.chest.y * h}, d = {x: STRINGS[i].x * w, y: HEAD * h};
    const b = {x: a.x + (d.x - a.x) * 0.75, y: a.y + 0.05 * h}, c = {x: d.x + Math.sign(a.x - d.x) * 0.05 * w, y: 0.45 * h};
    return Array.from({length: n + 1}, (_, k) => {
      const u = k / n, v = 1 - u, [p, q, r, s] = [v ** 3, 3 * v * v * u, 3 * v * u * u, u ** 3];
      return {x: p * a.x + q * b.x + r * c.x + s * d.x, y: p * a.y + q * b.y + r * c.y + s * d.y};
    });
  }

  drawThreads(t, dt, ghost) {
    const {ctx} = this, heart = this.heart, alive = heart && (heart.name === 'beating' || heart.name === 'coasting');
    // Sent and not yet heard comes before what is still to be sent
    const next = this.beats.find(b => !b.echo && b.t > t) ?? this.coming;
    // Half a beat before the beat the light leaves, and speeds up into the string
    this.turn = alive ? next?.string : null;
    const run = alive && next ? 1 - (next.t - t) / (next.periodMs / 2) : null;
    const line = (points, colour, a, width) => {
      ctx.beginPath();
      points.forEach((p, k) => ctx[k ? 'lineTo' : 'moveTo'](p.x, p.y));
      ctx.strokeStyle = rgba(colour, a);
      ctx.lineWidth = width;
      ctx.stroke();
    };
    // Nothing chosen: it falls to the soundboard, at the foot of the picture
    if (run !== null && next.string === null && run > 0 && run <= 1) {
      const x = this.chest.x * this.w, y = this.chest.y * this.h;
      this.drawLight(Array.from({length: 13}, (_, k) => ({x, y: y + (this.h - y) * k / 12})), run ** 2.1, heart.name === 'coasting' ? 0.4 : 0.8);
    }
    STRINGS.forEach((_, i) => {
      const chosen = this.order.includes(i), shown = ghost && i === HINT && !chosen ? ghost.thread : 0;
      // Out quickly, back a little slower
      this.threads[i] += ((chosen ? 1 : 0) - this.threads[i]) * (1 - Math.exp(-dt / (chosen ? 130 : 200)));
      const out = Math.max(this.threads[i], shown);
      if (out < 0.02) return;
      const points = this.thread(i), upTo = points.slice(0, Math.max(2, Math.ceil(out * points.length)));
      const turn = alive && next?.string === i;
      ctx.globalCompositeOperation = 'source-over';
      line(upTo, [20, 12, 10], 0.25 * out, 5);
      ctx.globalCompositeOperation = 'lighter';
      if (!alive) ctx.setLineDash([3, 7]);
      line(upTo, alive ? ROSE : WARM, (turn ? 0.75 : alive ? 0.38 : 0.45) * out, turn ? 2.4 : 1.5);
      ctx.setLineDash([]);
      const u = turn && run !== null ? run : shown && ghost.run !== null ? ghost.run : null;
      if (u !== null && u > 0 && u <= 1) this.drawLight(points, u ** 2.1, heart?.name === 'coasting' ? 0.45 : 1);
    });
  }

  // The pulse of light at u along a thread, its tail behind it
  drawLight(points, u, a) {
    const {ctx} = this, n = points.length - 1, at = v => {
      const k = Math.min(n - 1, Math.floor(v * n)), f = v * n - k;
      return {x: points[k].x + (points[k + 1].x - points[k].x) * f, y: points[k].y + (points[k + 1].y - points[k].y) * f};
    };
    const long = TAIL * (0.4 + u);
    ctx.lineCap = 'butt';
    for (let k = 0; k < 14; k++) {
      const p = at(Math.max(0, u - long * k / 14)), q = at(Math.max(0, u - long * (k + 1) / 14));
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.strokeStyle = rgba(mix(WARM, ROSE, k / 8), a * (1 - k / 14));
      ctx.lineWidth = 6 * (1 - k / 14) + 1;
      ctx.stroke();
    }
    ctx.lineCap = 'round';
    const p = at(u);
    this.glow(p.x, p.y, 0.05 * this.h, ROSE, 0.9 * a);
    this.glow(p.x, p.y, 0.02 * this.h, WARM, a);
  }

  bead(i, number, turn) {
    const {ctx, h} = this, x = STRINGS[i].x * this.w, y = HEAD * h, r = Math.max(11, 0.019 * h) * (turn ? 1.15 : 1);
    ctx.globalCompositeOperation = 'source-over';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = turn ? rgba(ROSE, 0.95) : 'rgba(40,20,20,0.85)';
    ctx.fill();
    ctx.strokeStyle = rgba(ROSE, 1);
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = rgba(WARM, 1);
    ctx.font = `700 ${Math.round(1.25 * r)}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(number, x, y + 0.5);
    ctx.textBaseline = 'alphabetic';
    ctx.globalCompositeOperation = 'lighter';
  }

  // The heart on the chest. Looking: an empty outline. Reading: it fills, a
  // ring closes round it, the seconds left beside it. Beating: full, and it
  // leaps. Coasting: hollow, leaping less
  drawHeart(t, ghost) {
    const {ctx, w, h} = this, s = this.heart;
    if (!s) return;
    const x = this.chest.x * w, y = this.chest.y * h, alive = s.name === 'beating' || s.name === 'coasting';
    const since = (t - this.beatAt) / 1000, leap = alive ? this.beatLevel * (Math.exp(-since * 9) + 0.45 * Math.exp(-(((since - 0.17) / 0.045) ** 2))) : 0;
    const swell = ghost?.run != null ? 0.3 * (1 - ghost.run) : 0;
    const r = Math.max(17, 0.042 * h) * (1 + (this.still.matches ? 0.12 : 0.34) * (leap + swell));
    const shape = () => {
      ctx.beginPath();
      ctx.moveTo(x, y + 0.95 * r);
      ctx.bezierCurveTo(x - 1.5 * r, y + 0.05 * r, x - 1.05 * r, y - 1.1 * r, x, y - 0.38 * r);
      ctx.bezierCurveTo(x + 1.05 * r, y - 1.1 * r, x + 1.5 * r, y + 0.05 * r, x, y + 0.95 * r);
    };
    ctx.globalCompositeOperation = 'source-over';
    this.glowDark(x, y, 2.6 * r);
    shape();
    ctx.fillStyle = 'rgba(40,18,20,0.45)';
    ctx.fill();
    const full = s.name === 'beating' ? 1 : s.name === 'reading' ? s.progress : 0;
    if (full > 0) {
      ctx.save();
      shape();
      ctx.clip();
      ctx.fillStyle = rgba(ROSE, s.name === 'beating' ? 0.95 : 0.7);
      ctx.fillRect(x - 2 * r, y + r - 1.8 * r * full, 4 * r, 2 * r);
      ctx.restore();
    }
    shape();
    if (s.name === 'looking') ctx.setLineDash([4, 5]);
    ctx.strokeStyle = rgba(alive ? mix(ROSE, WARM, 0.25 + 0.5 * leap) : WARM, s.name === 'looking' ? 0.8 : 1);
    ctx.lineWidth = s.name === 'coasting' ? 3 : 2.2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalCompositeOperation = 'lighter';
    if (alive) this.glow(x, y, r * (2 + 1.6 * leap), ROSE, (s.name === 'beating' ? 0.75 : 0.3) * leap);
    if (s.name === 'reading') {
      const ring = 1.75 * r;
      for (const [from, to, a] of [[0, 1, 0.25], [0, s.progress, 1]]) {
        ctx.beginPath();
        ctx.arc(x, y, ring, 2 * Math.PI * (from - 0.25), 2 * Math.PI * (to - 0.25));
        ctx.strokeStyle = rgba(a === 1 ? ROSE : WARM, a);
        ctx.lineWidth = 3.5;
        ctx.stroke();
      }
    }
    // The rate, beside it; how it is known, under that
    const size = Math.max(17, 0.034 * h), font = 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif', left = x + 2.15 * r;
    ctx.textAlign = 'left';
    const big = alive && s.bpm ? String(Math.round(s.bpm)) : s.name === 'reading' && s.secondsLeft > 0 ? `${s.secondsLeft} s` : '';
    const under = s.simulated ? 'SIMULATED PULSE' : s.name === 'coasting' ? 'from memory' : '';
    ctx.font = `700 ${size}px ${font}`;
    if (big) this.text(big, left, y - 0.75 * size, WARM, s.name === 'coasting' ? 0.75 : 1);
    ctx.font = `600 ${Math.max(12, 0.4 * size)}px ${font}`;
    if (under) this.text(under, left, y - 0.15 * size, s.simulated ? GOLD : WARM, 0.95);
  }

  // A soft dark under the heart, so it reads on any shirt
  glowDark(x, y, r) {
    const g = this.ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(20,10,12,0.5)');
    g.addColorStop(1, 'rgba(20,10,12,0)');
    this.ctx.fillStyle = g;
    this.ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }

  // A dot on each fingertip; those of folded fingers, which do not play, faint.
  // Between camera frames they glide
  drawHands(dt) {
    const {ctx, w, h} = this, follow = 1 - Math.exp(-dt / 18);
    // The bones, faint, so it is plain which hand is seen and how
    for (const k of this.state?.hands ?? []) {
      if (!k.pts) continue;
      ctx.beginPath();
      for (const bone of BONES) bone.forEach((j, n) => ctx[n ? 'lineTo' : 'moveTo'](k.pts[j].x * w, k.pts[j].y * h));
      // Dark under light, for a bright wall as for a dark one
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = rgba([20, 12, 10], 0.4);
      ctx.lineWidth = Math.max(5, 0.04 * k.palm * h);
      ctx.stroke();
      ctx.strokeStyle = rgba(WARM, 0.85);
      ctx.lineWidth = Math.max(2, 0.014 * k.palm * h);
      ctx.stroke();
      ctx.globalCompositeOperation = 'lighter';
    }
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
      if (t < r.t) continue;       // still to come
      const u = (t - r.t) / RING_MS, out = 1 - (1 - u) ** 3;
      if (r.soft) { this.glow(r.x, r.y, r.size * (1.2 - 0.4 * out), BLUE, r.level * (1 - u)); continue; }
      // The big ones are lines only: a screen that flashes at the pulse lights the face, and the camera reads the face
      if (r.size < 0.2 * this.h) this.glow(r.x, r.y, r.size * 1.1, r.colour ?? WARM, r.level * (1 - u) ** 2);
      ctx.strokeStyle = rgba(r.colour ?? WARM, 0.7 * r.level * (1 - u) ** 1.5);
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

  // Where the hint's ghost is: a finger plucks one string, then a ghost of
  // a heartbeat runs out to it and plucks it again; all in silence
  ghost(t) {
    if (this.hintFrom === null) return null;
    const u = ((t - this.hintFrom) % HINT_MS) / HINT_MS, at = STRINGS[HINT].x, s = this.strings[HINT];
    const go = ease((u - 0.1) / 0.22), x = at - 0.06 + 0.12 * go, y = 0.44 - 0.03 * Math.sin(Math.PI * go);
    const shake = (n, h, tint) => {
      if (this.hintCrossed >= n) return;
      this.hintCrossed = n;
      s.shake.pluck(t, n === 1 ? y / FOOT : 0.3, h * this.gap * (this.still.matches ? 0.4 : 1));
      Object.assign(s, {flash: t, level: 0.55, tint});
      if (tint) this.rings.push({x: at * this.w, y: HEAD * this.h, t, size: 0.5 * this.gap, level: 0.5, colour: ROSE});
    };
    if (u < 0.1) this.hintCrossed = 0;
    if (go > 0.5) shake(1, 0.22, 0);
    if (u > 0.66) shake(2, 0.22, 1);
    if (u > 0.86) shake(3, 0.22, 1);
    // The light on the thread, twice
    const run = u > 0.52 && u < 0.66 ? (u - 0.52) / 0.14 : u > 0.72 && u < 0.86 ? (u - 0.72) / 0.14 : null;
    return {x, y, a: Math.min(1, u / 0.08, Math.max(0, (0.46 - u) / 0.1)), go, run, thread: ease((u - 0.36) / 0.12) * ease((1 - u) / 0.06)};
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
