// Panel zone 9, BEAT CLOCK (v2.1): clock tabs, status line, the rate
// belief, 60 s of tracking, the phase strip and the Track Delay control,
// set by slider or by tapping along with the pulse.
//
// Needs an engine that dispatches `bpm`, `beat`, `tick` and `clock` (an
// accepted measurement, with the belief before and after) events, exposes
// `clock` (beatclock.js), `flags`, `reliable` and setFlags(). truth, when
// given, returns true beat times (fixtures and the prototype only).

const MODES = ['raw', 'hold', 'ema', 'kalman'];
const ABOUT = {
  raw: 'RELIABLE PEAKS AS MEASURED; SILENT WHEN THE SIGNAL IS NOT',
  hold: 'LAST IBI SETS THE RATE; EACH PEAK SNAPS THE PHASE',
  ema: 'FIXED GAINS: RATE 0.3, PHASE 0.5 PER BEAT; SPECTRAL 0.15 PER S',
  kalman: 'GAINS FOLLOW THE COVARIANCE; σ GROWS WHILE COASTING',
};
const TRACK_S = 60;
const PHASE_S = 6;
const NOW_AT = 0.78;
const PRIOR_MS = 500;
const BELIEF_BPM = 100;
const BELIEF_STEP = 20;
export const TRACK_DELAY_RANGE = [-300, 300];
export const TRACK_DELAY_KEY = 'cardiacbeats.trackDelayMs';
const TAPS_NEEDED = 4;
const TAPS_KEPT = 8;
const TAP_ROUND_MS = 10000;   // a longer pause starts a new round of taps
const TAP_WAIT_MS = 700;      // a raw tick (the peak itself) arrives this late

