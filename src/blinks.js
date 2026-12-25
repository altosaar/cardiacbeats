// Blink detector (A16): each eye's openness per frame in, `close` and
// `open` events out. Pure: times are passed in.
//
// Openness is 1 − the landmarker's eyeBlink score (the page), or the Eye
// Aspect Ratio (Soukupová & Čech 2016). Each eye is divided by its own
// open-eye baseline. An eye's fall is what it has lost of its mean openness
// of the last 100 ms, so an onset counts from any level (a blink while
// looking down), and looking down is too slow to.
//
// A blink is judged on the two eyes' mean fall: their noise averages out,
// and light blinks stay apart from glances and head turns. It is a blink at
// once when the two falls are alike (sureFall). A wink is the gap between
// them: one eye falling while the other keeps still, or narrows along with
// it, as most people's does. Any close whose falls are not alike is held a
// frame: a blink if the other eye has then fallen followFall of the
// first's, else a wink.
//
//   const blinks = new BlinkDetector();
//   for (const e of blinks.push(tCapture, {left, right})) ...   // null: no face
//
// Events: {type: 'close' | 'open', eyes: 'both' | 'left' | 'right', t,
// level (lowest openness), durationMs (open only)}; t is the frame the
// close was seen in. Sides are the person's own.

export const BLINK_DEFAULTS = {
  windowMs: 100,      // the fall is measured from the mean of this window
  blinkFall: 0.18,    // a blink: the eyes' mean fall is at least this...
  winkGap: 0.2,       // a wink: one eye falls at least this much more than the other...
  pairFall: 0.4,      // ...whose fall is less than this share of its
  sureFall: 0.75,      // a blink at once: the eyes' falls are this alike; less alike, it is held a frame,
  followFall: 0.65,   // and is a blink if the other eye's fall is then this share of the first's, else a wink
  closeLevel: 0.92,   // a closing eye is below this many baselines
  jitterK: 5,         // and falls by at least this many jitter sds
  openRise: 0.15,     // reopening rises this far above the window's mean (baselines),
  openLevel: 0.95,    // or is back above this, however slowly
  refractoryMs: 150,
  baselineMs: 2000,   // baseline and jitter time constant, while the eye is open
  gapMs: 250,         // a longer gap between frames starts each eye over
};

const SIDES = ['left', 'right'];

function newEye() {
  return {base: null, n: 1, t: null, recent: [], jitterVar: 0, closed: false, tClose: -Infinity, low: 1, group: null,
    fall: 0, noise: 0, ready: false};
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
    const o = this.options, fired = {}, out = [];
    for (const side of SIDES) fired[side] = this.update(this.eyes[side], t, sample[side]);
    const {left, right} = this.eyes;
    const p = this.pending;
    this.pending = null;
    if (p) {
      // Last frame's lone close: a blink if the other eye has followed, else a wink
      const mine = this.eyes[p.side], other = this.eyes[p.side === 'left' ? 'right' : 'left'];
      const followed = !other.closed && other.fall >= o.followFall * Math.max(mine.fall, p.fall);
      if (followed) this.close(other, t);
      this.emitClose(out, followed ? SIDES : [p.side], p.t);
    } else if (!left.closed && !right.closed) {
      const [less, more] = left.fall < right.fall ? [left, right] : [right, left];
      const paired = less.fall >= o.pairFall * more.fall;
      if (paired && left.ready && right.ready && (left.fall + right.fall) / 2 >= Math.max(o.blinkFall, (left.noise + right.noise) / 2)) {
        if (less.fall >= o.sureFall * more.fall) {
          for (const e of [left, right]) this.close(e, t);
          this.emitClose(out, SIDES, t);
        } else {
          // Both fall, one less: a blink, or a wink the other eye narrows with. The next frame tells
          this.close(more, t);
          this.pending = {side: more === left ? 'left' : 'right', t, fall: more.fall};
        }
      } else if (!paired && more.ready && more.fall - Math.max(0, less.fall) >= Math.max(o.winkGap, more.noise)) {
        this.close(more, t);
        this.pending = {side: more === left ? 'left' : 'right', t, fall: more.fall};
      }
    }
    // The first eye of a group to reopen opens it
    for (const side of SIDES) {
      const g = fired[side] === 'open' && this.eyes[side].group;
      if (!g || g.opened) continue;
      g.opened = true;
      // Both eyes of a blink are ready for the next one together
      for (const s of SIDES) if (this.eyes[s].group === g) this.eyes[s].closed = false;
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

  // Follows one eye; ready: it could close now. Returns 'open' or null
  update(e, t, raw) {
    const o = this.options;
    e.ready = false;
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
    e.noise = o.jitterK * jitter / mean;
    e.fall = (mean - n) / mean;
    let event = null;
    if (!e.closed) {
      e.ready = fresh && n <= o.closeLevel && t - e.tClose >= o.refractoryMs;
      if (fresh && !(e.ready && e.fall >= o.blinkFall)) {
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
