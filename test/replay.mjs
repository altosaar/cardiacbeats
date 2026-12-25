// Replay a session saved with SAVE THE SESSION through the page's own pipeline
// (src/pipeline.js), offline: the same samples (ME-rPPG's output per frame,
// as recorded) at the same arrival times, the display loop at 60 Hz. Prints
// a timeline and scores the kicks against your taps, for the live run and
// for the replay. Version 2 sessions (ME-rPPG + POS, commit bcaa5ef) replay
// on ME-rPPG alone, so their kicks differ from the live ones; version 1
// (BeatFormer) sessions replay at commit 9ce77ee.
//
// Usage: node test/replay.mjs session.json [--filter hrvMs=20,driftMs=4] [--every 5]

import {readFile} from 'node:fs/promises';
import {Pipeline, SESSION_VERSION} from '../src/pipeline.js';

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

const {version, meta, events} = JSON.parse(await readFile(file, 'utf8'));
if (version !== SESSION_VERSION && version !== 2) {
  throw new Error(`${file}: session version ${version}; this pipeline replays versions 2 and ${SESSION_VERSION} ` +
    '(ME-rPPG). Version 1 sessions (BeatFormer) replay at commit 9ce77ee');
}
if (version === 2) console.log('version 2 session (ME-rPPG + POS): POS is ignored, so the replayed kicks differ from the live ones');
console.log(`${file}: ${events.length} events`, meta?.camera ? JSON.stringify(meta.camera) : '');

const pipe = new Pipeline({filter: filterOptions, offset: meta?.offset});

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
      rows.push([((now - t0) / 1000).toFixed(0), l ? `${f(l.model.bpm)}/${f(l.model.snrDb)}` : '-',
        l ? (l.gate.good ? 'good' : 'FAIL') : '-', c.haveRate ? f(c.bpm) : '-', c.haveRate ? f(c.sigmaPhaseMs, 0) : '-',
        c.haveRate ? `${c.beatsUsed}/${c.beatsOutliers}` : '-', f(rate(tapTimes, now - 10000, now)), f(rate(kicks, now - 10000, now)),
        `${f(s.sdModel, 0)}/${f(s.sdStream, 0)}/${f(s.streamOffset, 0)}`]);
      nextRow += every;
    }
  }
  if (e.k === 's') pipe.sample(e.t, Number.isFinite(e.r) ? e.r : null, e.now);
  else if (e.k === 't') { pipe.tap(e.t); tapTimes.push(e.t); }
  else if (e.k === 'p') { pipe.pinch(e.t); tapTimes.push(e.t); }
  else if (e.k === 'k') liveKicks.push(e.t);
}

const head = ['t s', 'ME bpm/snr', 'gate', 'filter bpm', '± ms', 'used/outl', 'tap bpm', 'kick bpm', 'sd edge/stream/off'];
const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
for (const r of [head, ...rows]) console.log(r.map((v, i) => String(v).padStart(w[i])).join('  '));
const shift = kicks.length && liveKicks.length ? Math.max(...liveKicks.map(k => Math.min(...kicks.map(r => Math.abs(r - k))))) : NaN;
console.log(`live:   ${liveKicks.length} kicks; ${score(tapTimes, liveKicks)}`);
console.log(`replay vs live: largest kick shift ${f(shift, 1)} ms`);
console.log(`replay: ${kicks.length} kicks; ${score(tapTimes, kicks)}${Object.keys(filterOptions).length ? ` (filter ${JSON.stringify(filterOptions)})` : ''}`);
