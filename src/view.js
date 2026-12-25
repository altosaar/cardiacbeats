// The page: the camera with its sprites, and the pulse map; behind the
// question mark, the readout table, timeline strip and log. Draws only;
// main.js decides what to show.
//
// SPDX-License-Identifier: GPL-3.0-only

import {Sprites, GRID} from './sprites.js';

const FG = '#fff';
const MOUTH_FLASH_MS = 180;      // the mouth's outline is filled this long as it opens
const PAST_MS = 8000;
const AHEAD_MS = 600;
const LABEL_W = 64;
const LOG_LINES = 50;

const $ = id => document.getElementById(id);

// Backing store at device pixels; returns the context scaled to CSS pixels
function fit(canvas) {
  const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return {ctx, w: r.width, h: r.height};
}

export class View {
  constructor() {
    this.video = $('video');
    this.startButton = $('start');
    this.tapButton = $('tap');
    this.resetTapsButton = $('reset-taps');
    this.saveButton = $('save');
    this.readoutEl = $('readout');
    this.resetSyncButton = $('reset-sync');
    this.mapCtx = $('map').getContext('2d');
    this.overlay = $('overlay');
    this.strip = $('strip');
    this.logEl = $('log');
    this.lines = [];
    this.rows = new Map();
    this.sprites = new Sprites();
    this.frame = {w: 4, h: 3};   // the camera's shape
    this.anchors = null;         // where the eyes, brows and mouth are, in grid cells
    this.handsAt = [];           // where the hands are
    this.fingersAt = null;       // the palm of the hand with its fingers widest
    this.mouthOpen = 0;
    this.mouthSince = -Infinity; // when the mouth last opened
    const help = $('help'), info = $('info');
    const show = open => {
      info.hidden = !open;
      help.textContent = open ? '×' : '?';
      help.setAttribute('aria-expanded', open);
    };
    help.addEventListener('click', () => show(info.hidden));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') show(false);
      if (e.key === '?') show(info.hidden);
    });
    this.info = info;
  }

  // The line in the camera's corner; null takes it away
  wait(text) {
    const el = this.waitEl ??= $('wait');
    el.hidden = text === null;
    if (text !== null && el.textContent !== text) el.textContent = text;
  }

  // Whether the readout, timeline and log are in sight
  get infoOpen() { return !this.info.hidden; }

  log(message) {
    this.lines.push(message);
    if (this.lines.length > LOG_LINES) this.lines.shift();
    this.logEl.textContent = this.lines.join('\n');
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  // rows: [[label, text], ...]; elements are kept, only text changes
  readout(rows) {
    for (const [label, text] of rows) {
      let dd = this.rows.get(label);
      if (!dd) {
        const dt = document.createElement('dt');
        dt.textContent = label;
        dd = document.createElement('dd');
        this.readoutEl.append(dt, dd);
        this.rows.set(label, dd);
      }
      if (dd.textContent !== text) dd.textContent = text;
    }
  }

  // A point of the camera's picture (normalized) in grid cells, mirrored
  // as the video is, and cut as object-fit: cover cuts it
  cell({x, y}) {
    const {w, h} = this.frame, s = Math.max(GRID.w / w, GRID.h / h);
    return {x: GRID.w - 1 - ((GRID.w - w * s) / 2 + x * w * s), y: (GRID.h - h * s) / 2 + y * h * s};
  }

  // Per face frame: the face worker's points {eyes: {left, right}, brows:
  // {left, right}, mouth: {x, y, w, h}} (normalized; sides are the person's
  // own) or null, the frame's size, and how open the mouth is, 0..1
  face(points, frame, mouthOpen, now) {
    if (frame) this.frame = frame;
    if (mouthOpen > 0.15 && this.mouthOpen <= 0.15) this.mouthSince = now;
    this.mouthOpen = mouthOpen;
    const s = Math.max(GRID.w / this.frame.w, GRID.h / this.frame.h);
    this.anchors = points && {
      eyes: {left: this.cell(points.eyes.left), right: this.cell(points.eyes.right)},
      brows: {left: this.cell(points.brows.left), right: this.cell(points.brows.right)},
      mouth: {...this.cell(points.mouth), rx: Math.max(2, points.mouth.w * this.frame.w * s / 2), ry: Math.max(1, points.mouth.h * this.frame.h * s / 2 + 1)},
    };
  }

  // The pose worker's hands, [{x, y} | null, ...] (normalized), or null
  hands(hands) {
    this.handsAt = (hands ?? []).filter(Boolean).map(p => this.cell(p));
  }

  // The hand worker's palm (normalized) of the hand with its fingers widest, or null
  fingers(at) {
    this.fingersAt = at && this.cell(at);
  }

  // Something happened: its sprites, where it happened. kind: 'tear'
  // (which: 'left', 'right' or 'both'), 'browUp', 'frown', 'near',
  // 'raised', 'spread', 'lean', 'motion', 'still'
  react(kind, now, which = 'both') {
    const add = (k, p) => this.sprites.add(k, p.x, p.y, now), a = this.anchors;
    const sides = which === 'both' ? ['left', 'right'] : [which];
    if (kind === 'tear' && a) sides.forEach(side => add('tear', a.eyes[side]));
    else if ((kind === 'browUp' || kind === 'frown') && a) sides.forEach(side => add(kind, a.brows[side]));
    else if (kind === 'near' || kind === 'raised') this.handsAt.forEach(p => add(kind, p));
    else if (kind === 'spread' && this.fingersAt) ['spreadLeft', 'spreadRight'].forEach(k => add(k, this.fingersAt));
    else if (kind === 'lean') [[2, 2], [GRID.w - 3, 2], [2, GRID.h - 3], [GRID.w - 3, GRID.h - 3]].forEach(([x, y], i) => add(`corner${'ABCD'[i]}`, {x, y}));
    else if (kind === 'motion') for (let i = 0; i < 10; i++) add('speck', {x: GRID.w * Math.random(), y: GRID.h * Math.random()});
    else if (kind === 'still') for (let i = 0; i < 12; i++) add('mote', {x: GRID.w * (i + Math.random()) / 12, y: GRID.h - 4 - 20 * Math.random()});
  }

  // A pinch at {x, y} (normalized): a pop with its count n, larger when it
  // set the kicks' offset
  pinch(point, n, set, now) {
    const p = this.cell(point);
    this.sprites.add(set ? 'popSet' : 'pop', p.x, p.y, now, n);
  }

  // Per display frame: the sprites over the camera
  draw(now) {
    const m = this.anchors?.mouth;
    this.sprites.draw(this.overlay.getContext('2d'), now, m && {...m, open: this.mouthOpen,
      flash: Math.max(0, 1 - (now - this.mouthSince) / MOUTH_FLASH_MS)});
  }

  // The pulse map: RGBA bytes for its canvas (pulsemap.js)
  map(rgba) {
    this.mapCtx.putImageData(new ImageData(rgba, this.mapCtx.canvas.width), 0, 0);
  }

  // Timeline, now at the right minus AHEAD_MS. Waves: [[t, y], ...];
  // marks: arrays of times
  timeline(now, {model = [], stream = [], kicks = [], taps = [], modelPeaks = [], streamBeats = []}) {
    const {ctx, w, h} = fit(this.strip);
    ctx.clearRect(0, 0, w, h);
    const labels = ['WINDOW', 'STREAM', 'KICK', 'TAP'];
    ctx.fillStyle = ctx.strokeStyle = FG;
    ctx.font = getComputedStyle(this.strip).font;
    ctx.textBaseline = 'middle';
    const rowH = h / 4, x0 = Math.max(LABEL_W, 16 + Math.max(...labels.map(l => ctx.measureText(l).width)));
    const x = t => x0 + (t - (now - PAST_MS)) / (PAST_MS + AHEAD_MS) * (w - x0);
    labels.forEach((label, i) => ctx.fillText(label, 8, (i + 0.5) * rowH));
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) { ctx.moveTo(0, i * rowH); ctx.lineTo(w, i * rowH); }
    ctx.moveTo(x0, 0); ctx.lineTo(x0, h);
    ctx.stroke();

    const wave = (points, row, marks) => {
      const vis = points.filter(([t]) => t >= now - PAST_MS);
      if (vis.length < 2) return;
      const peak = Math.max(...vis.map(([, y]) => Math.abs(y))) || 1;
      const mid = (row + 0.5) * rowH, amp = 0.4 * rowH / peak;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      vis.forEach(([t, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x(t), mid - y * amp));
      ctx.stroke();
      for (const t of marks) if (t >= now - PAST_MS) ctx.fillRect(x(t) - 3, row * rowH + 4, 6, 6);
    };
    wave(model, 0, modelPeaks);
    wave(stream, 1, streamBeats);
    const ticks = (times, row) => {
      for (const t of times) {
        if (t < now - PAST_MS) continue;
        ctx.fillRect(x(t) - 2, row * rowH + 6, 4, rowH - 12);
      }
    };
    ticks(kicks, 2);
    ticks(taps, 3);
    // Now
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(x(now), 0); ctx.lineTo(x(now), h);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
