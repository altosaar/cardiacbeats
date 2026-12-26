// Drawing: five pads over the mirrored face, what a hit does to them, the
// bar of sixteen lights, the hint, and (without a camera) a drawn face.
// Per display frame; main.js says what happened.
//
// SPDX-License-Identifier: GPL-3.0-only

import {clamp} from './gestures.js';
import {STEPS} from './groove.js';

const INK = '#120b1a', PAPER = '#fff6ea', GOLD = '#ffc93c';
export const COLOR = {kick: '#ff4d3d', snare: '#3f8cff', left: '#19d9a0', right: '#a35cff', clap: '#ff4fa7', rim: '#ff9a2e'};
const PADS = ['snare', 'left', 'right', 'clap', 'kick'];
const POP_MS = 180, FLASH_MS = 22, RING_MS = 520, BUMP_MS = 170, BUMP_PX = 6;
const FOLLOW_S = 0.035;          // the pads follow the face this fast
const FADE_S = 0.25;
const GRAVITY = 5.5;             // face widths a second²
const HINT_MS = 4600;            // one loop: the mouth, then the brows

// A hit pad's size: up 30 % at once, back past rest, and settled
export function popScale(ms) {
  if (ms < 0 || ms >= POP_MS) return 1;
  const u = ms / POP_MS;
  return u < 0.2 ? 1 + 0.3 * Math.sin(u / 0.2 * Math.PI / 2) : 1 + 0.3 * Math.exp(-3.2 * (u - 0.2)) * Math.cos((u - 0.2) / 0.8 * 1.5 * Math.PI) * (1 - ((u - 0.2) / 0.8) ** 3);
}
const ease = u => u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);

export class View {
  constructor() {
    this.video = document.getElementById('video');
    this.picture = document.getElementById('picture');
    this.canvas = document.getElementById('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    this.frame = {w: 4, h: 3};
    this.target = null;          // the pads' places, from the last face
    this.at = null;              // and where they are drawn
    this.scores = null;
    this.alpha = 0;
    this.popped = {};            // pad → {t, v, drum}
    this.rings = [];
    this.bits = [];
    this.bump = -Infinity;
    this.gold = 0;
    this.last = null;
    this.drawn = false;          // draw a face: there is no camera
    this.keysShown = false;
    this.hits = 0;               // drawings of hits begun, for the tests
  }

  // A point of the camera's frame on the canvas: mirrored, cut as object-fit: cover does
  place({x, y}) {
    const {w, h} = this.frame, s = Math.max(this.w / w, this.h / h);
    return {x: this.w - ((this.w - w * s) / 2 + x * w * s), y: (this.h - h * s) / 2 + y * h * s};
  }

  // Backing store at device pixels (2 at most)
  fit() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      [this.canvas.width, this.canvas.height] = [Math.round(w * dpr), Math.round(h * dpr)];
    }
    [this.w, this.h] = [w, h];
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // The face of the last frame, or null
  face(sample) {
    this.target = null;
    this.scores = sample?.scores ?? null;
    if (!sample) return;
    this.frame = sample.frame;
    if (!this.w) this.fit();
    const p = sample.points, s = Math.max(this.w / this.frame.w, this.h / this.frame.h) * this.frame.h, fw = p.faceW * s;
    const l = this.place(p.brows.left), r = this.place(p.brows.right), tilt = Math.atan2(l.y - r.y, l.x - r.x);
    // Person's left is the picture's left, mirrored: brows run right eye → left eye from right to left
    const roll = Math.abs(tilt) > Math.PI / 2 ? tilt - Math.sign(tilt) * Math.PI : tilt, m = this.place(p.mouth);
    this.target = {fw, roll, kick: m, snare: {x: (l.x + r.x) / 2 + 0.11 * fw * Math.sin(roll), y: (l.y + r.y) / 2 - 0.11 * fw * Math.cos(roll)},
      left: this.place(p.eyes.left), right: this.place(p.eyes.right), cl: this.place(p.cheeks.left), cr: this.place(p.cheeks.right),
      mw: p.mouthW * s, mh: p.mouthH * s};
    this.at ??= structuredClone(this.target);
  }

