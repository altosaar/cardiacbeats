// Live pipeline metrics, all in performance.now() milliseconds.
//
// Four kinds: `add` keeps a ring of recent values (p50/p95 from the ring, max
// since reset), `tick` records events for a rate in Hz, `count` accumulates
// a per-minute count since reset, and `set` holds the latest value.

const RING = 150;
const RATE_SPAN_MS = 5000;
const BUCKET = Math.log(1.01);

// name, group, label, unit. Order is the panel's table order.
export const METRICS = [
  ['camera_hz', 'capture', 'camera', 'Hz'],
  ['frame_drops', 'capture', 'frame drops', '/min'],
  ['capture_to_frame_ms', 'capture', 'capture→frame', 'ms'],
  ['sample_ms', 'capture', 'sample', 'ms'],
  ['frame_task_ms', 'capture', 'frame task', 'ms'],
  ['long_tasks_per_min', 'capture', 'long tasks', '/min'],
  ['detect_ms', 'detect', 'detect', 'ms'],
  ['detect_prep_ms', 'detect', 'downscale', 'ms'],
  ['detect_hz', 'detect', 'detect rate', 'Hz'],
  ['face_age_ms', 'detect', 'face age', 'ms'],
  ['dsp_ms', 'dsp', 'dsp', 'ms'],
  ['estimate_hz', 'dsp', 'estimate rate', 'Hz'],
  ['window_s', 'dsp', 'window', 's'],
  ['sample_hz', 'dsp', 'sample rate', 'Hz'],
  ['bpm_resolution', 'dsp', 'resolution', 'BPM'],
  ['snr_db', 'dsp', 'snr', 'dB'],
  ['capture_to_bpm_ms', 'output', 'capture→bpm', 'ms'],
  ['beat_latency_ms', 'output', 'beat latency', 'ms'],
  ['beat_pred_err_ms', 'output', 'prediction sd', 'ms'],
  ['beat_late_count', 'output', 'late beats', '/min'],
  ['audio_out_ms', 'output', 'audio out', 'ms'],
  ['render_ms', 'output', 'render', 'ms'],
  ['tick_hz', 'clock', 'tick rate', 'Hz'],
  ['tick_cover', 'clock', 'covered', ''],
  ['tick_err_ms', 'clock', 'tick sd', 'ms'],
  ['tick_pred_ms', 'clock', 'tick ahead', 'ms'],
  ['coast_s', 'clock', 'coasting', 's'],
  ['relock_beats', 'clock', 're-lock', 'beats'],
  ['sigma_bpm', 'clock', 'rate sd', 'BPM'],
  ['sigma_phase_ms', 'clock', 'phase sd', 'ms'],
  ['reliable_frac', 'clock', 'reliable', ''],
  ['track_delay_ms', 'clock', 'track delay', 'ms'],
  ['tick_late_count', 'clock', 'late ticks', '/min'],
  ['clock_ms', 'clock', 'clock', 'ms'],
  ['landmark_ms', 'blink', 'landmarks', 'ms'],
  ['landmark_hz', 'blink', 'landmark rate', 'Hz'],
  ['blink_latency_ms', 'blink', 'capture→blink', 'ms'],
  ['blinks_per_min', 'blink', 'blinks', '/min'],
  ['heap_mb', 'memory', 'js heap', 'MB'],
  ['wasm_heap_mb', 'memory', 'wasm heap', 'MB'],
  ['t_first_frame_s', 'startup', 'first frame', 's'],
  ['t_face_s', 'startup', 'face', 's'],
  ['t_first_bpm_s', 'startup', 'first bpm', 's'],
  ['download_kb', 'startup', 'download', 'KB'],
];

// Recent values in a ring; with keepAll, also a histogram of every value
// in 1 % log buckets (constant memory, percentiles within 1 %)
class Ring {
  constructor(keepAll) {
    this.values = new Float64Array(RING);
    this.n = 0;
    this.max = -Infinity;
    this.hist = keepAll ? new Map() : null;
    this.keys = null;           // hist's buckets in order, until a new one appears
  }
  push(v) {
    this.values[this.n++ % RING] = v;
    if (v > this.max) this.max = v;
    if (this.hist) {
      const b = v === 0 ? 0 : Math.sign(v) * (1 + Math.round(Math.log(Math.max(Math.abs(v) * 1e6, 1)) / BUCKET));
      const c = this.hist.get(b);
      if (c === undefined) this.keys = null;
      this.hist.set(b, (c || 0) + 1);
    }
  }
  stats() {
    if (this.hist) {
      this.keys ??= [...this.hist.keys()].sort((a, b) => a - b);
      const q = p => {
        let seen = 0;
        for (const b of this.keys) {
          seen += this.hist.get(b);
          if (seen > p * this.n) return b === 0 ? 0 : Math.sign(b) * Math.exp((Math.abs(b) - 1) * BUCKET) / 1e6;
        }
      };
      return {p50: q(0.5), p95: q(0.95), max: this.max, n: this.n};
    }
    const sorted = Float64Array.from(this.values.subarray(0, Math.min(this.n, RING))).sort();
    const q = p => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    return {p50: q(0.5), p95: q(0.95), max: this.max, n: this.n};
  }
}

