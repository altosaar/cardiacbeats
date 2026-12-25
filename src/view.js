// The page: the camera with the face box, and the pulse map; behind the
// question mark, the readout table, timeline strip and log. Draws only;
// main.js decides what to show.
//
// SPDX-License-Identifier: GPL-3.0-only

const FG = '#fff';
const PINCH_MS = 150;            // a pinch's mark stays this long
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
    this.pinched = null;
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

  // A pinch seen at {x, y} (normalized to the frame): marked for a moment,
  // filled when it set the kicks' offset
  pinch(point, set) {
    this.pinched = {...point, set, until: performance.now() + PINCH_MS};
  }

  // ME-rPPG's face box over the video, and a square on a pinch
  face({box}) {
    const {ctx, w, h} = fit(this.overlay);
    ctx.clearRect(0, 0, w, h);
    if (!box) return;
    // object-fit: cover
    const s = Math.max(w / box.frameW, h / box.frameH);
    const ox = (w - box.frameW * s) / 2, oy = (h - box.frameH * s) / 2;
    ctx.strokeStyle = ctx.fillStyle = FG;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox + box.x * s, oy + box.y * s, box.w * s, box.h * s);
    const p = this.pinched;
    if (p && performance.now() < p.until) {
      ctx[p.set ? 'fillRect' : 'strokeRect'](ox + p.x * box.frameW * s - 12, oy + p.y * box.frameH * s - 12, 24, 24);
    }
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