  // Where a drum is across the picture, 0..1
  xOf(pad) {
    const a = this.target ?? this.at;
    return a ? clamp((pad === 'clap' ? (a.cl.x + a.cr.x) / 2 : a[pad === 'rim' ? 'kick' : pad].x) / this.w) : 0.5;
  }

  // Which pad is under a point of the window (pointer input)
  padAt(x, y) {
    if (!this.at) return null;
    const box = this.canvas.getBoundingClientRect(), a = this.at;
    [x, y] = [x - box.left, y - box.top];
    for (const pad of ['left', 'right', 'kick', 'clap', 'snare']) {
      if (this.shapes(pad, a).some(s => Math.abs(x - s.x) < s.rx * 1.1 && Math.abs(y - s.y) < s.ry * 1.1)) return pad;
    }
    return null;
  }

  // A drum sounded: its pad pops. drum: as the hit's; pad: where
  hit(drum, pad, v, {pocket}, now) {
    this.hits++;
    this.popped[pad] = {t: now, v, drum};
    if (drum === 'kick' && !this.calm.matches) this.bump = now;
    if (!this.at) return;
    const color = this.streak ? GOLD : drum === 'rim' ? COLOR.rim : COLOR[pad];
    for (const s of this.shapes(pad, this.at)) {
      const n = Math.round((this.calm.matches ? 2 : 5 + 4 * v + (pocket ? 4 : 0)) * (pad === 'clap' ? 0.7 : 1));
      for (let i = 0; i < n; i++) {
        const a = (i + Math.random()) / n * 2 * Math.PI, speed = (1.1 + 1.6 * v) * (0.7 + 0.6 * Math.random());
        this.bits.push({x: s.x + Math.cos(a) * s.rx * 0.9, y: s.y + Math.sin(a) * s.ry * 0.9, dx: Math.cos(a) * speed, dy: Math.sin(a) * speed - 0.8,
          t: now, life: 380 + 260 * Math.random(), size: (0.026 + 0.03 * Math.random()) * (0.8 + 0.5 * v), color: i % 4 ? color : PAPER, turn: 6 * Math.random()});
      }
      if (pocket) this.rings.push({pad, x: s.x, y: s.y, rx: s.rx, ry: s.ry, t: now, color});
    }
    if (this.bits.length > 160) this.bits.splice(0, this.bits.length - 160);
  }

  // Each pad as ellipses or a bar, from the face's places
  shapes(pad, a) {
    const f = a.fw;
    if (pad === 'kick') return [{x: a.kick.x, y: a.kick.y, rx: Math.max(0.21 * f, a.mw * 0.62), ry: Math.max(0.14 * f, a.mh * 0.5 + 0.1 * f)}];
    if (pad === 'snare') return [{x: a.snare.x, y: a.snare.y, rx: 0.37 * f, ry: 0.095 * f, bar: true}];
    if (pad === 'clap') return [a.cl, a.cr].map(p => ({x: p.x, y: p.y, rx: 0.115 * f, ry: 0.115 * f}));
    return [{x: a[pad].x, y: a[pad].y, rx: 0.145 * f, ry: 0.125 * f}];
  }

