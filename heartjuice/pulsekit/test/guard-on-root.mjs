// What would pulsekit's guard on the beat filter do to the ROOT page? Offline,
// from outside: the root's src/pipeline.js as it is, against the same with
//   a  a window that fails the gate does not reach the filter (it coasts)
//   p  the kick's rate held within ±priorRange of the last good window's
// alone and together, on recorded people against a finger PPG, on a camera
// session of strong.y4m, and on test/sim.js's simulated heart.
//
// Usage: node heartjuice/pulsekit/test/guard-on-root.mjs --keep <dir of recordings.mjs> [--strong <camera-session.json>] [--each]
//
// Every recording is run from four starts, 0 to 0.75 s apart, since the
// windows fall on a 1 s grid and a single run hangs on where. The PPG's lag
// behind the face is taken from the windows' own peaks, once per session and
// the same for every variant, so no variant is flattered by its own mean.

import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Pipeline} from '../../../src/pipeline.js';
import {createBeatFilter} from '../../../src/beatfilter.js';
import {createBeats, judge} from '../../../src/beats.js';
import {analyse, peaks as wavePeaks, FS} from '../../../src/signal.js';
import {LENGTH} from '../../../src/window.js';
import {rng, simulate} from '../../../test/sim.js';
import {ppgPeaks} from './recordings.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const VARIANTS = {
  'root': {}, 'a': {a: true}, 'a+p.10': {a: true, p: 0.1}, 'a+p.06': {a: true, p: 0.06}, 'p.10 only': {p: 0.1}, 'p.06 only': {p: 0.06},
};
const KINDS = {still: ['09-01', '10-01'], talking: ['01-02', '05-02', '08-02', '09-02', '10-02'], head: ['09-05', '10-05']};
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const pc = v => `${(100 * v).toFixed(0)}`.padStart(3);
const LATE_MS = 60;

class Guarded extends Pipeline {
  constructor({a = false, p = null}, seen) { super({filter: p ? {priorRange: p} : {}}); this.a = a; this.seen = seen; }
  update() {
    const tEnd = this.win.t.at(-1);
    if (this.a) {
      const model = analyse(this.win.modelSignal()), gate = judge(model);
      if (!gate.good) { this.last = {model, gate, tEnd}; this.seen?.push(this.last); return; }
    }
    super.update();
    this.seen?.push({...this.last, t0: this.win.t[0]});
  }
}

// samples: [{t, r, now}] → {kicks: [{t, bpm, good}], windows}
function play(samples, variant) {
  const windows = [], pipe = new Guarded(variant, windows), kicks = [];
  let i = 0;
  for (let now = samples[0].now; now < samples.at(-1).now; now += 1000 / 60) {
    for (; i < samples.length && samples[i].now <= now; i++) pipe.sample(samples[i].t, samples[i].r, samples[i].now);
    for (const k of pipe.advance(now)) kicks.push({t: k.tPlay, bpm: k.bpm, good: pipe.last.gate.good});
  }
  return {kicks, windows};
}
// The longest time without a good window once the kicks run, s
function drought(windows) {
  let last = null, most = 0;
  for (const w of windows) { if (last !== null) most = Math.max(most, w.tEnd - last); if (w.gate.good) last = w.tEnd; }
  return most / 1000;
}
// The longest run of kicks further than `off` BPM from the truth, s
function wrongRun(kicks, off = 6) {
  let from = null, most = 0;
  kicks.forEach((k, i) => {
    if (Math.abs(k.err) > off) { from ??= k.t; most = Math.max(most, (kicks[i + 1]?.t ?? k.t + 60000 / k.bpm) - from); } else from = null;
  });
  return most / 1000;
}
const wrap = (d, T) => d - T * Math.round(d / T);