export class Metrics {
  // keepAll: compute percentiles over every value since reset, not the ring
  constructor({keepAll = false} = {}) {
    this.keepAll = keepAll;
    this.reset();
  }
  // Counters restart from zero and set-once values are kept; the rest is dropped
  reset() {
    this.rings = new Map();
    this.events = new Map();
    this.counts = new Map([...(this.counts?.keys() || [])].map(k => [k, 0]));
    this.onceKeys ??= new Set();
    this.values = new Map([...(this.values || [])].filter(([k]) => this.onceKeys.has(k)));
    this.t0 = performance.now();
  }
  add(name, v) {
    let r = this.rings.get(name);
    if (!r) this.rings.set(name, r = new Ring(this.keepAll));
    r.push(v);
  }
  tick(name, t = performance.now()) {
    let e = this.events.get(name);
    if (!e) this.events.set(name, e = []);
    e.push(t);
    while (e.length > 2 && e[0] < t - RATE_SPAN_MS) e.shift();
  }
  count(name, n = 1) {
    this.counts.set(name, (this.counts.get(name) || 0) + n);
  }
  set(name, v) {
    this.values.set(name, v);
  }
  // Set once; later calls are ignored until reset
  once(name, v) {
    this.onceKeys.add(name);
    if (!this.values.has(name)) this.values.set(name, v);
  }
  snapshot(now = performance.now()) {
    const out = {};
    for (const [name, r] of this.rings) out[name] = r.stats();
    for (const [name, e] of this.events) {
      const fresh = e.length >= 2 && now - e.at(-1) < 1000;
      out[name] = {value: fresh ? (e.length - 1) * 1000 / (e.at(-1) - e[0]) : 0};
    }
    const minutes = Math.max(now - this.t0, 1000) / 60000;
    for (const [name, c] of this.counts) out[name] = {value: c / minutes, total: c};
    for (const [name, v] of this.values) out[name] = {value: v};
    return out;
  }
}

// Check a snapshot against a budget file: {metric: {stat: [op, limit]}}.
// Missing metrics are skipped, not failed.
export function checkBudgets(snapshot, budgets) {
  const results = [];
  for (const [metric, checks] of Object.entries(budgets)) {
    for (const [stat, [op, limit]] of Object.entries(checks)) {
      const value = snapshot[metric]?.[stat];
      if (value === undefined || value === null || Number.isNaN(value)) continue;
      const pass = op === '<=' ? value <= limit
        : op === '>=' ? value >= limit
        : value >= limit[0] && value <= limit[1];
      results.push({metric, stat, op, limit, value, pass});
    }
  }
  return results;
}

// Count long tasks with PerformanceObserver where supported (Chrome).
// Returns false elsewhere; callers then count frame tasks over 50 ms.
export function observeLongTasks(metrics) {
  metrics.count('long_tasks_per_min', 0);
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) return false;
  new PerformanceObserver(list => metrics.count('long_tasks_per_min', list.getEntries().length))
    .observe({type: 'longtask'});
  return true;
}

// JS heap (Chrome only) and, if OpenCV is loaded, the wasm heap top: the
// address of a fresh 4 MB allocation, which grows when memory leaks
export function sampleMemory(metrics, cv = globalThis.cv) {
  if (performance.memory) metrics.set('heap_mb', performance.memory.usedJSHeapSize / 1048576);
  if (cv?._malloc) {
    const top = cv._malloc(4 << 20);
    cv._free(top);
    metrics.set('wasm_heap_mb', top / 1048576);
  }
}

// Bytes fetched by this document so far, plus any reported by workers
export function downloadKb(extraBytes = 0) {
  let bytes = extraBytes;
  for (const e of performance.getEntriesByType('resource')) bytes += e.transferSize || e.encodedBodySize || 0;
  return bytes / 1024;
}
