// The picture: neon drawn over the mirrored camera, once per display frame,
// each line with a dark edge so that it reads on a bright picture. Blue is
// the band's colour, red the heart's and nothing else's. Events set things
// going (event()); draw() reads the game's state and lets everything ease
// out. Units are the stage's height throughout; the canvas is scaled to it.
//
// SPDX-License-Identifier: GPL-3.0-only

import {CHIMES, RADIUS} from './flight.js';
import {PULL_MAX, PULL_MIN, STRAIN} from './hands.js';
import {HEART as HEARTSHOT, NEAR, PLAIN, GLOW_FROM} from './heart.js';
import {handAt} from './synthetic.js';

const BAND = [120, 190, 255], RED = [255, 48, 84], WHITE = [255, 255, 255];
const SHOT = [BAND, [214, 122, 190], RED];     // plain, near, heartshot
// The picture drawn now is seen about a frame later: beats are drawn that much ahead
const SHOW_AHEAD_MS = 16;
const RING_FROM = 0.17, RING_TO = 0.03;        // the aim ring's radius after a beat and on the next
const COLOURS = [[176, 108, 255], [64, 156, 255], [37, 232, 222], [104, 255, 122], [255, 226, 64]];
const HINT_AFTER_MS = 3500, HINT_FIRST_MS = 900, HINT_LOOP_MS = 3600;
const TRAILS_MS = [260, 340, 560], HINT_RELEASE_MS = 2250;
// The ghost: strokes thick enough that the palm's run together
const GHOST = [[0, 2, 4], [0, 5, 8], [0, 9, 12], [0, 13, 16], [0, 17, 20], [5, 9, 13, 17], [2, 5]];

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix = (a, b, u) => a.map((v, i) => v + (b[i] - v) * u);
const easeOut = u => 1 - (1 - u) ** 3;
const smooth = u => { const v = clamp(u); return v * v * (3 - 2 * v); };

// A soft round glow, drawn once per colour and then stamped
const glows = new Map();
function glow(colour) {
  // In steps of 17: a colour on the move would otherwise leave a canvas behind each frame
  const c = colour.map(v => 17 * Math.round(v / 17)), key = c.join();
  if (!glows.has(key)) {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    canvas.width = canvas.height = 128;
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, rgba(c, 1)); g.addColorStop(0.18, rgba(c, 0.55)); g.addColorStop(0.5, rgba(c, 0.13)); g.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    glows.set(key, canvas);
  }
  return glows.get(key);
}

export class View {
  constructor(canvas, game) {
    Object.assign(this, {canvas, game, ctx: canvas.getContext('2d')});
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    this.particles = [];           // {x, y, vx, vy, t0, life, c, r, drag, fall}
    this.rings = [];               // {x, y, t0, life, r, c, w}
    this.whips = [];               // released bands: {x, y, ax, ay, t0, slack}
    this.trails = new Map();       // spark → {points: [{x, y, t}], shot, c, squash, nx, dead}
    this.chimes = CHIMES.map(() => ({angle: 0, v: 0, lit: 0, aim: 0}));
    this.bands = new Map();        // hand → the drawn end, eased between camera frames
    this.edges = 0;                // the glow at the picture's edges
    this.shake = 0;
    this.bloom = null;             // when all five rang
    this.actedAt = null;           // the last action, or the start
    this.first = true;             // nobody has pinched yet
    this.hint = 0;                 // how much of the ghost shows, 0..1
    this.hintAt = 0;
    this.last = this.clock = 0;
    this.drawn = 0;                // marks drawn for events, for the tests
    // Set by main.js: what the heart is doing (pulse.js read()), the face as
    // seen {x, y, w, h} or null, whether a hand covers it, whether hands are real
    this.pulse = {state: 'looking', fill: 0, bpm: null, sure: 0};
    this.face = null;
    this.covered = this.bones = false;
    this.mark = {x: null, y: null, dim: 0, kick: 0, flash: 0, face: 0, fx: 0, fy: 0, fw: 0, fh: 0};
    this.waves = [];               // a ring leaving the heart on each beat: {t0, x, y, k}
    this.settle = 0;
    this.lesson = false;           // the first beat has landed: show once how to let go on one
    this.firstBeat = -Infinity;
  }

  begin(now) { this.actedAt = now; }

