// The heart's job here, on a stream of beats that are known a little ahead
// (the root's beat filter commits each up to 400 ms before it lands):
//   phase()   how far the ring has closed: 1 on every beat
//   shoot()   a release against the nearest beat, and the climb of
//             heartshots in a row
//   settle    the running rate against the resting one, -2 .. 2
// Times are performance.now() ms on the camera's clock. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

export const HEART_MS = 70, NEAR_MS = 140;
export const PLAIN = 0, NEAR = 1, HEART = 2;
export const GLOW_FROM = 3;            // heartshots in a row: the chimes glow and hum
const REST_MS = 30000;                 // the first beats, whose median rate is the resting rate
const RUN_MS = 15000, RUN_LEAST_MS = 8000;
const STEP_BPM = 3, MAX_LEVEL = 2, STICK = 0.6;   // a level gives way this many steps from its middle, not at 0.5
export const GLIDE_BEATS = 8;
const KEEP_MS = 7000;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };

export class Heart {
  constructor() { this.reset(); }

  reset() {
    this.beats = [];               // {t, T, sure, good, known, n}: known: when it was committed; T: the period then
    this.n = 0;
    this.firstAt = Infinity;
    this.streak = 0;
    this.rests = [];               // intervals of the first 30 s of good beats
    this.rest = this.running = null;
    this.runs = [];                // {t, d} good intervals of the last 15 s
    this.level = this.settle = 0;
    this.glide = null;
    this.shown = 0;
  }

  // A beat committed at `now`, to land at t. good: read from the face just
  // now, not from memory. Returns events, all of them for the moment t:
  //   beat {t, T, bpm, sure, good, n, first, streak, settle}
  //   level {t, from, to}   the room begins to change
  commit({t, bpm, sure = 1, good = true}, now = t) {
    const last = this.beats.at(-1), T = 60000 / bpm, n = this.n++, events = [];
    if (last && good && last.good) this.#rate(t, t - last.t);
    this.beats.push({t, T, sure, good, known: now, n});
    while (this.beats[0].t < t - KEEP_MS && this.beats.length > 2) this.beats.shift();
    if (!n) this.firstAt = t;
    if (this.glide) {
      const g = this.glide;
      this.settle = g.from + (g.to - g.from) * ++g.n / GLIDE_BEATS;
      if (g.n === GLIDE_BEATS) this.glide = null;
    } else if (this.rest !== null && this.running !== null) {
      const steps = (this.running - this.rest) / STEP_BPM;
      const to = Math.abs(steps - this.level) > STICK ? clamp(Math.round(steps), -MAX_LEVEL, MAX_LEVEL) : this.level;
      if (to !== this.level) {
        events.push({type: 'level', t, from: this.level, to});
        this.glide = {from: this.settle, to, n: 0};
        this.level = to;
      }
    }
    events.unshift({type: 'beat', t, T, bpm, sure, good, n, first: n === 0, streak: this.streak, settle: this.settle});
    return events;
  }

  #rate(t, d) {
    if (this.rest === null) {
      this.rests.push(d);
      if (this.rests.reduce((a, b) => a + b, 0) >= REST_MS) this.rest = 60000 / median(this.rests);
    }
    this.runs.push({t, d});
    while (this.runs[0].t <= t - RUN_MS) this.runs.shift();
    const sum = this.runs.reduce((a, r) => a + r.d, 0);
    this.running = sum >= RUN_LEAST_MS ? 60000 * this.runs.length / sum : null;
  }

  // Around `now`: {u, prev, next, sure, good}, u from 0 just after a beat to
  // 1 on the next. A beat that turns out nearer or further than the period
  // promised bends the way there, without a jump, and u still ends on it.
  // Null before the first beat has landed, and once the beats have stopped
  phase(now) {
    let i = this.beats.length - 1;
    while (i >= 0 && this.beats[i].t > now) i--;
    const prev = this.beats[i], next = this.beats[i + 1];
    if (!prev || (!next && now > prev.t + 1.5 * prev.T)) return null;
    const free = t => Math.min(0.97, (t - prev.t) / prev.T);
    let u = free(now);
    if (next) {
      const from = Math.max(prev.t, next.known), at = free(from);
      if (now >= from) u = at + (1 - at) * (now - from) / Math.max(1, next.t - from);
    }
    return {u, prev: prev.t, next: next?.t ?? prev.t + prev.T, sure: prev.sure, good: prev.good, n: prev.n};
  }

  // The beat nearest t: {off: t - beat} in ms, or null where there is none
  nearest(t) {
    if (t < this.firstAt - 1e-6 || !this.beats.length) return null;
    const last = this.beats.at(-1), times = this.beats.map(b => b.t);
    // The one after the last known, where the period puts it; none once the beats have stopped
    if (t < last.t + 1.5 * last.T) times.push(last.t + last.T);
    else return null;
    return {off: times.map(b => t - b).reduce((a, b) => Math.abs(b) < Math.abs(a) ? b : a)};
  }

  judge(t) {
    const off = this.nearest(t)?.off ?? null, far = off === null ? Infinity : Math.abs(off);
    return {off, shot: far <= HEART_MS ? HEART : far <= NEAR_MS ? NEAR : PLAIN};
  }

  // A release at t: {shot, off, climb, ended}. climb: which heartshot in a
  // row this is, 0 for any other; ended: the length of a climb this shot
  // ended. A near shot neither climbs nor ends it
  shoot(t) {
    const {shot, off} = this.judge(t), was = this.streak;
    if (shot === HEART) this.streak++;
    if (shot === PLAIN) this.streak = 0;
    return {shot, off, climb: shot === HEART ? this.streak : 0, ended: shot === PLAIN ? was : 0};
  }

  // The rate to show: over the last few beats, as single ones waver
  get rate() {
    const b = this.beats.slice(-7);
    return b.length < 2 ? (b.length ? 60000 / b[0].T : null) : 60000 * (b.length - 1) / (b.at(-1).t - b[0].t);
  }

  // Beats that have landed since the last call, for the picture
  landed(now) {
    const out = this.beats.filter(b => b.n >= this.shown && b.t <= now);
    if (out.length) this.shown = out.at(-1).n + 1;
    return out;
  }
}
