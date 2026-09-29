// Node test: run each clock mode against the same simulated stream and report
// continuity, timing error vs the true beats, coasting and re-lock behaviour.
//
// Usage: node test/beatclock-sim.mjs [seconds=300] [reliable=0.6] [seed=7] [--trace]
import { createBeatClock } from '../beatclock.js';
import { createSim } from '../proto/sim.js';

const MODES = ['raw', 'hold', 'ema', 'kalman'];
const SECONDS = Number(process.argv[2] ?? 300);
const RELIABLE = Number(process.argv[3] ?? 0.6);
const SEED = Number(process.argv[4] ?? 7);

function run(mode, { seconds = SECONDS, reliableFrac = RELIABLE, seed = SEED, stepAtS = 150, stepBpm = 20, dropoutAtS = 60, dropoutS = 12 } = {}) {
  const sim = createSim({ seed, reliableFrac });
  const clock = createBeatClock({ mode });
  const dt = 1000 / 30;
  const truth = [], ticks = [], quality = []; // quality: {t, good}
  let stepped = false, dropped = false;
  const bpmTrace = []; // {t, clock, truth}
  for (let t = 0; t <= seconds * 1000; t += dt) {
    if (!stepped && t >= stepAtS * 1000) { sim.stepRate(stepBpm); stepped = true; }
    if (!dropped && t >= dropoutAtS * 1000) { sim.forceDropout(dropoutS * 1000); dropped = true; }
    const { events, truth: tb, good } = sim.step(t);
    truth.push(...tb);
    quality.push({ t, good });
    for (const e of events) {
      if (e.type === 'beat') clock.onBeat(e);
      else clock.onRate(e);
    }
    const { ticks: out } = clock.advance(t);
    for (const k of out) ticks.push({ ...k, tEmit: t, good });
    const s = clock.state();
    if (t % 1000 < dt) bpmTrace.push({ t, clock: s.bpm, truth: sim.trueBpm(t), status: s.status, sigma: s.sigmaBpm });
  }
  return { truth, ticks, quality, bpmTrace, sim };
}

function nearest(sorted, x) {
  let lo = 0, hi = sorted.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < x) lo = mid + 1; else hi = mid; }
  const c = [sorted[lo], sorted[lo - 1]].filter((v) => v !== undefined);
  return c.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b), c[0]);
}
const stats = (a) => {
  if (!a.length) return { n: 0, mean: NaN, sd: NaN, p95: NaN };
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  const sd = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, a.length - 1));
  const abs = a.map(Math.abs).sort((x, y) => x - y);
  return { n: a.length, mean: m, sd, p95: abs[Math.floor(0.95 * (abs.length - 1))] };
};
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');

console.log(`seconds=${SECONDS} reliable=${RELIABLE} seed=${SEED}  (+${20} BPM step at 150 s, forced 12 s dropout at 60 s)\n`);
console.log('mode    ticks/min truth/min coverage extras/min  err good: mean±sd p95   err bad: mean±sd p95   maxgap(periods)  relock(beats)  step→3BPM(s)');
for (const mode of MODES) {
  const { truth, ticks, bpmTrace } = run(mode);
  const startEval = 12000; // skip warm-up (spectral window 6 s + init)
  const T = truth.filter((t) => t > startEval);
  const K = ticks.filter((k) => k.tTick > startEval);
  const minutes = (SECONDS * 1000 - startEval) / 60000;
  const errGood = [], errBad = [];
  let extras = 0;
  for (const k of K) {
    const nt = nearest(truth, k.tTick);
    const e = k.tTick - nt;
    if (Math.abs(e) > 150) { extras++; continue; }
    (k.good ? errGood : errBad).push(e);
  }
  const sortedTicks = K.map((k) => k.tTick).sort((a, b) => a - b);
  let covered = 0;
  for (const t of T) if (Math.abs(nearest(sortedTicks, t) - t) <= 150) covered++;
  let maxGap = 0;
  for (let i = 1; i < sortedTicks.length; i++) maxGap = Math.max(maxGap, sortedTicks[i] - sortedTicks[i - 1]);
  const period = 60000 / 72;
  // Re-lock: after the forced dropout ends (72 s), reliable beats until |err| ≤ 50 ms.
  let relock = NaN;
  const after = K.filter((k) => k.tTick > 72000 && k.good).sort((a, b) => a.tTick - b.tTick);
  for (let i = 0; i < after.length; i++) {
    if (Math.abs(after[i].tTick - nearest(truth, after[i].tTick)) <= 50) { relock = i; break; }
  }
  // Step response: seconds after 150 s until the clock bpm is within 3 of truth and stays for 3 s.
  let stepT = NaN;
  for (let i = 0; i < bpmTrace.length; i++) {
    const p = bpmTrace[i];
    if (p.t < 150000) continue;
    const ok = bpmTrace.slice(i, i + 3).every((q) => Math.abs(q.clock - q.truth) <= 3);
    if (ok) { stepT = (p.t - 150000) / 1000; break; }
  }
  const g = stats(errGood), b = stats(errBad);
  console.log(
    `${mode.padEnd(7)} ${(K.length / minutes).toFixed(1).padStart(8)} ${(T.length / minutes).toFixed(1).padStart(9)} ` +
    `${(100 * covered / T.length).toFixed(0).padStart(7)}% ${(extras / minutes).toFixed(1).padStart(9)}   ` +
    `${f1(g.mean).padStart(6)}±${f1(g.sd).padEnd(5)} ${f1(g.p95).padStart(5)}   ` +
    `${f1(b.mean).padStart(6)}±${f1(b.sd).padEnd(5)} ${f1(b.p95).padStart(5)}   ` +
    `${(maxGap / period).toFixed(1).padStart(10)}       ${String(relock).padStart(6)}        ${f1(stepT).padStart(6)}`
  );
}

if (process.argv.includes('--trace')) {
  const { bpmTrace } = run('kalman');
  console.log('\nkalman trace (t s, clock bpm, σ, truth, status)');
  for (const p of bpmTrace) if (p.t % 5000 < 40) console.log(`${(p.t / 1000).toFixed(0).padStart(4)} ${f1(p.clock).padStart(6)} ±${f1(p.sigma).padEnd(4)} ${f1(p.truth).padStart(6)} ${p.status}`);
}
