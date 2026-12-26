// The band that plays on the player's heartbeat: a bar is four beats of the
// heart, its sixteen steps divide each beat's interval in four. What the bed
// plays on them, how it feels (plain, tight, half-time), which hits of the
// face are in time, and the streak. Pure: times in ms, on the clock of the
// beats (the camera's), passed in.
//
// The heart's beats are known at most 0.4 s ahead (beatfilter.js), the steps
// between them are predicted. A step is settled when its notes are sent;
// those after it are spread anew, evenly up to the next beat, whenever the
// prediction or the beat itself moves. So the grid stretches and never jumps.
//
// SPDX-License-Identifier: GPL-3.0-only

export const STEPS = 16, PER_BEAT = 4;
export const POCKET_MS = 45;
// The bed's notes are sent this far ahead, or this much over the output's
// latency where that is long (Bluetooth: 170 ms and more), but always after
// the beat they hang on is known
export const AHEAD_MS = 100;
const OVER_LATENCY_MS = 50, AHEAD_MOST_MS = 350;
const STREAK = 4;                // this many in the pocket in a row
const ROOTS = [33, 36, 38, 36];  // A1 C2 D2 C2, two bars each
const SCALE = [0, 3, 5, 7, 10];  // A minor pentatonic
const BELL_FROM = 69, BELL_TOP = 14;   // degrees above A4 before the climb turns to its last octave
const KEEP = 48;                 // steps remembered

// The player's own resting rate: the median over the first 30 s of beats
const REST_MS = 30000, REST_BEATS = 15;
const FEEL = {up: 6, upOff: 3, down: 5, downOff: 2.5};     // BPM from rest where a feel begins, and ends
const RATE_BEATS = 4;            // the rate that sets the feel is smoothed over about this many
// What the shaker plays, by step
const SHAKER = {
  plain: {2: 1, 6: 0.8, 10: 1, 14: 0.85},
  tight: {0: 0.4, 2: 1, 3: 0.4, 4: 0.55, 6: 0.95, 7: 0.45, 8: 0.4, 10: 1, 11: 0.4, 12: 0.55, 14: 0.95, 15: 0.5},
  half: {4: 0.7, 12: 0.9},
};
// A fill, on the last beat of a bar: up into the tight feel, down into the slower one
const FILL = {
  tight: [[12, 0.55, 0.9], [13, 0.65, 0.65], [14, 0.8, 0.35], [15, 1, 0]],
  plain: [[12, 0.6, 0.3], [14, 0.8, 0.6]],
  half: [[12, 0.8, 0.45], [14, 0.6, 1]],
};

const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

// The n-th note of the streak's climb: up fifteen degrees, then the top five again and again
export function bellNote(n) {
  const d = n <= BELL_TOP ? n : BELL_TOP - 4 + (n - BELL_TOP - 1) % 5;
  return BELL_FROM + 12 * Math.floor(d / 5) + SCALE[d % 5];
}

export class Band {
  constructor() {
    this.grid = [];              // [{n, t, sent}], n counts steps from the first beat; the last beat's four are predictions
    this.beatN = null;           // the last beat known, counted in beats, and when
    this.beatT = null;
    this.period = null;
    this.coasting = false;
    this.feel = 'plain';
    this.nextFeel = null;        // from the next bar on
    this.rest = null;
    this.early = [];             // [t, bpm] of the first 30 s
    this.rate = null;
    this.inRow = 0;
    this.rowStep = null;         // the last step that counted
    this.lastPocket = null;      // its step
    this.streak = false;
    this.climb = 0;
    this.lit = new Array(STEPS).fill(-Infinity);     // when each light was last lit
  }

  get playing() { return this.beatN !== null; }

  // A beat of the heart, known ahead: {t, bpm, measured, sure, coasting}: bpm
  // spaces the steps, the measured rate sets the feel. → {n, step, bar, first}
  beat({t, bpm, measured = bpm, sure = 1, coasting = false}) {
    const T = 60000 / bpm;
    let n = 0;
    if (this.playing) {
      // Beats that never came (a stalled page) are counted, so the bar goes on
      const skipped = Math.max(1, Math.round((t - this.beatT) / this.period));
      n = this.beatN + skipped;
      if (skipped === 1) this.spread(t);
    }
    // Steps still open past the new beat (it came early) are gone
    this.grid = this.grid.filter(s => s.sent || s.t < t);
    const first = !this.playing;
    [this.beatN, this.beatT, this.period, this.coasting] = [n, t, T, coasting];
    for (let j = 0; j < PER_BEAT; j++) this.grid.push({n: n * PER_BEAT + j, t: t + j * T / PER_BEAT, sent: false});
    if (this.grid.length > KEEP) this.grid.splice(0, this.grid.length - KEEP);
    this.feeling(t, measured, sure, n);
    return {n, step: (n % 4) * PER_BEAT, bar: Math.floor(n / 4), first};
  }

  // The filter's latest rate: the next beat is that far from the last
  predict(bpm) {
    if (!this.playing || !(bpm > 0)) return;
    const T = 60000 / bpm;
    if (Math.abs(T - this.period) < 1) return;
    this.period = T;
    this.spread(this.beatT + T);
  }

  // The open steps after the last beat, evenly up to the next one at `next`
  spread(next) {
    const end = (this.beatN + 1) * PER_BEAT, open = this.grid.filter(s => !s.sent && s.n > this.beatN * PER_BEAT && s.n < end);
    if (!open.length) return;
    const from = this.grid.find(s => s.n === open[0].n - 1);
    for (const s of open) s.t = from.t + (s.n - from.n) * (next - from.t) / (end - from.n);
  }

