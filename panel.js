// Metrics panel: waveform, spectrum, latency strip, beat clock
// (panel-clock.js) and, with blinks on, the eyes; then video with overlay,
// big numbers, metrics table and event log. Plain DOM plus canvases, all drawn in one
// requestAnimationFrame loop.
//
// Works with any engine that dispatches `bpm`, `beat` and `face` events,
// returns a snapshot from metrics(), and exposes its Metrics store as
// `perf` (the panel reports its own render_ms there).

import {METRICS, checkBudgets} from './metrics.js';
import {ClockZone} from './panel-clock.js';

const TEXT_MS = 250;
const STRIP_S = 60;
const LOG_HISTORY = 500;
const SPECTRUM_BPM = [42, 240];
const STRIP_METRICS = [['frame_task_ms', 'p95', 'FRAME'], ['capture_to_bpm_ms', 'p95', 'BPM'], ['beat_latency_ms', 'p95', 'BEAT']];
const DASHES = [[], [4, 3], [1, 2]];
const SNR_RELIABLE_DB = 3;
const EYES_S = 6;
const EYES_MAX = 1.3;
const CLOSE_LEVEL = 0.8;

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

// Change the DOM only when the text differs
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function fmt(v) {
  if (v === undefined || v === null || Number.isNaN(v)) return '';
  const a = Math.abs(v);
  return v.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2);
}

function budgetText(checks) {
  return Object.entries(checks || {}).map(([stat, [op, limit]]) =>
    `${stat === 'value' ? '' : stat + ' '}${op === 'in' ? `${limit[0]}–${limit[1]}` : `${op === '<=' ? '≤' : '≥'} ${limit}`}`).join(' ');
}

// Canvas CSS sizes from a ResizeObserver: reading clientWidth in the
// animation frame after a text update forces a layout of the whole panel
const sizes = new WeakMap();
const resized = new ResizeObserver(entries => {
  for (const e of entries) sizes.set(e.target, [e.contentRect.width, e.contentRect.height]);
});