async function recordings(keep) {
  const table = [];
  for (const [kind, ids] of Object.entries(KINDS)) for (const id of ids) {
    const {frames, ppg} = JSON.parse(await readFile(join(keep, `${id}.json`), 'utf8')), truth = ppgPeaks(ppg);
    const rate = t => { const near = truth.filter(p => Math.abs(p - t) < 5000), d = near.slice(1).map((p, k) => p - near[k]); return d.length > 3 ? 60000 / median(d) : NaN; };
    // Offset of t from the PPG's beats, about the nearest one, with the interval there
    const offset = t => { const k = truth.findIndex(p => p > t); if (k < 1) return null; const T = truth[k] - truth[k - 1]; return T > 1700 ? null : {d: wrap(t - truth[k - 1], T), T}; };
    const all = frames.map(f => ({t: f.t, r: f.rppg, now: f.t + LATE_MS}));
    // The lag: the peaks deep in good windows whose rate is right
    const deep = play(all, {}).windows.filter(w => w.gate.good && Math.abs(w.model.bpm - rate((w.t0 + w.tEnd) / 2)) < 3)
      .flatMap(w => wavePeaks(w.model.filtered, w.t0, w.model.bpm).filter(t => t > w.t0 + 1500 && t < w.tEnd - 3000)).map(offset).filter(Boolean);
    const c = mean(deep.map(o => Math.cos(2 * Math.PI * o.d / o.T))), s = mean(deep.map(o => Math.sin(2 * Math.PI * o.d / o.T)));
    const lag = Math.atan2(s, c) / (2 * Math.PI) * mean(deep.map(o => o.T));
    for (const [name, variant] of Object.entries(VARIANTS)) for (const start of [0, 8, 15, 23]) {
      const {kicks, windows} = play(all.slice(start), variant);
      const k = kicks.map(k => ({...k, err: k.bpm - rate(k.t)})).filter(k => Number.isFinite(k.err));
      const off = kicks.map(k => offset(k.t)).filter(Boolean).map(o => Math.abs(wrap(o.d - lag, o.T)));
      table.push({kind, id, name, r3: mean(k.map(k => +(Math.abs(k.err) <= 3))), r6: mean(k.map(k => +(Math.abs(k.err) <= 6))), n50: mean(off.map(o => +(o <= 50))), n100: mean(off.map(o => +(o <= 100))),
        run: wrongRun(k), max: Math.max(...k.map(k => Math.abs(k.err))), weak: mean(kicks.map(k => +!k.good)), dry: drought(windows),
        bad: mean(windows.filter(w => w.gate.good).map(w => +(Math.abs(w.model.bpm - rate(w.tEnd - 5000)) > 6)))});
    }
  }
  const line = (label, name, r) => console.log(`${label.padEnd(16)} ${name.padEnd(10)} ${pc(mean(r.map(x => x.r3)))} / ${pc(mean(r.map(x => x.r6)))}      ${pc(mean(r.map(x => x.n50)))} / ${pc(mean(r.map(x => x.n100)))}       ${mean(r.map(x => x.run)).toFixed(1).padStart(4)} (${Math.max(...r.map(x => x.run)).toFixed(1).padStart(4)})      ${Math.max(...r.map(x => x.max)).toFixed(0).padStart(3)}      ${pc(mean(r.map(x => x.weak)))} %, ${Math.max(...r.map(x => x.dry)).toFixed(0)} s      ${pc(mean(r.map(x => x.bad)))} %`);
  console.log('PURE             variant    rate in 3 / 6 %  beat in 50 / 100 %  wrong run s mean (worst)  worst BPM  kicks after a failed window, longest without a good one   good windows > 6 BPM off');
  const groups = {...KINDS, 'all nine': Object.values(KINDS).flat()};
  if (process.argv.includes('--each')) for (const id of groups['all nine']) groups[id] = [id];
  for (const [label, ids] of Object.entries(groups)) for (const name of Object.keys(VARIANTS)) line(label, name, table.filter(x => ids.includes(x.id) && x.name === name));
}

async function strong(path) {
  const all = JSON.parse(await readFile(path, 'utf8')).events.filter(e => e.k === 's').map(e => ({t: e.t, r: e.r ?? null, now: e.now}));
  console.log(`\nstrong.y4m, ${((all.at(-1).t - all[0].t) / 1000).toFixed(0)} s of the fake camera, truth 72; four starts\nvariant     kick rate BPM   within 3 / 6 %   wrong run s   kicks after a failed window, longest without a good one   good windows' rate`);
  for (const [name, variant] of Object.entries(VARIANTS)) {
    const runs = [0, 8, 15, 23].map(start => { const {kicks, windows} = play(all.slice(start), variant); return {k: kicks.map(k => ({...k, err: k.bpm - 72})), windows}; });
    const k = runs.flatMap(r => r.k), g = runs.flatMap(r => r.windows).filter(w => w.gate.good).map(w => w.model.bpm);
    console.log(`${name.padEnd(10)} ${Math.min(...k.map(x => x.bpm)).toFixed(0).padStart(4)} to ${Math.max(...k.map(x => x.bpm)).toFixed(0).padEnd(4)}   ${pc(mean(k.map(x => +(Math.abs(x.err) <= 3))))} / ${pc(mean(k.map(x => +(Math.abs(x.err) <= 6))))}      ${Math.max(...runs.map(r => wrongRun(r.k))).toFixed(1).padStart(5)}         ${pc(mean(k.map(x => +!x.good)))} %, ${Math.max(...runs.map(r => drought(r.windows))).toFixed(0)} s        ${Math.min(...g).toFixed(0)} to ${Math.max(...g).toFixed(0)}`);
  }
}