  // Which feel the next bar has, decided on the last beat of this one
  feeling(t, bpm, sure, n) {
    this.rate = this.rate === null ? bpm : this.rate + (bpm - this.rate) / RATE_BEATS;
    if (this.rest === null) {
      if (!this.coasting && sure > 0.4) this.early.push([t, bpm]);
      if (this.early.length >= REST_BEATS && t - this.early[0][0] >= REST_MS) this.rest = median(this.early.map(b => b[1]));
    }
    if (n % 4 === 0 && this.nextFeel) [this.feel, this.nextFeel] = [this.nextFeel, null];
    if (n % 4 !== 3 || this.rest === null || this.coasting) return;
    const d = this.rate - this.rest, is = this.feel;
    const want = d > (is === 'tight' ? FEEL.upOff : FEEL.up) ? 'tight' : d < -(is === 'half' ? FEEL.downOff : FEEL.down) ? 'half' : 'plain';
    if (want !== is) this.nextFeel = want;
  }

  // The bed's notes on the steps due soon, each once: [{t, kind, ...}].
  // latency: the output's, in ms
  schedule(now, latency = 0) {
    const out = [], ahead = Math.min(AHEAD_MOST_MS, Math.max(AHEAD_MS, latency + OVER_LATENCY_MS));
    this.tick(now);
    for (const s of this.grid) {
      if (s.sent || s.t >= now + ahead) continue;
      s.sent = true;
      // A page that was stalled does not play what is past
      if (s.t < now - 30) continue;
      out.push(...this.notes(s));
    }
    return out;
  }

  notes({n, t}) {
    const step = n % STEPS, bar = Math.floor(n / STEPS), out = [], beat = this.period / 1000;
    const root = ROOTS[(bar >> 1) % ROOTS.length] + (this.streak ? 12 : 0), fifth = this.streak ? 1 : 0;
    const level = bar === 0 ? 0.6 + 0.4 * step / STEPS : 1;        // the bed settles in over the first bar
    // From memory: the bass alone
    if (this.coasting) {
      if (step === 0) out.push({t, kind: 'bass', level: 0.8, midi: root, fifth: 0, dur: 2.4 * beat});
      return out;
    }
    const fill = this.nextFeel && FILL[this.nextFeel].find(f => f[0] === step), stroke = SHAKER[this.feel][step];
    if (fill) out.push({t, kind: 'fill', level: fill[1], wide: fill[2], pan: 0.12 * (step - 13.5)});
    if (stroke) out.push({t, kind: 'shaker', level: level * stroke, sharp: this.feel === 'tight' ? 1 : 0});
    if (step === 0) {
      out.push({t, kind: 'bass', level, midi: root, fifth, dur: (this.feel === 'half' ? 3.4 : this.feel === 'tight' ? 1.4 : 2.3) * beat});
    } else if (this.feel === 'tight' && (step === 6 || step === 10)) {
      out.push({t, kind: 'bass', level: 0.7 * level, midi: root + 12, fifth: 0, dur: 0.7 * beat});
    }
    return out;
  }

  // The step nearest a time: {n, t, off (ms)}, or null
  nearest(t) {
    let best = null;
    for (const s of this.grid) if (!best || Math.abs(t - s.t) < Math.abs(t - best.t)) best = s;
    if (!best || Math.abs(t - best.t) > this.period / PER_BEAT) return null;
    return {n: best.n, off: t - best.t};
  }

  // A hit of the face, made at t (its frame's capture time). → {pocket, step, offMs, streakStarts, note (the bell's, or null)}
  hit(t) {
    this.tick(t);
    const out = {pocket: false, step: null, offMs: null, streakStarts: false, note: null}, s = this.nearest(t);
    if (!s) return out;
    const step = s.n % STEPS;
    Object.assign(out, {step, offMs: s.off, pocket: Math.abs(s.off) <= POCKET_MS + 1e-6});
    if (!out.pocket) { this.inRow = 0; this.rowStep = null; return out; }
    // Over a silent bar is not in a row: a person at rest blinks every few seconds
    if (this.lastPocket !== null && s.n - this.lastPocket > STEPS) { this.inRow = 0; this.rowStep = null; }
    this.lastPocket = s.n;
    this.lit[step] = t;
    // Two drums on one step are one step in time
    if (s.n !== this.rowStep) this.inRow++;
    this.rowStep = s.n;
    if (!this.streak && this.inRow >= STREAK) {
      this.streak = out.streakStarts = true;
      this.climb = 0;
    }
    if (this.streak) out.note = bellNote(this.climb++);
    return out;
  }

  // A streak ends after a bar without a pocket hit
  tick(t) {
    if (!this.streak) return;
    const at = this.position(t);
    if (at !== null && at - this.lastPocket > STEPS) { this.streak = false; this.inRow = 0; this.climb = 0; }
  }

  // Where the playhead is at t, in steps from the first beat; null before it
  position(t) {
    const g = this.grid;
    if (!g.length || t < g[0].t) return null;
    let i = g.length - 1;
    while (i > 0 && g[i].t > t) i--;
    const next = g[i + 1]?.t ?? g[i].t + this.period / PER_BEAT;
    return g[i].n + Math.min(0.999, (t - g[i].t) / Math.max(1, next - g[i].t));
  }
}