// Resize a canvas to its CSS box at devicePixelRatio; returns its 2D context
export function fit(canvas) {
  const dpr = devicePixelRatio || 1;
  let size = sizes.get(canvas);
  if (!size) {
    sizes.set(canvas, size = [canvas.clientWidth, canvas.clientHeight]);
    resized.observe(canvas);
  }
  const w = Math.round(size[0] * dpr), h = Math.round(size[1] * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

export class Panel {
  // flags: shown in the header where they differ from `defaults`; truth:
  // () => true beat times, for fixtures (hidden on a live camera)
  constructor(container, engine, {video, budgets = {}, flags = {}, defaults = {}, truth, onStart, onSelfTest, legacyCanvas} = {}) {
    this.engine = engine;
    this.budgets = budgets;
    this.video = video;
    this.lastBpm = null;
    this.face = null;
    this.beats = [];
    this.predicted = [];
    this.strip = STRIP_METRICS.map(() => []);
    this.lines = [];
    this.beatCount = 0;
    this.colors();
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.colors());

    // 1. Header
    this.flags = flags;
    this.defaults = defaults;
    this.hash = '';
    this.meta = el('span', {class: 'meta'});
    this.showFlags();
    this.startButton = el('button', {id: 'start'}, 'START');
    this.selfTestButton = el('button', {id: 'selftest'}, 'SELFTEST');
    this.startButton.onclick = () => onStart?.();
    this.selfTestButton.onclick = () => onSelfTest?.();
    this.startButton.hidden = !onStart;
    this.selfTestButton.hidden = !onSelfTest;
    const head = el('header', {class: 'head box'}, el('span', {class: 'title l'}, 'CARDIACBEATS'), this.meta,
      this.startButton, this.selfTestButton);

    // 2. Video with overlay
    this.overlay = el('canvas');
    this.pulse = el('div', {class: 'pulse box'});
    const videoBox = el('div', {class: 'video box'});
    if (video) videoBox.append(video);
    if (legacyCanvas) videoBox.append(legacyCanvas);
    videoBox.append(this.overlay, this.pulse);

    // 3. Big numbers
    const big = (label) => {
      const value = el('div', {class: 'l'}, '—'), note = el('div', {}, '');
      return {box: el('div', {}, el('div', {}, label), value, note), value, note};
    };
    this.big = {bpm: big('BPM'), ibi: big('IBI BPM'), snr: big('SNR DB'), latency: big('BEAT MS')};
    const numbers = el('section', {class: 'numbers box'}, ...Object.values(this.big).map(b => b.box));

    // 4. Metrics table
    this.rows = new Map();
    const tbody = el('tbody');
    let group = null;
    for (const [name, g, label, unit] of METRICS) {
      if (g !== group) {
        group = g;
        tbody.append(el('tr', {class: 'group'}, el('th', {colspan: 6}, g)));
      }
      const cells = {p50: el('td', {class: 'p50'}), p95: el('td'), max: el('td', {class: 'max'}),
        budget: el('td', {}, budgetText(budgets[name])), bar: el('div', {style: 'width:0'})};
      const tr = el('tr', {}, el('td', {}, `${label} ${unit}`), cells.p50, cells.p95, cells.max, cells.budget,
        el('td', {class: 'bar'}, cells.bar));
      this.rows.set(name, {tr, cells});
      tbody.append(tr);
    }
    const table = el('table', {class: 'box'},
      el('thead', {}, el('tr', {}, el('th', {}, 'METRIC'), el('th', {class: 'p50'}, 'P50'), el('th', {}, 'P95'),
        el('th', {class: 'max'}, 'MAX'), el('th', {}, 'BUDGET'), el('th', {}, ''))), tbody);

    // 5-8. Plots and log
    this.wave = el('canvas', {class: 'plot wave box'});
    this.spectrum = el('canvas', {class: 'plot spectrum box'});
    this.stripCanvas = el('canvas', {class: 'plot strip box'});
    this.logEl = el('pre', {class: 'log box'});
    // 10. Eyes (A16): each eye's openness over its baseline, and the blinks
    this.eyes = [];
    this.blinks = [];
    this.eyesCanvas = engine.flags?.blink ? el('canvas', {class: 'plot eyes box'}) : null;
    // 9. Beat clock, after the latency strip; the plots come before the video
    this.clockZone = engine.clock && new ClockZone(engine, {fit, truth, log: line => this.log(line),
      onFlags: () => this.showFlags(engine.flags)});
    container.classList.add('panel');
    container.append(head, this.wave, this.spectrum, this.stripCanvas,
      ...(this.clockZone ? [this.clockZone.box] : []), ...(this.eyesCanvas ? [this.eyesCanvas] : []),
      videoBox, numbers, table, this.logEl);

    engine.addEventListener('bpm', e => { this.lastBpm = e.detail; this.dirty = true; });
    engine.addEventListener('beat', e => this.onBeat(e.detail));
    engine.addEventListener('face', e => this.onFace(e.detail));
    engine.addEventListener('eyes', e => this.onEyes(e.detail));
    engine.addEventListener('blink', e => this.onBlink(e.detail));
    this.textTimer = setInterval(() => this.updateText(), TEXT_MS);
    this.minuteTimer = setInterval(() => { this.log(`${this.beatCount} beats in the last minute`); this.beatCount = 0; }, 60000);
    const frame = () => {
      this.raf = requestAnimationFrame(frame);
      const t = performance.now();
      this.draw();
      this.engine.perf?.add('render_ms', performance.now() - t);
    };
    this.raf = requestAnimationFrame(frame);
  }

  colors() {
    const s = getComputedStyle(document.documentElement);
    this.fg = s.getPropertyValue('--fg').trim() || '#000';
    this.bg = s.getPropertyValue('--bg').trim() || '#fff';
    this.dirty = true;
  }

  // Header: flags that differ from the defaults, then the commit
  showFlags(flags = this.flags) {
    this.flags = flags;
    const shown = Object.entries(flags).filter(([k, v]) => v !== this.defaults[k]);
    setText(this.meta, [...shown.map(([k, v]) => `${k === 'trackDelayMs' ? 'trackdelay' : k}=${v}`), this.hash].join(' ').trim());
  }

  setHash(hash) {
    this.hash = hash;
    this.showFlags();
  }

  log(line) {
    const t = (performance.now() / 1000).toFixed(1).padStart(7);
    this.lines.push(`${t}  ${line}`);
    if (this.lines.length > LOG_HISTORY) this.lines.shift();
    this.logEl.textContent = this.lines.join('\n');
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  // A header button that copies text to the clipboard
  offer(label, text) {
    this.offerButton?.remove();
    this.offerButton = el('button', {}, label);
    this.offerButton.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        this.log(`${label} copied`);
      } catch {
        open(URL.createObjectURL(new Blob([text], {type: 'application/json'})));
      }
    };
    this.selfTestButton.after(this.offerButton);
  }

  onBeat(d) {
    this.beats.push(d.tPeak);
    if (d.tNextPredicted) this.predicted.push(d.tNextPredicted);
    this.beatCount++;
    this.pulse.classList.add('over');
    setTimeout(() => this.pulse.classList.remove('over'), 100);
    this.dirty = true;
  }

  onFace(d) {
    if (d.found !== !!this.face) this.log(d.found ? 'face found' : 'face lost');
    this.face = d.found ? d : null;
    this.dirty = true;
  }

  onEyes(d) {
    const s = d.state;
    this.eyes.push(d.found ? [d.tCapture, s.left.n, s.right.n] : [d.tCapture, null, null]);
    this.eyesDirty = true;
  }

  onBlink(d) {
    this.blinks.push(d);
    if (d.type === 'close') this.log(`${d.eyes === 'both' ? 'blink' : `wink ${d.eyes}`} ${Math.round(d.tEmit - d.t)} ms after capture`);
    this.eyesDirty = true;
  }

  updateText() {
    const t = performance.now();
    const snap = this.engine.metrics();
    const failing = new Set(checkBudgets(snap, this.budgets).filter(r => !r.pass).map(r => `${r.metric}.${r.stat}`));
    for (const [name, {tr, cells}] of this.rows) {
      const s = snap[name];
      if (tr.hidden !== !s) tr.hidden = !s;
      if (!s) continue;
      const gauge = 'value' in s;
      setText(cells.p50, gauge ? '' : fmt(s.p50));
      setText(cells.p95, gauge ? fmt(s.value) : fmt(s.p95));
      setText(cells.max, gauge ? '' : fmt(s.max));
      cells.p95.classList.toggle('over', failing.has(`${name}.p95`) || failing.has(`${name}.value`));
      cells.max.classList.toggle('over', failing.has(`${name}.max`));
      const [stat, [op, limit]] = Object.entries(this.budgets[name] || {})[0] || [null, []];
      const v = s[stat];
      const ratio = op === '<=' ? v / limit : op === '>=' ? limit / v : op === 'in' ? (v < limit[0] || v > limit[1] ? 1.01 : 0.5) : 0;
      const width = `${Math.round(Math.min(100, Math.max(0, 100 * (ratio || 0))))}%`;
      if (cells.bar.style.width !== width) cells.bar.style.width = width;
      tr.classList.toggle('over', ratio > 1);
    }

    const b = this.lastBpm;
    const noFace = !this.face || failing.has('face_age_ms.p95');
    const reliable = b && b.reliable !== false;
    setText(this.big.bpm.value, b ? b.bpm.toFixed(1) : '—');
    setText(this.big.bpm.note, noFace ? 'NO FACE' : !reliable ? 'UNRELIABLE' : snap.bpm_resolution ? `± ${fmt(snap.bpm_resolution.value / 2)}` : '');
    setText(this.big.ibi.value, b?.bpmIbi ? b.bpmIbi.toFixed(1) : '—');
    setText(this.big.ibi.note, 'FROM BEATS');
    setText(this.big.snr.value, b?.snrDb != null ? b.snrDb.toFixed(1) : '—');
    setText(this.big.snr.note, b?.snrDb != null && b.snrDb < SNR_RELIABLE_DB ? 'UNRELIABLE' : `≥ ${SNR_RELIABLE_DB}`);
    const lat = snap.beat_latency_ms;
    setText(this.big.latency.value, lat ? fmt(lat.p95) : '—');
    setText(this.big.latency.note, `P95 ${budgetText(this.budgets.beat_latency_ms).replace('p95 ', '')}`);
    this.big.latency.box.classList.toggle('over', failing.has('beat_latency_ms.p95'));

    const now = performance.now();
    STRIP_METRICS.forEach(([name, stat], i) => {
      const s = snap[name];
      this.strip[i].push([now, s ? s[stat] : null]);
      while (this.strip[i][0][0] < now - STRIP_S * 1000) this.strip[i].shift();
    });
    this.stripDirty = true;
    this.clockZone?.updateText(snap);
    this.engine.perf?.add('render_ms', performance.now() - t);
  }

  // Canvases are drawn here, in the animation frame: drawing one from the
  // text timer costs about 1 ms more in Chrome (measured on the strip)
  draw() {
    this.clockZone?.draw(this.fg);
    if (this.eyesDirty && this.eyesCanvas) {
      this.eyesDirty = false;
      this.drawEyes();
    }
    if (this.stripDirty) {
      this.stripDirty = false;
      this.drawStrip(performance.now());
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.drawOverlay();
    this.drawWave();
    this.drawSpectrum();
  }

  drawOverlay() {
    const ctx = fit(this.overlay);
    const v = this.video;
    if (!this.face || !v?.videoWidth) return;
    const sx = this.overlay.width / v.videoWidth, sy = this.overlay.height / v.videoHeight;
    for (const [r, w] of [[this.face.box, 2], ...(this.face.rois || [this.face.roi]).map(r => [r, 1])]) {
      if (!r) continue;
      for (const [color, lw] of [[this.bg, w + 2], [this.fg, w]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = lw * devicePixelRatio;
        ctx.strokeRect(r.x * sx, r.y * sy, r.width * sx, r.height * sy);
      }
    }
  }

  drawWave() {
    const ctx = fit(this.wave);
    const w = this.wave.width, h = this.wave.height, dpr = devicePixelRatio;
    const wave = this.lastBpm?.wave;
    if (!wave || !wave.y.length) return;
    const {t0, t1, y} = wave;
    let lo = Infinity, hi = -Infinity;
    for (const v of y) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const plotH = h * 0.75, pad = 4 * dpr;
    ctx.strokeStyle = this.fg;
    ctx.lineWidth = dpr;
    ctx.beginPath();
    y.forEach((v, i) => {
      const x = i / (y.length - 1) * w, yy = pad + (hi - v) / (hi - lo || 1) * (plotH - 2 * pad);
      i ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy);
    });
    ctx.stroke();
    const xOf = t => (t - t0) / (t1 - t0) * w;
    this.beats = this.beats.filter(t => t > t0 - 1000);
    this.predicted = this.predicted.filter(t => t > t0 - 1000);
    ctx.fillStyle = this.fg;
    for (const t of this.beats) if (t >= t0) ctx.fillRect(Math.round(xOf(t)), 0, dpr, plotH);
    ctx.fillRect(0, plotH, w, dpr);
    for (const t of this.predicted) if (t >= t0 && t <= t1) ctx.fillRect(Math.round(xOf(t)), plotH, dpr, h - plotH);
  }

  drawSpectrum() {
    const ctx = fit(this.spectrum);
    const w = this.spectrum.width, h = this.spectrum.height, dpr = devicePixelRatio;
    const s = this.lastBpm?.spectrum;
    const [lo, hi] = SPECTRUM_BPM;
    const xOf = bpm => (bpm - lo) / (hi - lo) * w;
    ctx.fillStyle = this.fg;
    ctx.font = `${12 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
    for (const bpm of [60, 120, 180]) {
      ctx.fillRect(Math.round(xOf(bpm)), h - 4 * dpr, dpr, 4 * dpr);
      ctx.fillText(String(bpm), xOf(bpm) + 3 * dpr, h - 4 * dpr);
    }
    if (!s || !s.power.length) return;
    let max = 0;
    for (const p of s.power) if (p > max) max = p;
    const plotH = h - 18 * dpr;
    ctx.strokeStyle = this.fg;
    ctx.lineWidth = dpr;
    ctx.beginPath();
    s.power.forEach((p, i) => {
      const x = xOf(s.bpm[i]), y = plotH - p / (max || 1) * (plotH - 2 * dpr);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
    if (s.peakBpm) ctx.fillRect(Math.round(xOf(s.peakBpm)) - dpr, 0, 2 * dpr, plotH);
  }

  // The last 6 s: left eye solid, right dashed, 0 to 1.3 baselines with a
  // rule at the close level; a full-height bar at each close, a short one
  // at each open
  drawEyes() {
    const ctx = fit(this.eyesCanvas);
    const w = this.eyesCanvas.width, h = this.eyesCanvas.height, dpr = devicePixelRatio;
    const labelW = 48 * dpr;
    const now = performance.now(), t0 = now - EYES_S * 1000;
    while (this.eyes.length && this.eyes[0][0] < t0) this.eyes.shift();
    while (this.blinks.length && this.blinks[0].t < t0) this.blinks.shift();
    const xOf = t => (t - t0) / (EYES_S * 1000) * (w - labelW);
    const yOf = n => h - 2 * dpr - Math.min(n, EYES_MAX) / EYES_MAX * (h - 4 * dpr);
    ctx.fillStyle = ctx.strokeStyle = this.fg;
    ctx.font = `${12 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
    ctx.fillRect(0, Math.round(yOf(CLOSE_LEVEL)), w - labelW, dpr);
    [1, 2].forEach((j, i) => {
      ctx.setLineDash(DASHES[i].map(d => d * dpr));
      ctx.lineWidth = dpr;
      ctx.beginPath();
      let pen = false;
      for (const p of this.eyes) {
        if (p[j] === null) { pen = false; continue; }
        pen ? ctx.lineTo(xOf(p[0]), yOf(p[j])) : ctx.moveTo(xOf(p[0]), yOf(p[j]));
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const last = this.eyes.at(-1);
      if (last?.[j] != null) ctx.fillText(j === 1 ? 'LEFT' : 'RIGHT', w - labelW + 4 * dpr, yOf(last[j]) + 4 * dpr);
    });
    for (const b of this.blinks) {
      const x = Math.round(xOf(b.t));
      if (b.type === 'close') ctx.fillRect(x, 0, 2 * dpr, h);
      else ctx.fillRect(x, h - 12 * dpr, 2 * dpr, 12 * dpr);
      if (b.type === 'close' && b.eyes !== 'both') ctx.fillText(b.eyes === 'left' ? 'L' : 'R', x + 4 * dpr, 12 * dpr);
    }
  }

  // Log-scale ms axis, 0.1 to 1000 ms, with a rule at each budget
  drawStrip(now) {
    const ctx = fit(this.stripCanvas);
    const w = this.stripCanvas.width, h = this.stripCanvas.height, dpr = devicePixelRatio;
    const labelW = 48 * dpr;
    const yOf = ms => h - (Math.log10(Math.max(ms, 0.1)) + 1) / 4 * (h - 4 * dpr) - 2 * dpr;
    const xOf = t => (1 - (now - t) / (STRIP_S * 1000)) * (w - labelW);
    ctx.fillStyle = ctx.strokeStyle = this.fg;
    ctx.font = `${12 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
    STRIP_METRICS.forEach(([name, stat, label], i) => {
      const limit = this.budgets[name]?.[stat]?.[1];
      if (limit) ctx.fillRect(0, Math.round(yOf(limit)), w - labelW, dpr);
      const pts = this.strip[i].filter(([, v]) => v !== null && v !== undefined);
      ctx.setLineDash(DASHES[i].map(d => d * dpr));
      ctx.lineWidth = dpr;
      ctx.beginPath();
      pts.forEach(([t, v], j) => j ? ctx.lineTo(xOf(t), yOf(v)) : ctx.moveTo(xOf(t), yOf(v)));
      ctx.stroke();
      ctx.setLineDash([]);
      if (pts.length) ctx.fillText(label, w - labelW + 4 * dpr, yOf(pts.at(-1)[1]) + 4 * dpr);
    });
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearInterval(this.textTimer);
    clearInterval(this.minuteTimer);
  }
}
