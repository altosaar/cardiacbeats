// The bed and the pocket: a bar of sixteen steps at 96 BPM that starts on
// the first hit, what plays on it, which hits are in time, and the streak.
// Pure: times are the engine's, in seconds, passed in.
//
// SPDX-License-Identifier: GPL-3.0-only

export const BPM = 96, STEPS = 16, STEP_S = 60 / BPM / 4, BAR_S = STEPS * STEP_S;
export const POCKET_S = 0.045;
const STREAK = 4;                // this many in the pocket in a row
const IDLE_S = 8, FADE_S = 2.5, IN_S = BAR_S;
const ROOTS = [33, 36, 38, 36];  // A1 C2 D2 C2, two bars each
const SCALE = [0, 3, 5, 7, 10];  // A minor pentatonic
const BELL_FROM = 69, BELL_TOP = 14;   // degrees above A4 before the climb turns to its last octave
const SHAKER = {2: 1, 6: 0.8, 10: 1, 14: 0.85};   // off-beats

// The n-th note of the streak's climb: up fifteen degrees, then the top five again and again
export function bellNote(n) {
  const d = n <= BELL_TOP ? n : BELL_TOP - 4 + (n - BELL_TOP - 1) % 5;
  return BELL_FROM + 12 * Math.floor(d / 5) + SCALE[d % 5];
}

export class Groove {
  constructor() { this.stop(); }

  stop() {
    this.t0 = null;              // the first hit: step 0 of bar 0
    this.lastHit = null;
    this.next = 0;               // the next step to schedule
    this.inRow = 0;
    this.rowStep = null;         // the last step that counted
    this.lastPocket = null;
    this.streak = false;
    this.climb = 0;
    this.lit = new Array(STEPS).fill(-Infinity);     // when each light was last lit
    this.cameIn = null;
  }

  get playing() { return this.t0 !== null; }

  // A hit heard at t. → {pocket, step, offMs, streakStarts, note (the bell's, or null)}
  hit(t) {
    this.tick(t);
    this.lastHit = t;
    if (!this.playing) {
      // Nothing to be in time with yet: this one makes the time
      this.t0 = t;
      this.cameIn = t;
      this.lit[0] = t;
      return {pocket: false, first: true, step: 0, offMs: 0, streakStarts: false, note: null};
    }
    const at = (t - this.t0) / STEP_S, n = Math.round(at), off = (at - n) * STEP_S, step = ((n % STEPS) + STEPS) % STEPS;
    const pocket = Math.abs(off) <= POCKET_S + 1e-9, out = {pocket, first: false, step, offMs: 1000 * off, streakStarts: false, note: null};
    if (!pocket) { this.inRow = 0; this.rowStep = null; return out; }
    // Over a silent bar is not in a row: a person at rest blinks every few seconds
    if (this.lastPocket !== null && t - this.lastPocket > BAR_S) { this.inRow = 0; this.rowStep = null; }
    this.lastPocket = t;
    this.lit[step] = t;
    // Two drums on one step are one step in time
    if (n !== this.rowStep) this.inRow++;
    this.rowStep = n;
    if (!this.streak && this.inRow >= STREAK) {
      this.streak = out.streakStarts = true;
      this.climb = 0;
    }
    if (this.streak) out.note = bellNote(this.climb++);
    return out;
  }

  // Time passes: a streak ends after a bar without a pocket hit, and the
  // bed is gone when it has faded
  tick(t) {
    if (!this.playing) return;
    if (this.streak && t - this.lastPocket > BAR_S) { this.streak = false; this.inRow = 0; this.climb = 0; }
    if (t - this.lastHit > IDLE_S + FADE_S) this.stop();
  }

  // The bed's level at t, 0..1
  level(t) {
    if (!this.playing) return 0;
    const u = Math.min(1, 0.35 + 0.65 * (t - this.cameIn) / IN_S), d = t - this.lastHit - IDLE_S;
    return Math.max(0, u) * (d > 0 ? Math.max(0, 1 - d / FADE_S) : 1);
  }

  // Where the playhead is, in steps (0..16)
  position(t) { return this.playing ? ((t - this.t0) / STEP_S % STEPS + STEPS) % STEPS : null; }

  // The bed's notes due before `until`, each once: [{t, kind, ...}]
  schedule(now, until) {
    this.tick(now);
    const out = [];
    if (!this.playing) return out;
    // After a pause (a page out of sight) pick up at the next step
    this.next = Math.max(this.next, Math.ceil((now - this.t0) / STEP_S - 1e-6));
    for (; this.t0 + this.next * STEP_S < until; this.next++) {
      const n = this.next, step = n % STEPS, bar = Math.floor(n / STEPS), t = this.t0 + n * STEP_S, level = this.level(t);
      if (level < 0.02) continue;
      if (SHAKER[step]) out.push({t, kind: 'shaker', level: level * SHAKER[step]});
      if (step === 0) {
        const root = ROOTS[(bar >> 1) % ROOTS.length];
        out.push({t, kind: 'bass', level, midi: root + (this.streak ? 12 : 0), fifth: this.streak ? 1 : 0});
      }
    }
    return out;
  }
}
