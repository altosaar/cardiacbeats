// Beat clock metrics (v2.1): how the `tick` stream lines up with the
// detected reliable peaks, and what the clock believes. Pure: times are
// passed in; results go to a Metrics store.

const SPAN_MS = 60000;
const COVER_MS = 150;
const ERRORS = 30;
const RELOCK_MS = 50;

export class TickStats {
  constructor(metrics) {
    this.m = metrics;
    this.ticks = [];          // {tTick, locked}, last 60 s
    this.emits = [];          // emit times, last 60 s
    this.peaks = [];          // {t, covered}, reliable peaks of the last 60 s
    this.errors = [];         // tTick - peak, locked ticks only
    this.frames = [];         // [second, frames, reliable frames], last 60 s
    this.relock = null;       // reliable peaks since the signal came back
    this.wasReliable = false;
    this.pending = [];        // peaks to score once this frame's ticks are out
  }

  onTick(k, now) {
    this.ticks.push({tTick: k.tTick, locked: k.locked});
    this.emits.push(now);
    // A measured (raw) tick is the peak itself, after the fact
    if (k.source !== 'measured') this.m.add('tick_pred_ms', k.tTick - now);
    const cut = now - SPAN_MS;
    while (this.emits[0] < cut) this.emits.shift();
    while (this.ticks.length && this.ticks[0].tTick < cut) this.ticks.shift();
  }

  // A reliable peak arrives about 250 ms after it happened, when the ticks
  // around it are committed (in raw, its own tick comes later in the frame)
  onPeak(t) {
    this.pending.push(t);
  }

  score(t) {
    // From the clock's first lock on
    if (!this.ticks.some(k => k.locked)) return;
    let best = null;
    for (const k of this.ticks) if (!best || Math.abs(k.tTick - t) < Math.abs(best.tTick - t)) best = k;
    const err = best ? best.tTick - t : Infinity;
    this.peaks.push({t, covered: Math.abs(err) <= COVER_MS});
    while (this.peaks[0].t < t - SPAN_MS) this.peaks.shift();
    this.m.set('tick_cover', this.peaks.filter(p => p.covered).length / this.peaks.length);
    if (best?.locked && Math.abs(err) <= COVER_MS) {
      this.errors.push(err);
      if (this.errors.length > ERRORS) this.errors.shift();
      const e = this.errors, mean = e.reduce((a, b) => a + b, 0) / e.length;
      if (e.length >= 3) this.m.set('tick_err_ms', Math.sqrt(e.reduce((a, b) => a + (b - mean) ** 2, 0) / e.length));
    }
    if (this.relock !== null) {
      if (Math.abs(err) <= RELOCK_MS) {
        this.m.set('relock_beats', this.relock);
        this.relock = null;
      } else {
        this.relock++;
      }
    }
  }

  // Once per frame: the engine's reliable flag and the clock's state
  onFrame(now, reliable, state) {
    for (const t of this.pending) this.score(t);
    this.pending.length = 0;
    if (reliable && !this.wasReliable && this.peaks.length) this.relock = 0;
    this.wasReliable = reliable;
    const second = Math.floor(now / 1000);
    let f = this.frames.at(-1);
    if (!f || f[0] !== second) {
      this.frames.push(f = [second, 0, 0]);
      if (this.frames.length > SPAN_MS / 1000) this.frames.shift();
    }
    f[1]++;
    if (reliable) f[2]++;
    const m = this.m;
    let n = 0, r = 0;
    for (const [, a, b] of this.frames) { n += a; r += b; }
    m.set('reliable_frac', r / n);
    const e = this.emits;
    if (e.length >= 3) m.set('tick_hz', (e.length - 1) / (e.at(-1) - e[0]) * 1000);
    m.set('coast_s', state.measAgeMs / 1000);
    m.set('sigma_bpm', state.sigmaBpm);
    m.set('sigma_phase_ms', state.sigmaPhaseMs);
    m.set('track_delay_ms', state.trackDelayMs);
  }
}