// Tap calibration, as rhythm games set their audio offset: each tap minus
// the nearest tick (within 40 % of the beat interval), and the median of
// the last eight. taps and ticks are times in ms; returns {delayMs, n}
// (delayMs null under four matched taps).
export function tapDelay(taps, ticks) {
  const offsets = [];
  for (const t of taps.slice(-TAPS_KEPT)) {
    let i = ticks.findIndex(k => k > t);
    if (i < 0) i = ticks.length;
    const before = ticks[i - 1], after = ticks[i];
    const near = after === undefined || (before !== undefined && t - before <= after - t) ? before : after;
    const ibi = before !== undefined && after !== undefined ? after - before : ticks.length > 1 ? ticks[1] - ticks[0] : NaN;
    if (near !== undefined && Math.abs(t - near) <= 0.4 * ibi) offsets.push(t - near);
  }
  offsets.sort((a, b) => a - b);
  const n = offsets.length, mid = n >> 1;
  return {n, delayMs: n < TAPS_NEEDED ? null : n % 2 ? offsets[mid] : (offsets[mid - 1] + offsets[mid]) / 2};
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export class ClockZone {
  // fit(canvas) sizes a canvas and returns its cleared context; log(line)
  // writes to the panel's log; onFlags() after a flag changes here
  constructor(engine, {fit, log, truth, onFlags}) {
    this.engine = engine;
    this.fit = fit;
    this.log = log;
    this.truth = truth;
    this.onFlags = onFlags;
    this.ticks = [];
    this.peaks = [];
    this.track = [];          // [t, mu, sigma, reliable], 4 Hz
    this.measured = [];       // accepted measurements, last 60 s
    this.last = null;         // the latest accepted measurement and when it came
    this.lo = null;           // belief window start, BPM

    // 1. Tabs and what the active clock does
    this.tabs = MODES.map(m => {
      const b = el('button', {}, m.toUpperCase());
      b.onclick = () => this.setMode(m);
      return b;
    });
    this.about = el('div', {class: 'about'});
    // 2. Status line
    this.status = el('div', {class: 'status'});
    // 3-5. Canvases
    this.belief = el('canvas', {class: 'plot belief'});
    this.tracking = el('canvas', {class: 'plot tracking'});
    this.phase = el('canvas', {class: 'plot phase'});
    // 6. Controls
    const [lo, hi] = TRACK_DELAY_RANGE;
    this.slider = el('input', {type: 'range', min: lo, max: hi, step: 1, value: engine.flags.trackDelayMs,
      'aria-label': 'Track Delay in milliseconds'});
    this.delayText = el('span', {class: 'delay'});
    this.slider.oninput = () => this.setDelay(Number(this.slider.value), false);
    this.slider.onchange = () => this.setDelay(Number(this.slider.value), true);
    const step = (label, f) => {
      const b = el('button', {}, label);
      b.onclick = () => this.setDelay(f(engine.flags.trackDelayMs), true);
      return b;
    };
    // Tap along with the pulse: the median offset from the ticks sets the delay
    this.taps = [];
    this.tapTicks = [];
    this.tapButton = el('button', {class: 'tap',
      title: 'Feel your pulse at your wrist or neck and tap on each beat. After four taps, the delay moves the sound onto your pulse.'},
      'TAP WITH YOUR PULSE');
    this.tapText = el('span', {class: 'grow'});
    this.tapButton.onpointerdown = e => this.tap(e.timeStamp);
    this.tapButton.onkeydown = e => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
        e.preventDefault();
        this.tap(e.timeStamp);
      }
    };
    this.unreliable = el('input', {type: 'checkbox'});
    this.unreliable.checked = !!engine.flags.unreliable;
    this.unreliable.onchange = () => {
      engine.setFlags({unreliable: this.unreliable.checked});
      this.onFlags?.();
    };
    this.box = el('section', {class: 'clock box'},
      el('div', {class: 'tabs'}, el('span', {class: 'name'}, 'BEAT CLOCK'), ...this.tabs),
      this.about, this.status, this.belief, this.tracking, this.phase,
      el('div', {class: 'controls'}, el('span', {class: 'grow'}, 'TRACK DELAY'),
        step('−1', v => v - 1), step('0', () => 0), step('+1', v => v + 1), this.delayText),
      el('div', {class: 'slider'}, this.slider,
        el('div', {class: 'ends'},
          el('span', {}, '← MOVE BEAT FORWARD', el('br'), '(HEART BEATS BEFORE SOUND)'),
          el('span', {}, 'MOVE BEAT BACKWARD →', el('br'), '(HEART BEATS AFTER SOUND)'))),
      el('div', {class: 'controls'}, this.tapButton, this.tapText),
      el('label', {class: 'controls'}, this.unreliable, 'ALSO USE UNRELIABLE BEATS (σ 80 MS)'));

    engine.addEventListener('tick', e => {
      this.ticks.push(e.detail);
      this.tapTicks.push(e.detail.tTick);
      while (this.tapTicks[0] < e.detail.tTick - 2 * TAP_ROUND_MS) this.tapTicks.shift();
    });
    engine.addEventListener('beat', e => this.peaks.push({t: e.detail.tPeak, reliable: e.detail.reliable}));
    engine.addEventListener('clock', e => {
      this.last = {...e.detail, at: performance.now()};
      this.measured.push(this.last);
      this.dirty = true;
    });
    this.dirty = true;
    this.showMode();
    this.showDelay();
  }

  setMode(m) {
    this.engine.setFlags({clock: m});
    this.showMode();
    this.onFlags?.();
    this.dirty = true;
  }

  showMode() {
    const m = this.engine.flags.clock;
    this.tabs.forEach((b, i) => b.setAttribute('aria-pressed', String(MODES[i] === m)));
    setText(this.about, ABOUT[m]);
  }

  // While dragging only the clock changes; on release it is logged and kept
  setDelay(ms, commit) {
    const [lo, hi] = TRACK_DELAY_RANGE;
    ms = Math.max(lo, Math.min(hi, Math.round(ms)));
    this.engine.setFlags({trackDelayMs: ms}, {log: commit});
    this.showDelay();
    if (commit) {
      this.onFlags?.();
      try { localStorage.setItem(TRACK_DELAY_KEY, String(ms)); } catch {}
    }
  }

  tap(t) {
    if (t - (this.taps.at(-1) ?? -Infinity) > TAP_ROUND_MS) this.taps = [];
    this.taps.push(t);
    setText(this.tapText, `${this.taps.length} ${this.taps.length === 1 ? 'TAP' : 'TAPS'}`);
    setTimeout(() => {
      const {delayMs, n} = tapDelay(this.taps, this.tapTicks);
      if (delayMs === null) {
        setText(this.tapText, `${n} OF ${TAPS_NEEDED} TAPS ON A BEAT`);
        return;
      }
      this.setDelay(delayMs, true);
      setText(this.tapText, `SET FROM ${n} TAPS`);
    }, TAP_WAIT_MS);
  }

  showDelay() {
    const ms = this.engine.flags.trackDelayMs;
    if (Number(this.slider.value) !== ms) this.slider.value = ms;
    setText(this.delayText, `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${Math.abs(ms)} MS`);
  }

  // 4 Hz: status line and a point of the tracking plot
  updateText(snap) {
    const now = performance.now();
    const s = this.engine.clock.state();
    const raw = s.mode === 'raw';
    const word = {free: 'FREE', coasting: 'COASTING', locked: 'LOCKED', measured: 'MEASURED', silent: 'SILENT'}[s.status];
    const parts = [word];
    if (Number.isFinite(s.sigmaBpm)) parts.push(`σ ${s.sigmaBpm.toFixed(1)} BPM`);
    if (!raw && Number.isFinite(s.sigmaPhaseMs)) parts.push(`φ ±${s.sigmaPhaseMs.toFixed(0)} MS`);
    if (Number.isFinite(s.measAgeMs)) parts.push(`LAST MEASUREMENT ${(Math.max(0, now - s.tState + s.measAgeMs) / 1000).toFixed(1)} S AGO`);
    if (snap.tick_hz) parts.push(`TICKS ${(snap.tick_hz.value * 60).toFixed(0)}/MIN`);
    if (snap.tick_cover) parts.push(`COVERED ${(100 * snap.tick_cover.value).toFixed(0)} %`);
    setText(this.status, parts.join(' · '));
    this.track.push([now, s.bpm, s.sigmaBpm, this.engine.reliable]);
    const cut = now - TRACK_S * 1000;
    while (this.track.length && this.track[0][0] < cut) this.track.shift();
    while (this.measured.length && this.measured[0].at < cut) this.measured.shift();
    this.dirty = true;
  }

  // Every animation frame: the phase strip scrolls; the plots redraw when
  // something changed, and once more when the prior is due to go
  draw(fg) {
    const now = performance.now();
    this.drawPhase(now, fg);
    if (this.last && !this.last.cleared && now - this.last.at >= PRIOR_MS) {
      this.last.cleared = true;
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.drawBelief(now, fg);
    this.drawTracking(now, fg);
  }

  drawBelief(now, fg) {
    const ctx = this.fit(this.belief);
    const w = this.belief.width, h = this.belief.height, dpr = devicePixelRatio;
    const s = this.engine.clock.state();
    ctx.fillStyle = ctx.strokeStyle = fg;
    ctx.font = `${12 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
    if (!Number.isFinite(s.bpm)) {
      ctx.fillText('NO RATE YET', 4 * dpr, 14 * dpr);
      return;
    }
    // Shift the 100 BPM window in 20 BPM steps to keep the mean inside
    if (this.lo === null || s.bpm < this.lo + 10 || s.bpm > this.lo + BELIEF_BPM - 10) {
      this.lo = Math.max(0, BELIEF_STEP * Math.round((s.bpm - BELIEF_BPM / 2) / BELIEF_STEP));
    }
    const lo = this.lo, plotH = h - 16 * dpr;
    const xOf = bpm => (bpm - lo) / BELIEF_BPM * w;
    for (let b = lo; b <= lo + BELIEF_BPM; b += BELIEF_STEP) {
      ctx.fillRect(Math.round(xOf(b)), plotH, dpr, 4 * dpr);
      ctx.fillText(String(b), xOf(b) + 3 * dpr, h - 2 * dpr);
    }
    ctx.fillRect(0, plotH, w, dpr);
    const curve = (mu, sigma, width, dash) => {
      if (!Number.isFinite(mu) || !(sigma > 0)) return;
      ctx.lineWidth = width * dpr;
      ctx.setLineDash(dash.map(d => d * dpr));
      ctx.beginPath();
      for (let x = 0; x <= w; x += dpr) {
        const z = (lo + x / w * BELIEF_BPM - mu) / sigma;
        const y = plotH - Math.exp(-0.5 * z * z) * (plotH - 14 * dpr);
        x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    curve(s.bpm, s.sigmaBpm, 2, []);
    const m = this.last;
    if (m && now - m.at < PRIOR_MS && m.prior) curve(m.prior.bpm, m.prior.sigmaBpm, 1, [4, 3]);
    if (m && Number.isFinite(m.bpm)) {
      const x = Math.round(xOf(m.bpm));
      ctx.fillRect(x - dpr, 12 * dpr, 2 * dpr, plotH - 12 * dpr);
      let label = 'IBI';
      if (m.kind === 'rate') {
        label = 'SPECTRAL';
        const [x0, x1] = [xOf(m.bpm - m.sdBpm), xOf(m.bpm + m.sdBpm)];
        ctx.fillRect(x0, 12 * dpr, x1 - x0, dpr);
        ctx.fillRect(x0, 12 * dpr, dpr, 6 * dpr);
        ctx.fillRect(x1 - dpr, 12 * dpr, dpr, 6 * dpr);
      }
      ctx.fillText(label, Math.min(x + 4 * dpr, w - ctx.measureText(label).width), 10 * dpr);
    }
  }

  drawTracking(now, fg) {
    const ctx = this.fit(this.tracking);
    const w = this.tracking.width, h = this.tracking.height, dpr = devicePixelRatio;
    ctx.fillStyle = ctx.strokeStyle = fg;
    ctx.font = `${12 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
    const pts = this.track.filter(p => Number.isFinite(p[1]));
    const bar = 3 * dpr, plotH = h - bar - 2 * dpr, labelW = 28 * dpr;
    const xOf = t => (1 - (now - t) / (TRACK_S * 1000)) * (w - labelW);
    // Unreliable spans along the baseline
    for (let i = 0; i < this.track.length; i++) {
      const [t, , , reliable] = this.track[i];
      const next = this.track[i + 1]?.[0] ?? now;
      if (!reliable) ctx.fillRect(xOf(t), h - bar, Math.max(dpr, xOf(next) - xOf(t)), bar);
    }
    if (!pts.length) return;
    let lo = Infinity, hi = -Infinity;
    for (const [, mu, s] of pts) {
      const sd = Number.isFinite(s) ? s : 0;
      lo = Math.min(lo, mu - sd);
      hi = Math.max(hi, mu + sd);
    }
    lo = 10 * Math.floor(lo / 10);
    hi = Math.max(lo + 20, 10 * Math.ceil(hi / 10));
    const yOf = bpm => 2 * dpr + (hi - bpm) / (hi - lo) * (plotH - 4 * dpr);
    ctx.fillText(String(hi), w - labelW + 3 * dpr, 12 * dpr);
    ctx.fillText(String(lo), w - labelW + 3 * dpr, plotH);
    const line = (f, width, dash) => {
      ctx.lineWidth = width * dpr;
      ctx.setLineDash(dash.map(d => d * dpr));
      ctx.beginPath();
      let pen = false;
      for (const p of pts) {
        const v = f(p);
        if (!Number.isFinite(v)) { pen = false; continue; }
        pen ? ctx.lineTo(xOf(p[0]), yOf(v)) : ctx.moveTo(xOf(p[0]), yOf(v));
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    line(p => p[1], 2, []);
    line(p => p[1] + p[2], 1, [4, 3]);
    line(p => p[1] - p[2], 1, [4, 3]);
    for (const m of this.measured) {
      if (!Number.isFinite(m.bpm)) continue;
      const size = (m.kind === 'rate' ? 4 : 2) * dpr;
      ctx.fillRect(xOf(m.at) - size / 2, yOf(m.bpm) - size / 2, size, size);
    }
  }

  drawPhase(now, fg) {
    const ctx = this.fit(this.phase);
    const w = this.phase.width, h = this.phase.height, dpr = devicePixelRatio;
    const xOf = t => (NOW_AT + (t - now) / (PHASE_S * 1000)) * w;
    const t0 = now - NOW_AT * PHASE_S * 1000, t1 = t0 + PHASE_S * 1000;
    this.ticks = this.ticks.filter(k => k.tTick > t0 - 1000);
    this.peaks = this.peaks.filter(p => p.t > t0 - 1000);
    ctx.fillStyle = fg;
    ctx.font = `${12 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
    const truth = this.truth?.()?.filter(t => t >= t0 && t <= t1);
    const rows = [...(truth ? [['TRUE', truth.map(t => [t, 1])]] : []),
      ['DETECTED', this.peaks.map(p => [p.t, p.reliable ? 1 : 0.4])]];
    const rowH = 18 * dpr, labelW = 72 * dpr;
    rows.forEach(([label, marks], i) => {
      const y = i * rowH;
      ctx.fillText(label, 2 * dpr, y + 13 * dpr);
      for (const [t, frac] of marks) {
        const x = xOf(t);
        if (x > labelW) ctx.fillRect(Math.round(x), y + rowH * (1 - frac), dpr, rowH * frac - dpr);
      }
    });
    // PLAYED moves with the Track Delay as it is dragged
    const y = rows.length * rowH, delay = this.engine.flags.trackDelayMs;
    ctx.fillText('PLAYED', 2 * dpr, y + 13 * dpr);
    for (const k of this.ticks) {
      const x = xOf(k.tTick + delay);
      if (x > labelW) ctx.fillRect(Math.round(x) - dpr, y, 2 * dpr, rowH - dpr);
    }
    // ± σφ under the next tick
    const next = this.ticks.find(k => k.tTick + delay > now);
    if (next && Number.isFinite(next.sigmaPhaseMs)) {
      const x0 = xOf(next.tTick + delay - next.sigmaPhaseMs), x1 = xOf(next.tTick + delay + next.sigmaPhaseMs);
      const yb = y + rowH + 3 * dpr;
      ctx.fillRect(x0, yb, x1 - x0, dpr);
      ctx.fillRect(x0, yb - 3 * dpr, dpr, 4 * dpr);
      ctx.fillRect(x1 - dpr, yb - 3 * dpr, dpr, 4 * dpr);
    }
    // NOW
    ctx.fillRect(Math.round(NOW_AT * w), 0, dpr, h);
    ctx.fillText('NOW', NOW_AT * w + 3 * dpr, h - 2 * dpr);
  }
}
