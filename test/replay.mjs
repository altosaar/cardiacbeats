// Replay a session saved with SAVE SESSION through the page's own pipeline
// (src/pipeline.js), offline: the same samples at the same arrival times,
// BeatFormer on ONNX Runtime (the vendored wasm build), the display loop at
// 60 Hz. Prints a timeline and scores the kicks against your taps, for the
// live run and for the replay.
//
// Usage: node test/replay.mjs session.json [--filter hrvMs=20,driftMs=4] [--every 5]

import {readFile} from 'node:fs/promises';
import {Pipeline} from '../src/pipeline.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : args[i + 1];
};
const file = args.find(a => a.endsWith('.json'));
if (!file) throw new Error('usage: node test/replay.mjs session.json [--filter k=v,...] [--every s]');
const filterOptions = Object.fromEntries((opt('filter', '') || '').split(',').filter(Boolean)
  .map(kv => kv.split('=')).map(([k, v]) => [k, Number(v)]));
const every = Number(opt('every', 5)) * 1000;

const root = new URL('../', import.meta.url);
const ort = await import(new URL('vendor/onnxruntime-web@1.30.0/ort.wasm.bundle.min.mjs', root));
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmBinary = await readFile(new URL('vendor/onnxruntime-web@1.30.0/ort-wasm-simd-threaded.wasm', root));
const model = await ort.InferenceSession.create(await readFile(new URL('models/beatformer_means.onnx', root)),
  {logSeverityLevel: 3});

const {meta, events} = JSON.parse(await readFile(file, 'utf8'));
console.log(`${file}: ${events.length} events`, meta?.camera ? JSON.stringify(meta.camera) : '');

let pending = null;
const pipe = new Pipeline({filter: filterOptions, onModel: means => {
  pending = model.run({means: new ort.Tensor('float32', means, [1, 300, 3])});
}});

// Kicks against taps: each tap's offset to the nearest kick within half a period
function score(taps, kicks) {
  const off = [];
  for (const t of taps) {
    let i = kicks.findIndex(k => k > t);
    if (i < 0) i = kicks.length;
    const cands = [kicks[i - 1], kicks[i]].filter(k => k !== undefined);
    if (!cands.length) continue;
    const k = cands.reduce((a, b) => Math.abs(a - t) < Math.abs(b - t) ? a : b);
    const gap = (kicks[i] ?? k) - (kicks[i - 1] ?? k) || 800;
    if (Math.abs(t - k) <= gap / 2) off.push(t - k);
  }
  const n = off.length, mean = off.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(off.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const within = d => off.filter(o => Math.abs(o - mean) <= d).length / n;
  return n ? `${n} taps: tap − kick ${mean.toFixed(0)} ± ${sd.toFixed(0)} ms, ` +
    `${(100 * within(50)).toFixed(0)} % within 50 ms of the mean, ${(100 * within(100)).toFixed(0)} % within 100 ms` : 'no taps';
}

const rate = (times, from, to) => {
  const d = times.filter(t => t >= from && t < to).map((t, i, a) => t - a[i - 1]).slice(1).filter(v => v > 300 && v < 1500).sort((a, b) => a - b);
  return d.length >= 3 ? 60000 / d[d.length >> 1] : NaN;
};
const f = (v, d = 1) => Number.isFinite(v) ? v.toFixed(d) : '-';

const t0 = events[0].now, liveKicks = [], tapTimes = [], kicks = [];
const rows = [];
let now = t0, nextRow = t0 + every;
for (const e of events) {
  for (; now < e.now; now += 1000 / 60) {
    for (const tick of pipe.advance(now)) kicks.push(tick.tPlay);
    if (now >= nextRow) {
      const c = pipe.filter.state(now), l = pipe.last, s = pipe.fusion.stats();
      rows.push([((now - t0) / 1000).toFixed(0), l ? `${f(l.bf.bpm)}/${f(l.bf.snrDb)}` : '-', l ? `${f(l.pos.bpm)}/${f(l.pos.snrDb)}` : '-',
        l ? (l.gate.good ? 'good' : 'FAIL') : '-', c.haveRate ? f(c.bpm) : '-', c.haveRate ? f(c.sigmaPhaseMs, 0) : '-',
        c.haveRate ? `${c.beatsUsed}/${c.beatsOutliers}` : '-', f(rate(tapTimes, now - 10000, now)), f(rate(kicks, now - 10000, now)),
        `${f(s.sdBf, 0)}/${f(s.sdPos, 0)}/${f(s.posOffset, 0)}`]);
      nextRow += every;
    }
  }
  if (e.k === 's') pipe.sample(e.t, e.m ? {model: e.m, pos: e.p} : null, e.now);
  else if (e.k === 'r') pipe.rppg(pending ? (await pending).rppg.data : null, e.now), pending = null;
  else if (e.k === 't') { pipe.tap(e.t); tapTimes.push(e.t); }
  else if (e.k === 'k') liveKicks.push(e.t);
}

const head = ['t s', 'BF bpm/snr', 'POS bpm/snr', 'gate', 'filter bpm', '± ms', 'used/outl', 'tap bpm', 'kick bpm', 'sd BF/POS/off'];
const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
for (const r of [head, ...rows]) console.log(r.map((v, i) => String(v).padStart(w[i])).join('  '));
const shift = kicks.length && liveKicks.length ? Math.max(...liveKicks.map(k => Math.min(...kicks.map(r => Math.abs(r - k))))) : NaN;
console.log(`live:   ${liveKicks.length} kicks; ${score(tapTimes, liveKicks)}`);
console.log(`replay vs live: largest kick shift ${f(shift, 1)} ms`);
console.log(`replay: ${kicks.length} kicks; ${score(tapTimes, kicks)}${Object.keys(filterOptions).length ? ` (filter ${JSON.stringify(filterOptions)})` : ''}`);
