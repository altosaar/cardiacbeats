// Blink detector (A16): each eye's openness per frame in, `close` and
// `open` events out. Pure: times are passed in.
//
// Openness is the Eye Aspect Ratio (Soukupová & Čech 2016) or 1 − the
// landmarker's eyeBlink score. Each eye is divided by its own open-eye
// baseline, since absolute EAR varies with eye shape and glasses. A close
// fires on the first frame the eye has lost a good part of its mean
// openness of the last 100 ms: the onset of the blink, not the closed eye,
// and from any level (a blink while looking down counts). Looking down
// closes the eye too slowly to fire, and the fall must stand well clear of
// the eye's own frame-to-frame jitter.
//
//   const blinks = new BlinkDetector();
//   for (const e of blinks.push(tCapture, {left, right})) ...   // null: no face
//
// Events: {type: 'close' | 'open', eyes: 'both' | 'left' | 'right', t,
// level (lowest openness), durationMs (open only)}; t is the frame the
// close was seen in. A lone eye's close is sent one frame later, once the
// other eye has had a frame to follow (a blink) or not (a wink). Sides are
// the person's own.

export const BLINK_DEFAULTS = {
  windowMs: 100,      // the fall is measured from the mean of this window
  closeFall: 0.25,    // a close loses at least this fraction of the window's mean...
  closeLevel: 0.8,    // ...to below this many baselines
  jitterK: 5,         // and at least this many jitter sds
  openRise: 0.25,     // reopening rises this far above the window's mean (baselines),
  openLevel: 0.9,     // or is back above this, however slowly
  refractoryMs: 150,
  pairFall: 0.5,      // the other eye is closing too if it fell this fraction of its threshold
  baselineMs: 2000,   // baseline and jitter time constant, while the eye is open
  gapMs: 250,         // a longer gap between frames starts each eye over
};

const SIDES = ['left', 'right'];

function newEye() {
  return {base: null, n: 1, t: null, recent: [], jitterVar: 0, closed: false, tClose: -Infinity, low: 1, group: null};
}

export class BlinkDetector {
  constructor(options = {}) {
    this.options = {...BLINK_DEFAULTS, ...options};
    this.reset();
  }

  reset() {
    this.eyes = {left: newEye(), right: newEye()};
    this.pending = null;
  }

  // Each eye's normalized openness, baseline, jitter sd and state
  state() {
    const s = {};
    for (const side of SIDES) {
      const e = this.eyes[side];
      s[side] = {n: e.n, base: e.base, jitter: Math.sqrt(e.jitterVar / 2), closed: e.closed};
    }
    return s;
  }

  // One frame: t in ms, sample {left, right} raw openness or null (no face).
  // Returns this frame's events.
  push(t, sample) {
    if (!sample) {
      // Baselines are kept; everything else starts over
      for (const side of SIDES) Object.assign(this.eyes[side], {t: null, recent: [], closed: false, group: null});
      this.pending = null;
      return [];
    }
    const fired = {};
    for (const side of SIDES) fired[side] = this.update(this.eyes[side], t, sample[side]);
    const out = [];
    const other = side => side === 'left' ? 'right' : 'left';
    // Last frame's lone close: a blink if the other eye has followed, else a wink
    const p = this.pending;
    this.pending = null;
    if (p) {
      const followed = fired[other(p.side)] === 'close';
      if (followed) fired[other(p.side)] = null;
      this.emitClose(out, followed ? SIDES : [p.side], p.t);
    }
    const closing = SIDES.filter(s => fired[s] === 'close');
    if (closing.length === 2) {
      this.emitClose(out, closing, t);
    } else if (closing.length === 1) {
      // Both at once if the other eye is well on its way down; otherwise
      // wait one frame to tell a wink from a blink
      const o = this.eyes[other(closing[0])];
      if (!o.closed && o.fall >= this.options.pairFall * o.threshold) {
        this.close(o, t);
        this.emitClose(out, SIDES, t);
      } else {
        this.pending = {side: closing[0], t};
      }
    }
    // The first eye of a group to reopen opens it
    for (const side of SIDES) {
      const g = fired[side] === 'open' && this.eyes[side].group;
      if (!g || g.opened) continue;
      g.opened = true;
      out.push({type: 'open', eyes: g.eyes, t, level: Math.min(...SIDES.filter(s => this.eyes[s].group === g).map(s => this.eyes[s].low)),
        durationMs: t - g.t});
    }
    return out;
  }

  // A close event at t (the frame it was seen in) for these eyes
  emitClose(out, sides, t) {
    const group = {eyes: sides.length === 2 ? 'both' : sides[0], t, opened: false};
    for (const s of sides) this.eyes[s].group = group;
    out.push({type: 'close', eyes: group.eyes, t, level: Math.min(...sides.map(s => this.eyes[s].low))});
  }

  close(e, t) {
    e.closed = true;
    e.tClose = t;
    e.low = e.n;
  }

  // Returns 'close', 'open' or null
  update(e, t, raw) {
    const o = this.options;
    if (!(raw >= 0)) return null;
    const fresh = e.t !== null && t > e.t && t - e.t <= o.gapMs;
    if (!fresh) e.recent = [];
    e.base ??= raw;
    const n = raw / e.base;
    const dt = fresh ? t - e.t : 0;
    // The window before this frame
    while (e.recent.length && e.recent[0][0] < t - o.windowMs) e.recent.shift();
    let mean = n;
    if (e.recent.length) mean = e.recent.reduce((a, [, v]) => a + v, 0) / e.recent.length;
    const jitter = Math.sqrt(e.jitterVar / 2);
    e.threshold = Math.max(o.closeFall, o.jitterK * jitter / mean);
    e.fall = (mean - n) / mean;
    let event = null;
    if (!e.closed) {
      if (fresh && e.fall >= e.threshold && n <= o.closeLevel && t - e.tClose >= o.refractoryMs) {
        this.close(e, t);
        event = 'close';
      } else if (fresh && n > o.closeLevel) {
        // Open eye: follow its baseline and frame-to-frame jitter
        const d = n - e.n, a = Math.min(1, dt / o.baselineMs);
        e.jitterVar += (d * d - e.jitterVar) * a;
        e.base += (raw - e.base) * a;
      }
    } else {
      e.low = Math.min(e.low, n);
      if (n - mean >= Math.max(o.openRise, o.jitterK * jitter) || n >= o.openLevel) {
        e.closed = false;
        event = 'open';
      }
    }
    e.recent.push([t, n]);
    e.n = n;
    e.t = t;
    return event;
  }
}