  // state: {levels (FaceKit), groove: {position, lit, streak, level, t}, hint: 0..1, since hintAt, ringing: side | null, live: started}
  draw(now, {levels, groove, hint, hintAt, ringing, live}) {
    this.fit();
    const {ctx, w, h} = this, dt = this.last === null ? 0 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.streak = groove.streak;
    this.gold += ((groove.streak ? 1 : 0) - this.gold) * (1 - Math.exp(-dt / 0.12));
    const b = (now - this.bump) / BUMP_MS;
    const y = b >= 0 && b < 1 ? BUMP_PX * (b < 0.18 ? b / 0.18 : (1 - (b - 0.18) / 0.82) ** 2 * Math.cos((b - 0.18) * 2.2)) : 0;
    if (y !== this.y) this.picture.style.transform = y ? `translateY(${y.toFixed(2)}px)` : '';
    this.y = y;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = this.drawn ? '#1b1126' : 'rgba(18, 8, 26, 0.36)';
    ctx.fillRect(0, 0, w, h);
    if (this.gold > 0.01) {
      const g = ctx.createRadialGradient(w / 2, h / 2, h * 0.3, w / 2, h / 2, Math.hypot(w, h) / 2);
      g.addColorStop(0, 'rgba(255, 190, 50, 0)');
      g.addColorStop(1, `rgba(255, 180, 40, ${0.38 * this.gold})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    if (this.target) {
      const k = 1 - Math.exp(-dt / FOLLOW_S), move = (a, b) => {
        for (const key in b) { if (typeof b[key] === 'object') move(a[key], b[key]); else a[key] += (b[key] - a[key]) * k; }
      };
      if (this.alpha < 0.02) this.at = structuredClone(this.target);
      move(this.at, this.target);
    }
    this.alpha += ((this.target ? 1 : 0) - this.alpha) * (1 - Math.exp(-dt / FADE_S * 2));
    if (this.at && this.alpha > 0.01) {
      ctx.globalAlpha = this.alpha;
      if (this.drawn && live) this.drawFace();
      if (live) for (const pad of PADS) this.pad(pad, now, levels, hint, hintAt, ringing);
      ctx.globalAlpha = 1;
    }
    this.effects(now, dt);
    this.lights(groove);
  }

  pad(pad, now, levels, hint, hintAt, ringing) {
    const {ctx, at: a} = this, p = this.popped[pad], ms = p ? now - p.t : Infinity;
    const recent = ms < 450, rim = pad === 'kick' && (recent ? p.drum === 'rim' : levels.rim > Math.max(0.35, levels.kick));
    const level = pad === 'kick' ? Math.max(levels.kick, levels.rim) : levels[pad];
    // The hint: the mouth's half of the loop, then the brows'
    const u = ((now - hintAt) % HINT_MS) / HINT_MS, mine = pad === 'kick' ? pulse(u * 2) : pad === 'snare' ? pulse(u * 2 - 1) : 0, h = hint * mine;
    const scale = popScale(ms) * (1 + 0.1 * h) * (ringing === pad ? 1 + 0.035 * Math.sin(now / 14) : 1);
    const color = this.gold > 0.5 ? GOLD : rim ? COLOR.rim : COLOR[pad];
    const glow = recent ? 1 - ms / 450 : 0, resting = hint && !mine ? 0.3 - 0.12 * hint : 0.3;
    const flash = ms < FLASH_MS || (p && !p.seen);
    if (p) p.seen = true;
    for (const s of this.shapes(pad, a)) {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(a.roll);
      ctx.scale(scale, scale);
      const alpha = ctx.globalAlpha;
      ctx.beginPath();
      if (s.bar) ctx.roundRect(-s.rx, -s.ry, 2 * s.rx, 2 * s.ry, s.ry);
      else ctx.ellipse(0, 0, s.rx, s.ry, 0, 0, 2 * Math.PI);
      ctx.fillStyle = flash ? '#fff' : color;
      ctx.globalAlpha = alpha * (flash ? 0.95 : clamp(resting + 0.32 * level + 0.4 * glow + 0.3 * h, 0, 0.92));
      ctx.fill();
      ctx.globalAlpha = alpha * (0.75 + 0.25 * Math.max(level, glow));
      ctx.strokeStyle = color;
      ctx.lineWidth = a.fw * (0.012 + 0.012 * level);
      ctx.stroke();
      ctx.globalAlpha = alpha * (0.85 * (1 - h) + 0.15);
      const size = pad === 'snare' ? s.ry * 0.78 : pad === 'kick' ? 0.085 * a.fw : 0.075 * a.fw;
      if (h > 0.02 && pad === 'kick') {
        // A drawn mouth that pops open
        ctx.globalAlpha = alpha * h;
        const open = popOpen(u * 2);
        mouthShape(ctx, 0.1 * a.fw, 0.012 * a.fw + 0.1 * a.fw * open);
      } else if (h > 0.02 && pad === 'snare') {
        ctx.globalAlpha = alpha * h;
        const up = popOpen(u * 2 - 1);
        ctx.strokeStyle = PAPER;
        ctx.lineWidth = 0.032 * a.fw;
        ctx.lineCap = 'round';
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(side * 0.08 * a.fw, (0.045 - 0.075 * up) * a.fw);
          ctx.quadraticCurveTo(side * 0.18 * a.fw, (0.0 - 0.13 * up) * a.fw, side * 0.27 * a.fw, (0.05 - 0.06 * up) * a.fw);
          ctx.stroke();
        }
      } else ICON[rim ? 'rim' : pad === 'left' || pad === 'right' ? 'hat' : pad](ctx, size, clamp(glow * 1.4), recent && p.drum === 'openhat');
      if (this.keysShown) this.key(pad, s, alpha);
      ctx.restore();
    }
  }

  // The key that plays a pad, small, on its lower edge
  key(pad, s, alpha) {
    const {ctx} = this, f = this.at.fw, r = 0.034 * f;
    const label = {kick: 'F L', snare: 'J', left: 'G', right: 'H', clap: 'K'}[pad], half = label.length > 1 ? r * 1.7 : r;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    ctx.roundRect(-half, s.ry - r, 2 * half, 2 * r, r);
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.font = `800 ${r * 1.35}px ui-rounded, "Arial Rounded MT Bold", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, s.ry + r * 0.08);
  }

  effects(now, dt) {
    const {ctx} = this, f = this.at?.fw ?? 200;
    this.rings = this.rings.filter(r => now - r.t < RING_MS);
    for (const r of this.rings) {
      const u = (now - r.t) / RING_MS, out = 1 - (1 - u) ** 3, grow = 0.34 * f * out;
      ctx.globalAlpha = (1 - u) ** 1.5;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = f * 0.05 * (1 - u) + 1;
      ctx.beginPath();
      if (r.pad === 'snare') ctx.roundRect(r.x - r.rx - grow, r.y - r.ry - grow, 2 * (r.rx + grow), 2 * (r.ry + grow), r.ry + grow);
      else ctx.ellipse(r.x, r.y, r.rx + grow, r.ry + grow, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    this.bits = this.bits.filter(b => now - b.t < b.life);
    for (const b of this.bits) {
      const u = (now - b.t) / b.life, size = b.size * f * (1 - u * u);
      b.dy += GRAVITY * dt;
      b.x += b.dx * f * dt;
      b.y += b.dy * f * dt;
      b.turn += 5 * dt;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.turn);
      ctx.globalAlpha = 1;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.roundRect(-size, -size, 2 * size, 2 * size, size * 0.45);
      ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // The bar: sixteen lights and the playhead, while the bed plays
  lights({position, lit, streak, level, t}) {
    this.shown = (this.shown ?? 0) + ((position === null ? 0 : 0.35 + 0.65 * level) - (this.shown ?? 0)) * 0.12;
    if (this.shown < 0.02) return;
    const {ctx, w, h} = this, gap = Math.min(w * 0.05, 62), r = gap * 0.27, y = h - 8 - Math.max(34, r * 2.6), head = position === null ? -1 : Math.floor(position);
    for (let i = 0; i < STEPS; i++) {
      const x = w / 2 + (i - 7.5) * gap, on = clamp(1 - (t - lit[i]) / 2.5) > 0 && t - lit[i] < 2.4, at = i === head, beat = i % 4 === 0;
      const size = r * (at ? 1.3 : 1) * (beat ? 1.12 : 0.9), fresh = on ? clamp(1 - (t - lit[i]) / 0.18) : 0;
      ctx.globalAlpha = this.shown * (on || at ? 1 : 0.5);
      ctx.fillStyle = on ? streak ? GOLD : '#ffffff' : streak ? '#7a5a1c' : '#5a4a6b';
      ctx.beginPath();
      ctx.arc(x, y, size * (1 + 0.7 * fresh), 0, 2 * Math.PI);
      ctx.fill();
      if (at) {
        ctx.strokeStyle = streak ? GOLD : COLOR.kick;
        ctx.lineWidth = r * 0.36;
        ctx.beginPath();
        ctx.arc(x, y, size + r * 0.55, 0, 2 * Math.PI);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Without a camera: a plain face for the pads to sit on
  drawFace() {
    const {ctx, at: a, scores: s} = this, f = a.fw, cx = (a.left.x + a.right.x) / 2, dark = '#2a1836';
    if (!s) return;
    const wide = 0.52 * f, top = a.left.y - 0.55 * f, low = a.left.y + 0.8 * f + 0.06 * f * s.jawOpen;
    ctx.fillStyle = '#e8a87c';
    ctx.beginPath();
    ctx.roundRect(cx - wide, top, 2 * wide, low - top, [wide * 0.9, wide * 0.9, wide * 0.85, wide * 0.85]);
    ctx.fill();
    for (const [p, blink] of [[a.left, s.eyeBlinkLeft], [a.right, s.eyeBlinkRight]]) {
      ctx.fillStyle = '#c98a68';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 0.095 * f, 0.075 * f * (1 - blink) + 0.006 * f, 0, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 0.045 * f, 0.05 * f * (1 - blink) + 0.006 * f, 0, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.strokeStyle = dark;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.035 * f;
    for (const p of [a.left, a.right]) {
      const y = a.snare.y + 0.11 * f;
      ctx.beginPath();
      ctx.moveTo(p.x - 0.1 * f, y + 0.02 * f);
      ctx.quadraticCurveTo(p.x, y - 0.03 * f, p.x + 0.1 * f, y + 0.02 * f);
      ctx.stroke();
    }
    ctx.lineWidth = 0.02 * f;
    ctx.beginPath();
    ctx.moveTo(cx, a.left.y + 0.1 * f);
    ctx.lineTo(cx + (a.kick.x - cx) * 0.6 - 0.035 * f, a.left.y + 0.27 * f);
    ctx.lineTo(cx + 0.03 * f, a.left.y + 0.27 * f);
    ctx.stroke();
    const m = a.kick, mw = a.mw * 0.5, open = 0.018 * f + a.mh * 0.55, smile = 0.13 * f * s.mouthSmileLeft;
    ctx.fillStyle = '#7b1f35';
    ctx.beginPath();
    ctx.moveTo(m.x - mw, m.y - smile * 0.5);
    ctx.quadraticCurveTo(m.x, m.y - open + smile * 0.6, m.x + mw, m.y - smile * 0.5);
    ctx.quadraticCurveTo(m.x, m.y + open * 1.6 + smile * 1.6, m.x - mw, m.y - smile * 0.5);
    ctx.fill();
  }
}

// The hint's halves: there for u in 0..1, eased in and out; the gesture itself is quick and held
function pulse(u) { return u < 0 || u > 1 ? 0 : ease(u / 0.15) * ease((1 - u) / 0.15); }
function popOpen(u) {
  if (u < 0 || u > 1) return 0;
  const v = (u * 2) % 1;         // twice
  return ease((v - 0.25) / 0.1) * (1 - ease((v - 0.65) / 0.15));
}

function mouthShape(ctx, rx, ry) {
  ctx.fillStyle = INK;
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = rx * 0.28;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, 2 * Math.PI);
  ctx.fill();
  ctx.stroke();
}

// Icons, drawn around (0, 0), about s in radius. hit 0..1: just struck
const line = (ctx, w) => { ctx.strokeStyle = PAPER; ctx.fillStyle = PAPER; ctx.lineWidth = w; ctx.lineCap = ctx.lineJoin = 'round'; };
const ICON = {
  // A bass drum from the front, its beater's mark in the middle
  kick(ctx, s, hit) {
    line(ctx, s * 0.2);
    ctx.beginPath(); ctx.arc(0, 0, s, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, s * (0.34 + 0.25 * hit), 0, 2 * Math.PI); ctx.fill();
    for (const x of [-1, 1]) { ctx.beginPath(); ctx.moveTo(x * s * 0.75, s * 0.75); ctx.lineTo(x * s * 1.1, s * 1.2); ctx.stroke(); }
  },
  // A snare from the side, two sticks over it
  snare(ctx, s, hit) {
    line(ctx, s * 0.19);
    ctx.beginPath(); ctx.ellipse(0, -s * 0.1, s, s * 0.32, 0, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-s, -s * 0.1); ctx.lineTo(-s, s * 0.55); ctx.quadraticCurveTo(0, s * 1.15, s, s * 0.55); ctx.lineTo(s, -s * 0.1); ctx.stroke();
    const up = s * 0.75 * (1 - hit);
    for (const x of [-1, 1]) { ctx.beginPath(); ctx.moveTo(x * s * 0.15, -s * 0.12); ctx.lineTo(x * s * 1.5, -s * 0.25 - up); ctx.stroke(); }
  },
  // Two cymbals on a stand; apart when open
  hat(ctx, s, hit, open) {
    line(ctx, s * 0.19);
    const gap = s * (open ? 0.42 : 0.24 * (1 - hit) + 0.12);
    ctx.beginPath(); ctx.moveTo(0, -s * 0.95); ctx.lineTo(0, -gap); ctx.moveTo(0, gap); ctx.lineTo(0, s * 1.05); ctx.stroke();
    for (const y of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(-s * 1.1, y * gap * 0.7); ctx.quadraticCurveTo(0, y * (gap + s * 0.55), s * 1.1, y * gap * 0.7); ctx.closePath(); ctx.fill();
    }
  },
  // Two hands meeting: palm, three fingers and a thumb each; the smack above
  clap(ctx, s, hit) {
    line(ctx, s * 0.17);
    for (const x of [-1, 1]) {
      ctx.save();
      ctx.scale(x * 1.15, 1.15);
      ctx.translate(s * (0.04 + 0.2 * (1 - hit)), s * 0.3);
      ctx.rotate(0.3);
      ctx.beginPath(); ctx.roundRect(0, -s * 0.15, s * 0.66, s * 0.72, s * 0.24); ctx.fill();
      for (const [k, up] of [[0, 0.72], [1, 0.8], [2, 0.66]]) { ctx.beginPath(); ctx.roundRect(s * 0.23 * k, -s * up, s * 0.19, s * 0.85, s * 0.1); ctx.fill(); }
      ctx.lineWidth = s * 0.19;
      ctx.beginPath(); ctx.moveTo(s * 0.5, s * 0.3); ctx.lineTo(s * 0.88, -s * 0.12); ctx.stroke();
      ctx.restore();
    }
    for (const a of [-0.45, 0, 0.45]) { ctx.beginPath(); ctx.moveTo(Math.sin(a) * s * 1.02, -Math.cos(a) * s * 1.02); ctx.lineTo(Math.sin(a) * s * 1.32, -Math.cos(a) * s * 1.32); ctx.stroke(); }
  },
  // A stick laid over the rim
  rim(ctx, s, hit) {
    line(ctx, s * 0.2);
    ctx.beginPath(); ctx.ellipse(0, s * 0.3, s * 1.05, s * 0.5, 0, 0, 2 * Math.PI); ctx.stroke();
    ctx.lineWidth = s * 0.26;
    ctx.beginPath(); ctx.moveTo(-s * 0.7, s * 0.3); ctx.lineTo(s * 1.2, -s * (0.35 + 0.6 * (1 - hit))); ctx.stroke();
  },
};