  #spray(x, y, n, speed, c, {nx = 0, ny = 0, life = 600, r = 0.006, fall = 0.6} = {}) {
    if (this.calm.matches) n = Math.ceil(n / 4);
    for (let i = 0; i < n; i++) {
      const a = nx || ny ? Math.atan2(ny, nx) + (Math.random() - 0.5) * 2 : Math.random() * 2 * Math.PI, v = speed * (0.25 + 0.75 * Math.random());
      this.particles.push({x, y, vx: v * Math.cos(a), vy: v * Math.sin(a), t0: this.clock, life: life * (0.6 + 0.4 * Math.random()), c, r: r * (0.6 + 0.8 * Math.random()), fall});
    }
    if (this.particles.length > 500) this.particles.splice(0, this.particles.length - 500);
  }

  #ring(x, y, c, r, life, w = 0.006) { this.rings.push({x, y, c, r, life, w, t0: this.clock}); }

  // One event of game.js, in the task it happens in
  event(e, now) {
    this.clock = now;
    const hue = this.trails.get(e.spark)?.c ?? BAND;
    if (e.type !== 'fly') this.drawn++;
    switch (e.type) {
      case 'catch':
        this.#ring(e.x, e.y, BAND, 0.075, 320);
        this.#spray(e.x, e.y, 8, 0.35, WHITE, {life: 260, r: 0.004, fall: 0});
        this.bands.set(e.hand, {x: e.x, y: e.y, since: now});
        break;
      case 'strain': this.#ring(e.x, e.y, WHITE, 0.1, 350); break;
      case 'launch': {
        const p = e.pull / PULL_MAX, c = SHOT[e.shot], d = Math.hypot(e.ax - e.x, e.ay - e.y) || 1;
        this.whips.push({x: e.x, y: e.y, ax: e.ax, ay: e.ay, t0: now, c});
        this.#ring(e.ax, e.ay, c, 0.09 + 0.2 * p, 420, 0.012);
        if (e.shot === NEAR) this.#ring(e.x, e.y, c, 0.16, 420, 0.006);
        if (e.shot === HEARTSHOT) {
          // The verdict: a shockwave in the heart's colour, wider for each in a row, and the heart itself lights up
          this.#ring(e.x, e.y, RED, 0.5 + 0.07 * Math.min(5, e.climb), 700, 0.022);
          this.#ring(e.ax, e.ay, WHITE, 0.4, 560, 0.008);
          this.#ring(this.mark.x, this.mark.y, RED, 0.24, 520, 0.01);
          this.mark.flash = 1;
          this.lesson = false;
        }
        this.#spray(e.x, e.y, (6 + 20 * p) * (e.shot === HEARTSHOT ? 2 : 1), 0.5 + 1.2 * p, c, {nx: (e.ax - e.x) / d, ny: (e.ay - e.y) / d, life: 420});
        this.trails.set(e.spark, {points: [{x: e.x, y: e.y, t: now}], shot: e.shot, c, squash: 0, dead: 0});
        this.shake = Math.max(this.shake, (e.shot === HEARTSHOT ? 0.018 : 0.012) * p);
        break;
      }
      case 'split':
        this.trails.set(e.child, {points: [{x: e.x, y: e.y, t: now}], shot: e.shot, c: RED, squash: 0, dead: 0});
        this.#ring(e.x, e.y, WHITE, 0.16, 380, 0.008);
        this.#spray(e.x, e.y, 16, 0.8, RED, {life: 420});
        break;
      case 'drop':
        this.#ring(e.x, e.y, BAND, 0.035, 260, 0.004);
        this.particles.push({x: e.x, y: e.y, vx: 0, vy: 0.1, t0: now, life: 480, c: BAND, r: 0.012, fall: 2.2});
        break;
      case 'sigh': this.whips.push({x: e.x, y: e.y, ax: e.ax, ay: e.ay, t0: now, c: BAND, slack: true}); break;
      case 'bounce': {
        const trail = this.trails.get(e.spark);
        if (trail) Object.assign(trail, {squash: 1, nx: e.nx, ny: e.ny});
        this.#spray(e.x, e.y, 4 + 10 * e.speed, 0.3 + 0.8 * e.speed, hue, {nx: e.nx, ny: e.ny, life: 420});
        this.#ring(e.x, e.y, hue, 0.04 + 0.08 * e.speed, 280);
        break;
      }
      case 'chime': {
        const c = this.chimes[e.index], colour = COLOURS[e.index], trail = this.trails.get(e.spark);
        c.v += e.dir * (1.2 + 3.2 * clamp(e.speed));
        c.lit = 1;
        // Each further chime on one spark rings wider, and hands the spark its colour
        this.#ring(e.x, e.y, colour, 0.1 + 0.045 * e.count, 520, 0.008);
        if (e.count >= 3) this.#ring(e.x, e.y, WHITE, 0.07 + 0.05 * e.count, 700, 0.004);
        this.#spray(e.x, e.y, 6 + 4 * e.count, 0.5 + 0.12 * e.count, colour, {life: 600});
        if (trail && trail.shot === PLAIN) trail.c = colour;
        if (e.five) this.bloom = now;
        break;
      }
      case 'burst': {
        const n = 14 + 9 * e.hits + 2 * e.bounces;
        this.#spray(e.x, e.y, n, 0.55 + 0.1 * e.hits, hue, {life: 800});
        this.#spray(e.x, e.y, n / 3, 0.35, WHITE, {life: 500, r: 0.004});
        this.#ring(e.x, e.y, hue, 0.1 + 0.04 * e.hits, 480);
        // Three or more: a ring for each bell of the run
        if (e.hits >= 3) for (let i = 0; i < e.hits; i++) this.rings.push({x: e.x, y: e.y - 0.05 * i, c: COLOURS[i], r: 0.09, life: 500, w: 0.006, t0: now + 70 + 85 * i});
        const trail = this.trails.get(e.spark);
        if (trail) trail.dead = now;
        break;
      }
    }
    if (e.type === 'catch') this.first = false;
    if (['catch', 'pull', 'launch', 'drop'].includes(e.type)) this.actedAt = now;
  }

  draw(now) {
    const dt = clamp((now - this.last) / 1000, 0, 0.05), {ctx, canvas} = this;
    this.last = this.clock = now;
    this.settle += (this.game.heart.settle - this.settle) * (1 - Math.exp(-dt / 0.5));
    const dpr = Math.min(2, devicePixelRatio || 1), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    this.shake *= Math.exp(-dt / 0.06);
    const jolt = this.calm.matches ? 0 : this.shake;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(h, 0, 0, h, h * jolt * Math.sin(now * 0.09), h * jolt * Math.cos(now * 0.07));
    ctx.globalCompositeOperation = 'source-over';
    this.#tint();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = ctx.lineJoin = 'round';

    const aimed = new Set(), held = this.game.held, beat = this.game.heart.phase(now + SHOW_AHEAD_MS);
    for (const b of this.game.heart.landed(now + SHOW_AHEAD_MS)) this.#beat(b, now);
    this.#outline(dt);
    if (this.actedAt !== null) this.#heart(now, dt, beat);
    this.#edges(held, now, dt);
    if (this.bloom !== null) this.#bloom(now);
    for (const hand of held) this.#aim(hand.band, now, aimed);
    this.#chimes(aimed, dt, now);
    for (const hand of held) this.#thread(hand, beat);
    for (const hand of held) this.#band(hand, now, dt, beat);
    for (const id of this.bands.keys()) if (!held.some(hand => hand.id === id)) this.bands.delete(id);
    this.#whips(now);
    for (const hand of this.game.hands.hands) {
      if (this.bones) this.#skeleton(hand);
      if (!hand.band) this.#tips(hand);
    }
    this.#sparks(now, dt);
    this.#rings(now);
    this.#particles(now, dt);
    this.#hint(now, dt, held.length > 0, beat);
  }

  #stamp(x, y, r, c, a = 1) {
    if (a <= 0) return;
    this.ctx.globalAlpha = Math.min(1, a);
    this.ctx.drawImage(glow(c), x - r, y - r, 2 * r, 2 * r);
    this.ctx.globalAlpha = 1;
  }

  #dot(x, y, r, c, a = 1) {
    this.ctx.fillStyle = rgba(c, a);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, 0, 2 * Math.PI);
    this.ctx.fill();
  }

  // The current path as a neon tube: a wide faint halo, then the bright line
  #neon(width, c, a = 1) {
    const {ctx} = this;
    // Black adds nothing to the light, but shades the picture behind it
    for (const [k, alpha] of [[4.6, 0.1], [2.8, 0.2]]) { ctx.lineWidth = width * k; ctx.strokeStyle = `rgba(0,0,0,${Math.min(1, alpha * a)})`; ctx.stroke(); }
    for (const [k, alpha] of [[7.5, 0.035], [5.2, 0.05], [3.4, 0.08], [2, 0.16], [1, 0.95]]) {
      ctx.lineWidth = width * k;
      ctx.strokeStyle = rgba(c, alpha * a);
      ctx.stroke();
    }
  }

  #edges(held, now, dt) {
    const build = held.some(hand => hand.band.strain) ? 0.7 : 0;
    this.edges += (build - this.edges) * (1 - Math.exp(-dt / (build > this.edges ? 0.08 : 0.2)));
    if (this.edges < 0.01) return;
    const {ctx} = this, a = this.game.aspect, flutter = this.calm.matches ? 1 : 0.86 + 0.14 * Math.sin(now * 0.088);
    const g = ctx.createRadialGradient(a / 2, 0.5, 0.42, a / 2, 0.5, Math.hypot(a, 1) / 2);
    g.addColorStop(0, rgba(BAND, 0));
    g.addColorStop(1, rgba(BAND, 0.5 * this.edges * flutter));
    ctx.fillStyle = g;
    ctx.fillRect(-0.05, -0.05, a + 0.1, 1.1);
  }

  // All five: each chime lights up as the chord is strummed, and the picture blooms in their colours
  #bloom(now) {
    const u = (now - this.bloom) / 2600;
    if (u >= 1) { this.bloom = null; return; }
    const {ctx} = this, k = (1 - u) ** 2;
    this.#stamp(this.game.aspect / 2, 0.3, 0.8 + 0.9 * easeOut(u), [255, 236, 214], 0.55 * k);
    CHIMES.forEach((c, i) => {
      const v = clamp((now - this.bloom - 110 * i) / 1300);
      if (v <= 0 || v >= 1) return;
      if (v < 0.1) this.chimes[i].lit = 1;
      this.#stamp(this.game.flight.chimeX(c), c.top + c.len / 2, 0.45 + 0.75 * easeOut(v), COLOURS[i], (1 - v) * 0.9);
      ctx.beginPath();
      ctx.arc(this.game.flight.chimeX(c), c.top + c.len / 2, 0.5 * easeOut(v), 0, 2 * Math.PI);
      this.#neon(0.01 * (1 - v), COLOURS[i], 1 - v);
    });
  }

  // Dots along the spark's way to come, from a pull of 0.3
  #aim(b, now, aimed) {
    const shown = smooth((b.pull - PULL_MIN) / 0.4);
    if (shown <= 0) return;
    const {points, chimes} = this.game.flight.aim({x: b.x, y: b.y, ax: b.ax, ay: b.ay, pull: b.pull});
    for (const i of chimes) aimed.add(i);
    // Even steps along the way, creeping forward
    const step = 0.04;
    let due = step * ((now / 500) % 1), gone = 0;
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1], q = points[i], d = Math.hypot(q.x - p.x, q.y - p.y);
      while (due <= gone + d && d > 0) {
        const u = (due - gone) / d, x = p.x + u * (q.x - p.x), y = p.y + u * (q.y - p.y);
        const before = (x - b.ax) * (b.ax - b.x) + (y - b.ay) * (b.ay - b.y) < 0;     // still on the band
        if (!before) this.#dot(x, y, 0.0048, WHITE, shown * clamp(0.9 - due * 0.4, 0.2, 0.9));
        due += step;
      }
      gone += d;
    }
  }

  #chimes(aimed, dt, now) {
    const {ctx} = this;
    CHIMES.forEach((c, i) => {
      const s = this.chimes[i], x = this.game.flight.chimeX(c), colour = COLOURS[i];
      // A damped pendulum
      for (let k = 0; k < 4; k++) { s.v += (-70 * s.angle - 1.9 * s.v) * dt / 4; s.angle += s.v * dt / 4; }
      s.angle = clamp(s.angle, -0.6, 0.6);
      s.lit *= Math.exp(-dt / 0.7);
      s.aim += ((aimed.has(i) ? 1 : 0) - s.aim) * (1 - Math.exp(-dt / 0.06));
      // It brightens as a spark comes near, too
      const near = Math.max(0, ...this.game.flight.sparks.map(p => 1 - Math.hypot(p.x - x, p.y - (c.top + c.len / 2)) / 0.35));
      // A row of heartshots: they glow, and swell on each beat
      const row = this.game.heart.streak >= GLOW_FROM ? 0.6 + 0.2 * this.mark.kick : 0;
      const light = 0.8 + 0.4 * row + 0.06 * Math.sin(now / 900 + i) + 0.3 * s.aim + 0.25 * near + 0.7 * s.lit;
      ctx.save();
      ctx.translate(x, 0);
      ctx.rotate(-s.angle * (this.calm.matches ? 0.3 : 1) * 0.4);
      ctx.beginPath(); ctx.moveTo(0, -0.05); ctx.lineTo(0, c.top);
      ctx.lineWidth = 0.0024; ctx.strokeStyle = rgba(colour, 0.6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, c.top + 0.008); ctx.lineTo(0, c.top + c.len - 0.008);
      this.#neon(0.016, mix(mix(colour, RED, 0.35 * row), WHITE, 0.65 * s.lit + 0.15 * s.aim), clamp(light, 0, 1.3));
      if (row) this.#stamp(0, c.top + c.len / 2, 0.2, RED, 0.35 * row);
      if (s.lit > 0.03) this.#stamp(0, c.top + c.len / 2, 0.24, colour, 0.6 * s.lit);
      ctx.restore();
    });
  }

  #band(hand, now, dt, beat) {
    const {ctx} = this, b = hand.band, end = this.bands.get(hand.id) ?? {x: b.x, y: b.y};
    this.bands.set(hand.id, end);
    // Between camera frames the end glides to where the hand was seen
    const ease = 1 - Math.exp(-dt / 0.018);
    end.x += (b.x - end.x) * ease; end.y += (b.y - end.y) * ease;
    const p = b.pull / PULL_MAX, strain = clamp((b.pull - STRAIN + 0.5) / 0.5);
    // Every heartbeat goes through it: thicker for an instant, and red
    const throb = beat ? Math.exp(-(now + SHOW_AHEAD_MS - beat.prev) / 130) * (beat.good ? 1 : 0.6) : 0;
    const c = mix(mix(BAND, WHITE, 0.85 * strain), RED, 0.9 * throb);
    const dx = end.x - b.ax, dy = end.y - b.ay, d = Math.hypot(dx, dy) || 1e-6;
    // It vibrates sideways with the creak: more while stretching, a tremble at the strain
    const shiver = (this.calm.matches ? 0.25 : 1) * (0.012 * b.speed + 0.007 * strain) * Math.min(1, d / 0.1), wave = now * (0.05 + 0.13 * p);
    ctx.beginPath();
    for (let i = 0; i <= 28; i++) {
      const u = i / 28, off = shiver * (Math.sin(Math.PI * u) * Math.sin(wave) + 0.5 * Math.sin(3 * Math.PI * u) * Math.sin(1.7 * wave + 1));
      ctx[i ? 'lineTo' : 'moveTo'](b.ax + dx * u - dy / d * off, b.ay + dy * u + dx / d * off);
    }
    this.#neon((0.017 - 0.011 * p) * (1 + 1.1 * throb), c);
    // The anchor: a pin
    this.#stamp(b.ax, b.ay, 0.05, c, 0.55);
    ctx.beginPath(); ctx.arc(b.ax, b.ay, 0.014 + 0.004 * p, 0, 2 * Math.PI);
    ctx.lineWidth = 0.004; ctx.strokeStyle = rgba(WHITE, 0.9); ctx.stroke();
    this.#core(end.x, end.y, c, 1 + 0.4 * p + 0.45 * throb);
    if (beat) this.#aimRing(end.x, end.y, beat, smooth((now - (this.bands.get(hand.id).since ?? now)) / 150));
  }

  #core(x, y, c, k = 1) {
    this.#stamp(x, y, 0.075 * k, c, 0.95);
    this.#stamp(x, y, 0.035 * k, WHITE, 0.7);
    this.#dot(x, y, RADIUS * 0.62, WHITE);
  }

  // The band after the release: past the anchor and to rest within 300 ms.
  // Slackened, it sags and fades
  #whips(now) {
    const {ctx} = this;
    this.whips = this.whips.filter(o => now - o.t0 < (o.slack ? 600 : 300));
    for (const o of this.whips) {
      const t = (now - o.t0) / 1000;
      const k = o.slack ? 1 - easeOut(t / 0.6) : Math.cos(2 * Math.PI * t / 0.13) * Math.exp(-t / 0.075), a = 1 - t / (o.slack ? 0.6 : 0.3);
      const ex = o.ax + (o.x - o.ax) * k, ey = o.ay + (o.y - o.ay) * k, sag = o.slack ? 0.25 * easeOut(t / 0.6) : 0;
      ctx.beginPath();
      ctx.moveTo(o.ax, o.ay);
      ctx.quadraticCurveTo((o.ax + ex) / 2, (o.ay + ey) / 2 + sag, ex, ey);
      this.#neon(0.009, o.c, a);
    }
  }

  // An open hand's thumb and index: two dots, drawn together as they near
  #tips({at, near, armed}) {
    if (!at) return;
    const a = armed ? 0.35 + 0.65 * near : 0.15, {ctx} = this;
    for (const p of [at.thumb, at.index]) {
      this.#stamp(p.x, p.y, 0.03 + 0.02 * near, BAND, a);
      this.#dot(p.x, p.y, 0.005 + 0.002 * near, WHITE, a);
    }
    if (near <= 0) return;
    ctx.beginPath(); ctx.moveTo(at.thumb.x, at.thumb.y); ctx.lineTo(at.index.x, at.index.y);
    this.#neon(0.003, BAND, near * 0.8);
  }

  #sparks(now, dt) {
    const {ctx} = this, live = new Map(this.game.flight.sparks.map(s => [s.id, s]));
    for (const [id, trail] of this.trails) {
      const s = live.get(id), keep = TRAILS_MS[trail.shot], heart = trail.shot === HEARTSHOT;
      if (s) trail.points.push({x: s.x, y: s.y, t: now});
      while (trail.points.length && now - trail.points[0].t > keep) trail.points.shift();
      if (!s && !trail.points.length) { this.trails.delete(id); continue; }
      ctx.lineCap = 'butt';        // round ends would show double at every joint
      for (let i = 1; i < trail.points.length; i++) {
        const p = trail.points[i - 1], q = trail.points[i], u = 1 - (now - q.t) / keep;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
        ctx.lineWidth = [0.022, 0.027, 0.042][trail.shot] * u; ctx.strokeStyle = rgba(trail.c, (heart ? 0.8 : 0.5) * u * u); ctx.stroke();
        ctx.lineWidth = 0.007 * u; ctx.strokeStyle = rgba(WHITE, 0.75 * u * u); ctx.stroke();
      }
      ctx.lineCap = 'round';
      if (!s) continue;
      // Flat against the wall it just hit
      trail.squash *= Math.exp(-dt / 0.05);
      const q = trail.squash * 0.6;
      ctx.save();
      ctx.translate(s.x, s.y);
      if (q > 0.02) ctx.scale(trail.nx ? 1 - q : 1 + q, trail.ny ? 1 - q : 1 + q);
      this.#core(0, 0, trail.c, heart ? 1.7 : 1.2);
      ctx.restore();
    }
  }

  #rings(now) {
    this.rings = this.rings.filter(r => now - r.t0 < r.life);
    for (const r of this.rings) {
      const u = (now - r.t0) / r.life;
      if (u < 0) continue;
      this.ctx.beginPath();
      this.ctx.arc(r.x, r.y, r.r * easeOut(u), 0, 2 * Math.PI);
      this.#neon(r.w * (1 - u) + 0.0008, r.c, (1 - u) ** 1.3);
    }
  }

  #particles(now, dt) {
    this.particles = this.particles.filter(p => now - p.t0 < p.life);
    const slow = Math.exp(-dt / 0.35);
    for (const p of this.particles) {
      p.vx *= slow; p.vy = p.vy * slow + p.fall * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const u = 1 - (now - p.t0) / p.life;
      this.#stamp(p.x, p.y, p.r * 3.2, p.c, u);
      this.#dot(p.x, p.y, p.r * 0.55 * u, mix(p.c, WHITE, 0.6), u);
    }
  }

  // The room: cool and deep when calm, warm when quick
  #tint() {
    const {ctx} = this, s = this.settle / 2;
    if (Math.abs(s) < 0.02) return;
    ctx.fillStyle = s < 0 ? rgba([8, 24, 120], -0.17 * s) : rgba([255, 104, 40], 0.15 * s);
    ctx.fillRect(-0.05, -0.05, this.game.aspect + 0.1, 1.1);
  }

  // A beat lands
  #beat(b, now) {
    if (now - b.t > 400) return;       // the page was out of sight
    const m = this.mark;
    m.kick = 1;
    if (m.x === null) return;
    this.waves.push({t0: now, x: m.x, y: m.y, k: b.good ? 1 : 0.5});
    if (b.n) return;
    // The first of all
    this.firstBeat = now;
    this.lesson = true;
    this.drawn++;
    for (let i = 0; i < 3; i++) this.rings.push({x: m.x, y: m.y, c: i ? RED : WHITE, r: 0.35 + 0.25 * i, life: 900 + 200 * i, w: 0.014, t0: now + 60 * i});
    this.#spray(m.x, m.y, 40, 0.9, RED, {life: 900});
    for (const hand of this.game.held) this.#ring(hand.band.x, hand.band.y, WHITE, RING_FROM, 300);
  }

  // The face is seen: its outline
  #outline(dt) {
    const m = this.mark, f = this.face, {ctx} = this, near = 1 - Math.exp(-dt / 0.06);
    if (f) {
      if (m.face < 0.02) [m.fx, m.fy, m.fw, m.fh] = [f.x, f.y, f.w, f.h];
      m.fx += (f.x - m.fx) * near; m.fy += (f.y - m.fy) * near; m.fw += (f.w - m.fw) * near; m.fh += (f.h - m.fh) * near;
    }
    m.face += ((f ? 1 : 0) - m.face) * (1 - Math.exp(-dt / 0.15));
    if (m.face < 0.02) return;
    ctx.beginPath();
    ctx.ellipse(m.fx, m.fy, m.fw / 2, m.fh / 2, 0, 0, 2 * Math.PI);
    this.#neon(0.003, WHITE, 0.55 * m.face * (this.covered ? 0.35 : 1));
  }

  #heartPath(x, y, r) {
    const {ctx} = this;
    ctx.beginPath();
    ctx.moveTo(x, y + 0.95 * r);
    ctx.bezierCurveTo(x - 1.55 * r, y - 0.05 * r, x - 0.95 * r, y - 1.25 * r, x, y - 0.42 * r);
    ctx.bezierCurveTo(x + 0.95 * r, y - 1.25 * r, x + 1.55 * r, y - 0.05 * r, x, y + 0.95 * r);
    ctx.closePath();
  }

  // The heart on the chest, in its four states: an outline (looking), one
  // that fills (reading), full and beating, or hollow and dashed (from
  // memory); beside it the rate, the arc of settling, the row of heartshots
  #heart(now, dt, beat) {
    const {ctx, pulse: p, mark: m} = this, a = this.game.aspect, f = this.face;
    const tx = f ? clamp(f.x, 0.13 * a, 0.87 * a) : a / 2, ty = f ? clamp(f.y + 1.02 * f.h, 0.56, 0.84) : 0.8;
    if (m.x === null) [m.x, m.y] = [tx, ty];
    const ease = 1 - Math.exp(-dt / 0.25);
    m.x += (tx - m.x) * ease; m.y += (ty - m.y) * ease;
    m.dim += ((this.covered ? 0.55 : 0) - m.dim) * (1 - Math.exp(-dt / 0.15));
    m.kick *= Math.exp(-dt / 0.13);
    m.flash *= Math.exp(-dt / 0.3);
    // What leaves it on each beat, across the stage: a thin line. The screen lights the face, where the
    // pulse is read, so nothing large may flash with the beat
    this.waves = this.waves.filter(w => now - w.t0 < 1100);
    for (const w of this.waves) {
      const u = (now - w.t0) / 1100;
      ctx.beginPath(); ctx.arc(w.x, w.y, 0.05 + 1.25 * easeOut(u) * Math.max(1, a / 1.5), 0, 2 * Math.PI);
      ctx.lineWidth = 0.009 * (1 - u) + 0.002; ctx.strokeStyle = rgba(RED, 0.2 * w.k * (1 - u) ** 2); ctx.stroke();
    }
    const on = p.state === 'beating', memory = p.state === 'coasting', lit = 1 - m.dim;
    // It gathers itself before the beat, then kicks
    const r = 0.046 * (1 + (this.calm.matches ? 0.12 : 0.34) * m.kick - (beat ? 0.07 * smooth((beat.u - 0.75) / 0.25) : 0) + 0.3 * m.flash);
    // A dark bed, so that it reads on any shirt
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    this.#heartPath(m.x, m.y, r * 1.45); ctx.fill();
    if (on || memory) this.#stamp(m.x, m.y, 0.12 + 0.03 * m.kick + 0.1 * m.flash, RED, (on ? 0.35 + 0.35 * m.kick : 0.3 * m.kick) * lit + m.flash);
    this.#heartPath(m.x, m.y, r);
    if (on) { ctx.fillStyle = rgba(mix(RED, WHITE, 0.45 * m.kick + 0.4 * m.flash), (0.72 + 0.28 * m.kick) * lit); ctx.fill(); }
    if (p.state === 'reading' || (memory && p.fill < 1)) {
      ctx.save(); ctx.clip();
      const top = m.y + r - 2 * r * p.fill;
      ctx.fillStyle = rgba(RED, (memory ? 0.3 : 0.75) * lit);
      ctx.beginPath(); ctx.moveTo(m.x - 2 * r, m.y + 2 * r);
      for (let i = 0; i <= 12; i++) { const x = m.x - 2 * r + r * i / 3; ctx.lineTo(x, top + 0.07 * r * Math.sin(now / 160 + i)); }
      ctx.lineTo(m.x + 2 * r, m.y + 2 * r); ctx.fill();
      ctx.restore();
      ctx.beginPath(); ctx.arc(m.x, m.y, 0.085, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * p.fill); this.#neon(0.005, RED, 0.9 * lit);
      ctx.beginPath(); ctx.arc(m.x, m.y, 0.085, 0, 2 * Math.PI); ctx.lineWidth = 0.002; ctx.strokeStyle = rgba(WHITE, 0.3); ctx.stroke();
      this.#heartPath(m.x, m.y, r);
    }
    if (memory) ctx.setLineDash([0.012, 0.011]);
    this.#neon(0.0045, on ? mix(RED, WHITE, 0.6) : p.state === 'looking' ? WHITE : RED, (p.state === 'looking' ? 0.55 + 0.25 * Math.sin(now / 420) : 0.95) * lit);
    ctx.setLineDash([]);
    this.#beside(m, p, lit);
  }

  #text(text, x, y, size, c, alpha, weight = 700, align = 'left') {
    const {ctx} = this;
    // Set in tenths of a picture's height would be under a pixel: scaled up instead
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(x, y); ctx.scale(size / 40, size / 40);
    ctx.font = `${weight} 40px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
    ctx.textAlign = align; ctx.textBaseline = 'middle';
    ctx.lineWidth = 9; ctx.strokeStyle = `rgba(0,0,0,${0.5 * alpha})`; ctx.strokeText(text, 0, 0);
    ctx.fillStyle = rgba(c, alpha); ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  #beside(m, p, lit) {
    const {ctx} = this, {rest, running, streak} = this.game.heart, x = m.x + 0.1, y = m.y;
    if (p.state === 'reading' && !p.weak) this.#text(String(p.seconds), x + 0.01, y, 0.05, WHITE, 0.9);
    if (p.bpm) {
      this.#text(String(Math.round(p.bpm)), x, y, 0.075, WHITE, p.state === 'coasting' ? 0.55 : 0.95 * lit);
      if (p.simulated) this.#text('SIMULATED PULSE', m.x, y + 0.115, 0.026, WHITE, 0.9, 700, 'center');
    }
    if (p.bpm && rest !== null) {
      // Where the heart is against its rest: up is faster. The middle tick is rest, each other a level
      const cx = x + 0.115, r = 0.05, at = v => -0.38 * clamp(v, -2.4, 2.4);
      ctx.beginPath(); ctx.arc(cx, y, r, at(2.4), at(-2.4)); this.#neon(0.003, WHITE, 0.6);
      for (let v = -2; v <= 2; v++) {
        const c = Math.cos(at(v)), s = Math.sin(at(v)), l = v ? 0.006 : 0.012;
        ctx.beginPath(); ctx.moveTo(cx + (r - l) * c, y + (r - l) * s); ctx.lineTo(cx + (r + l) * c, y + (r + l) * s);
        ctx.lineWidth = 0.0025; ctx.strokeStyle = rgba(WHITE, 0.8); ctx.stroke();
      }
      if (running !== null) {
        const w = at((running - rest) / 3), c = this.settle < 0 ? mix(WHITE, [90, 150, 255], -this.settle / 2) : mix(WHITE, [255, 150, 60], this.settle / 2);
        this.#stamp(cx + r * Math.cos(w), y + r * Math.sin(w), 0.03, c, 0.9);
        this.#dot(cx + r * Math.cos(w), y + r * Math.sin(w), 0.009, c);
      }
    }
    for (let i = 0; i < Math.min(8, streak); i++) {
      const px = m.x - 0.1 - 0.026 * i;
      this.#stamp(px, y, 0.026, RED, 0.8);
      this.#dot(px, y, 0.0075 + 0.003 * m.kick, mix(RED, WHITE, 0.5));
    }
  }

  // From the heart to the band: a light that sets off before the beat and
  // reaches the spark on it
  #thread(hand, beat) {
    if (!beat || this.mark.x === null) return;
    const {ctx, mark: m} = this, end = this.bands.get(hand.id) ?? hand.band, k = beat.good ? 1 : 0.6;
    const cx = (m.x + end.x) / 2, cy = Math.max(m.y, end.y) + 0.1;
    ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.quadraticCurveTo(cx, cy, end.x, end.y);
    if (!beat.good) ctx.setLineDash([0.012, 0.012]);
    this.#neon(0.0022, RED, 0.6 * k);
    ctx.setLineDash([]);
    const at = u => ({x: (1 - u) ** 2 * m.x + 2 * u * (1 - u) * cx + u * u * end.x, y: (1 - u) ** 2 * m.y + 2 * u * (1 - u) * cy + u * u * end.y});
    const u = clamp((beat.u - 0.4) / 0.6);
    if (u > 0) for (let i = 0; i < 6; i++) { const q = at(Math.max(0, u * u * (3 - 2 * u) - 0.025 * i)); this.#stamp(q.x, q.y, 0.045 - 0.005 * i, i ? RED : mix(RED, WHITE, 0.5), k * (0.95 - 0.14 * i)); }
  }

  // The aim: a ring that closes on the spark over each beat
  #aimRing(x, y, {u, good}, shown = 1) {
    const {ctx} = this;
    ctx.beginPath(); ctx.arc(x, y, RING_TO + (RING_FROM - RING_TO) * (1 - u), 0, 2 * Math.PI);
    if (!good) ctx.setLineDash([0.02, 0.016]);
    this.#neon(0.003 + 0.004 * u, mix(RED, WHITE, 0.5 * u ** 4), shown * (0.3 + 0.7 * u) * (good ? 1 : 0.65));
    ctx.setLineDash([]);
    // Where it will close
    ctx.beginPath(); ctx.arc(x, y, RING_TO, 0, 2 * Math.PI);
    ctx.lineWidth = 0.002; ctx.strokeStyle = rgba(WHITE, 0.5 * shown); ctx.stroke();
  }

  // The hand is seen: its bones, thin
  #skeleton({at}) {
    const {ctx} = this;
    ctx.beginPath();
    for (const bone of GHOST) bone.forEach((i, k) => ctx[k ? 'lineTo' : 'moveTo'](at.points[i].x, at.points[i].y));
    this.#neon(0.0024, WHITE, 0.5);
    for (const i of [4, 8, 12, 16, 20]) this.#dot(at.points[i].x, at.points[i].y, 0.006, WHITE, 0.85);
  }

  // The wordless hint: a ghost hand pinches, pulls and lets go, and a
  // ghost spark flies into the chimes. Once there are beats, it lets go on
  // one, as a ghost ring closes; and it shows that once as they begin
  #hint(now, dt, held, beat) {
    if (this.actedAt === null) return;
    const wait = this.first ? HINT_FIRST_MS : HINT_AFTER_MS, idle = !held && !this.game.hands.hands.some(h => h.near > 0.3) && (this.lesson ? now - this.firstBeat > 500 : now - this.actedAt > wait) && !this.game.flight.sparks.length;
    if (idle && (this.hint < 0.01 || now - this.hintAt >= HINT_LOOP_MS)) {
      if (this.lesson && this.hint > 0.5 && now - this.firstBeat > HINT_LOOP_MS) { this.lesson = false; this.actedAt = now; }
      this.hintAt = now;
      if (beat) { const T = beat.next - beat.prev, k = Math.ceil((now + HINT_RELEASE_MS - beat.next) / T); this.hintAt = beat.next + k * T - HINT_RELEASE_MS; }
    }
    this.hint += ((idle ? 1 : 0) - this.hint) * (1 - Math.exp(-dt / (idle ? 0.25 : 0.05)));
    if (this.hint < 0.01) return;
    const {ctx} = this, a = this.game.aspect, t = Math.max(0, now - this.hintAt), seg = (from, to) => clamp((t - from) / (to - from));
    const size = Math.min(0.13, 0.17 * a), ax = a > 1 ? 0.8 * a : 0.66 * a, ay = a > 1 ? 0.5 : 0.45, pull = smooth(seg(900, 2000)), gap = 0.75 - 0.63 * smooth(seg(350, 750)) + 0.63 * easeOut(seg(2250, 2360));
    const x = ax + 0.8 * size * pull, y = ay + 1.55 * size * pull;
    const alpha = this.hint * smooth(t / 300) * (1 - smooth(seg(2900, 3400)));
    const hand = handAt({x, y, gap, palm: size, aspect: a}), pts = hand.landmarks.map(p => ({x: a - p.x * a, y: p.y}));
    ctx.beginPath();
    for (const bone of GHOST) bone.forEach((i, k) => ctx[k ? 'lineTo' : 'moveTo'](pts[i].x, pts[i].y));
    ctx.lineWidth = 0.315 * size; ctx.strokeStyle = rgba([190, 208, 255], 0.16 * alpha); ctx.stroke();
    ctx.lineWidth = 0.26 * size; ctx.strokeStyle = rgba([190, 208, 255], 0.2 * alpha); ctx.stroke();
    // The two fingers it is about
    ctx.beginPath();
    for (const bone of [[2, 4], [5, 8]]) bone.forEach((i, k) => ctx[k ? 'lineTo' : 'moveTo'](pts[i].x, pts[i].y));
    ctx.lineWidth = 0.17 * size; ctx.strokeStyle = rgba(WHITE, 0.4 * alpha); ctx.stroke();
    if (t > 750 && t < HINT_RELEASE_MS) {
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(x, y);
      this.#neon(0.008, BAND, 0.6 * alpha);
      this.#stamp(x, y, 0.06, BAND, alpha); this.#dot(x, y, 0.009, WHITE, alpha);
      if (beat) this.#aimRing(x, y, beat, alpha);
      ctx.beginPath(); ctx.arc(ax, ay, 0.013, 0, 2 * Math.PI);
      ctx.lineWidth = 0.003; ctx.strokeStyle = rgba(WHITE, 0.7 * alpha); ctx.stroke();
    } else if (t >= HINT_RELEASE_MS && t < 2900) {
      const u = seg(2250, 2900), d = 0.75 * easeOut(u);
      for (let i = 0; i < 6; i++) {
        const e = Math.max(0, d - 0.03 * i);
        this.#stamp(x - 0.545 * e, y - 0.838 * e, 0.05 * (1 - i / 7), beat ? RED : BAND, alpha * (1 - u) * (1 - i / 6));
      }
      this.#dot(x - 0.545 * d, y - 0.838 * d, 0.009, WHITE, alpha * (1 - u));
    }
  }
}