// test/sim.js's heart, with any course of the rate and any windows failing
// (that function takes neither). Failed windows time their beats ± badMs
function heart(seed, variant, {rate, fails = () => false, badMs = 8}) {
  const randn = rng(seed), truth = [];
  for (let t = 0; t < 70000;) { truth.push(t); t += 60000 / rate(t) + 15 * randn(); }
  const filter = createBeatFilter(variant.p ? {priorRange: variant.p} : {}), beats = createBeats(filter), events = [];
  for (let tEnd = 10000; tEnd < 70000; tEnd += 1000) {
    const t0 = tEnd - (LENGTH - 1) * 1000 / FS, bad = fails(tEnd), inWin = truth.filter(t => t >= t0 - 500 && t <= tEnd + 500);
    const jit = inWin.map(t => (bad ? Math.max(badMs, tEnd - t < 3000 ? 25 : 0) : tEnd - t < 3000 ? 25 : 8) * randn());
    const filtered = Float64Array.from({length: LENGTH}, (_, i) => { const t = t0 + i * 1000 / FS; return inWin.reduce((s, b, k) => s + Math.exp(-0.5 * ((t - b - jit[k]) / 120) ** 2), 0) - 0.4; });
    const span = inWin.filter(t => t >= t0);
    events.push({at: tEnd + 150, w: {t0, tEnd, model: {bpm: 60000 * (span.length - 1) / (span.at(-1) - span[0]), snrDb: bad ? 0 : 5, filtered}}});
  }
  const kicks = [];
  let e = 0;
  for (let now = 0; now < 70000; now += 1000 / 60) {
    while (e < events.length && events[e].at <= now) { const {w} = events[e++]; if (!variant.a || judge(w.model).good) beats.onWindow(w); }
    for (const k of filter.advance(now)) kicks.push({t: k.tPlay, bpm: k.bpm, off: k.tPlay - truth.reduce((b, u) => Math.abs(u - k.tPlay) < Math.abs(b - k.tPlay) ? u : b)});
  }
  return kicks.map(k => ({...k, err: k.bpm - rate(k.t)}));
}

function ramps() {
  const go = (from, to, a, b) => t => from + (to - from) * Math.min(1, Math.max(0, (t - a) / (b - a)));
  const up = go(65, 88, 15000, 55000), second = t => (t / 1000) % 2 === 1, hole = t => t > 25000 && t <= 40000;
  const COURSES = {
    'sim.js: 65 to 88 in 40 s': {rate: up, to: 55000},
    '88 to 65 in 40 s': {rate: go(88, 65, 15000, 55000), to: 55000},
    '65 to 88 in 15 s': {rate: go(65, 88, 25000, 40000), from: 25000, to: 45000},
    '88 to 65 in 15 s': {rate: go(88, 65, 25000, 40000), from: 25000, to: 45000},
    '40 s up, every 2nd window fails': {rate: up, fails: second, to: 55000},
    '… and its beats are ± 120 ms': {rate: up, fails: second, badMs: 120, to: 55000},
    '40 s up, no good window 25-40 s': {rate: up, fails: hole, to: 55000},
    '… and its beats are ± 120 ms ': {rate: up, fails: hole, badMs: 120, to: 55000},
  };
  // The copy is test/sim.js's heart
  for (const seed of [1, 2, 3]) {
    const mine = heart(seed, {}, COURSES['sim.js: 65 to 88 in 40 s']).filter(k => k.t > 20000 && k.t < 55000), theirs = simulate(seed).ramp;
    if (mine.length !== theirs.n || Math.abs(mean(mine.map(k => k.off)) - theirs.mean) > 1e-6) throw new Error('not the heart of test/sim.js');
  }
  console.log('\nSimulated heart, 20 seeds, over the change: kick - beat in ms, mean ± sd (+ late), share within 100 ms, worst rate error BPM, longest run > 6 BPM off');
  for (const [label, course] of Object.entries(COURSES)) for (const [name, variant] of Object.entries(VARIANTS)) {
    const runs = Array.from({length: 20}, (_, i) => heart(i + 1, variant, course).filter(k => k.t > (course.from ?? 20000) && k.t < course.to)), k = runs.flat(), m = mean(k.map(x => x.off));
    console.log(`${label.padEnd(33)} ${name.padEnd(10)} ${m.toFixed(0).padStart(5)} ± ${Math.sqrt(mean(k.map(x => (x.off - m) ** 2))).toFixed(0).padEnd(4)} ${pc(mean(k.map(x => +(Math.abs(x.off) <= 100))))} %   ${Math.max(...k.map(x => Math.abs(x.err))).toFixed(1).padStart(5)}   ${Math.max(...runs.map(r => wrongRun(r))).toFixed(1)} s`);
  }
}

const parts = arg('only', 'pure,strong,ramps').split(',');
if (parts.includes('pure') && arg('keep', null)) await recordings(arg('keep'));
if (parts.includes('strong') && arg('strong', null)) await strong(arg('strong'));
if (parts.includes('ramps')) ramps();
