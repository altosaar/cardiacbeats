// Real people, offline: recorded sessions of the PURE dataset (still,
// talking, turning the head; a PNG per frame, a finger PPG beside them)
// through this page's own face worker and the root's model worker, frame by
// frame at their recorded times. Then heart.js and gestures.js are played
// over the result at 60 Hz, as the page does: how near the beats are to the
// PPG's, how long the pulse is held, and which drums sound unasked.
//
// Usage: node heartjuice/pulsekit/test/recordings.mjs --pure <PURE_raw> --keep <dir> [--sessions 09-01,09-02] [--pages 3]
// --root: the root page's own reading of the pulse, for comparison.
// The scores and samples of each session are kept in <dir>/<session>.json and
// used again if they are there. No picture is written.

import {readdir, readFile, writeFile, mkdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Heart} from '../src/heart.js';
import {Band} from '../src/band.js';
import {FaceKit} from '../src/gestures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

// The PPG's peaks: maxima of the 60 Hz wave, smoothed, at least 0.4 s apart
export function ppgPeaks(ppg) {
  const v = ppg.map((_, i) => { let s = 0, n = 0; for (let k = -4; k <= 4; k++) if (ppg[i + k]) { s += ppg[i + k][1]; n++; } return s / n; });
  const out = [];
  for (let i = 25; i < v.length - 25; i++) {
    const w = v.slice(i - 24, i + 25), lo = Math.min(...v.slice(Math.max(0, i - 60), i + 60)), hi = Math.max(...v.slice(Math.max(0, i - 60), i + 60));
    if (v[i] === Math.max(...w) && v[i] > lo + 0.5 * (hi - lo) && !(out.length && ppg[i][0] - out.at(-1) < 400)) out.push(ppg[i][0]);
  }
  return out;
}

// One session's frames [{t, rppg, sample}] and PPG through the page's logic
export function score({frames, ppg}, options = {}) {
  const heart = new Heart(options), band = new Band(), kit = new FaceKit(), beats = [], hits = [], feels = [], modes = {}, late = 60;
  let i = 0;
  const t0 = frames[0].t, end = frames.at(-1).t;
  for (let now = t0; now < end + late; now += 1000 / 60) {
    for (; i < frames.length && frames[i].t + late <= now; i++) {
      const f = frames[i];
      heart.sample(f.t, f.rppg, now);
      for (const e of kit.push(f.t, f.sample)) if (e.type === 'hit') hits.push({...e, pocket: band.hit(f.t).pocket});
    }
    for (const b of heart.advance(now)) { beats.push(b); band.beat(b); if (feels.at(-1) !== band.feel) feels.push(band.feel); }
    band.schedule(now);
    const s = heart.state(now);
    modes[s.mode] = (modes[s.mode] ?? 0) + 1 / 60;
    if (process.env.EVERY && Math.floor(now / 3000) !== Math.floor((now - 1000 / 60) / 3000)) console.log(((now - t0) / 1000).toFixed(0), s.mode, s.bpm?.toFixed(1), heart.pipe.last?.model.bpm.toFixed(1), heart.pipe.last?.model.snrDb.toFixed(1));
  }
  const peaks = ppgPeaks(ppg), rate = t => { const near = peaks.filter(p => Math.abs(p - t) < 5000), d = near.slice(1).map((p, k) => p - near[k]); return d.length > 3 ? 60000 / median(d) : NaN; };
  // Phase: each beat to the nearest PPG peak, round the period, about their own mean
  let c = 0, s = 0;
  const phase = beats.filter(b => b.t < end - 500).map(b => {
    const k = peaks.findIndex(p => p > b.t);
    if (k < 1) return null;
    return (b.t - peaks[k - 1]) / (peaks[k] - peaks[k - 1]);
  }).filter(v => v !== null);
  for (const p of phase) { c += Math.cos(2 * Math.PI * p); s += Math.sin(2 * Math.PI * p); }
  const mean = Math.atan2(s, c) / (2 * Math.PI), T = 60000 / median(peaks.map(rate).filter(Number.isFinite));
  const off = phase.map(p => { const d = p - mean; return (d - Math.round(d)) * T; });
  const err = beats.map(b => Math.abs(b.bpm - rate(b.t))).filter(Number.isFinite);
  const shown = beats.map(b => Math.abs((b.measured ?? NaN) - rate(b.t))).filter(Number.isFinite);
  return {feels, shown3: shown.filter(e => e <= 3).length / shown.length, shown6: shown.filter(e => e <= 6).length / shown.length, hits, beats, modes, first: beats.length ? (beats[0].t - t0) / 1000 : null, seconds: (end - t0) / 1000, truth: 60000 / T,
    within3: err.filter(e => e <= 3).length / err.length, within6: err.filter(e => e <= 6).length / err.length, rateErr: median(err), rateMax: Math.max(...err),
    near100: off.filter(o => Math.abs(o) <= 100).length / off.length, sd: Math.sqrt(off.reduce((a, o) => a + o * o, 0) / off.length),
    turned: frames.filter(f => f.sample && Math.abs(f.sample.yaw) > 18).length / frames.length};
}

async function run(sessions, dir, keep) {
  const {chromium} = await import('playwright'), {serve} = await import(join(ROOT, 'test', 'serve.mjs'));
  const server = await serve(ROOT), browser = await chromium.launch();
  const queue = [...sessions];
  await Promise.all(Array.from({length: Number(arg('pages', 3))}, async () => {
    for (let id; (id = queue.shift());) {
      const at = join(dir, id), pics = join(at, id), names = (await readdir(pics)).filter(f => f.endsWith('.png')).sort();
      const json = JSON.parse(await readFile([join(at, `${id}.json`), join(pics, `${id}.json`)].find(Boolean), 'utf8'));
      const ms = ns => Number(BigInt(ns) / 1000n) / 1000, zero = BigInt(names[0].match(/\d+/)[0]), times = names.map(n => 1000 + ms(BigInt(n.match(/\d+/)[0]) - zero));
      const page = await browser.newPage();
      await page.route('**/recording/*', async r => r.fulfill({body: await readFile(join(pics, names[Number(r.request().url().split('/').at(-1))])),
        contentType: 'image/png', headers: {'Cross-Origin-Resource-Policy': 'same-origin'}}));
      await page.goto(`http://localhost:${server.address().port}/heartjuice/COMMON.md`);
      const frames = await page.evaluate(async times => {
        const face = new Worker('/heartjuice/pulsekit/src/face-worker.js', {type: 'module'}), model = new Worker('/src/model-worker.js', {type: 'module'}), c = new MessageChannel();
        const samples = new Map(), rppg = new Map();
        let done = null;
        model.postMessage({port: c.port2}, [c.port2]);
        await Promise.all([new Promise((ok, no) => { face.onmessage = ({data}) => data.type === 'ready' ? ok() : no(data.message); face.postMessage({type: 'init', port: c.port1}, [c.port1]); }),
          new Promise(ok => { model.onmessage = ({data}) => { if (data.type === 'ready') ok(); }; })]);
        face.onmessage = ({data}) => { if (data.type === 'sample') samples.set(data.t, data.sample && {scores: data.sample.scores, yaw: data.sample.yaw}); if (data.type === 'done') done(); };
        model.onmessage = ({data}) => { if (data.type === 'rppg') rppg.set(data.t, Number.isFinite(data.rppg) ? data.rppg : null); };
        const load = i => i < times.length ? fetch(`/recording/${i}`).then(r => r.blob()).then(b => createImageBitmap(b)) : null;
        let next = load(0);
        for (const [i, t] of times.entries()) {
          const bitmap = await next;
          next = load(i + 1);
          await new Promise(ok => { done = ok; face.postMessage({type: 'frame', t, bitmap}, [bitmap]); });
        }
        while (rppg.size < times.length) await new Promise(ok => setTimeout(ok, 20));
        return times.map(t => ({t, rppg: rppg.get(t), sample: samples.get(t)}));
      }, times);
      await page.close();
      const ppg = json['/FullPackage'].map(p => [1000 + ms(BigInt(p.Timestamp) - zero), p.Value.waveform]);
      await writeFile(join(keep, `${id}.json`), JSON.stringify({frames, ppg}));
      console.log(`     ${id}: ${frames.length} frames`);
    }
  }));
  await browser.close();
  server.close();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = arg('pure', null), keep = arg('keep', null), ids = arg('sessions', '09-01,10-01,09-02,10-02,09-05,10-05').split(',');
  if (!keep) throw new Error('usage: recordings.mjs --pure <PURE_raw> --keep <dir> [--sessions ...]');
  await mkdir(keep, {recursive: true});
  const have = new Set((await readdir(keep)).map(f => f.replace('.json', '')));
  await run(ids.filter(i => !have.has(i)), dir, keep);
  console.log('session   s   first  beating  coasting  true BPM  rate within 3 / 6 BPM  worst  beats within 100 ms   sd    shown rate within 3 / 6   feels   hits');
  for (const id of ids) {
    const r = score(JSON.parse(await readFile(join(keep, `${id}.json`), 'utf8')), {strict: !process.argv.includes('--root')}), n = {};
    for (const h of r.hits) n[h.drum] = (n[h.drum] ?? 0) + 1;
    const p = v => `${(100 * v).toFixed(0)} %`;
    console.log(`${id}   ${r.seconds.toFixed(0)}  ${(r.first ?? NaN).toFixed(1).padStart(5)}  ${(r.modes.beating ?? 0).toFixed(0).padStart(5)} s  ${(r.modes.coasting ?? 0).toFixed(0).padStart(6)} s  ${r.truth.toFixed(0).padStart(7)}  ${p(r.within3).padStart(9)} / ${p(r.within6).padStart(5)}  ${r.rateMax.toFixed(1).padStart(10)}  ${p(r.near100).padStart(12)}  ${r.sd.toFixed(0).padStart(8)} ms   ${p(r.shown3)} / ${p(r.shown6)}   ${r.feels.join('>')}   ${JSON.stringify(n)}`);
  }
}
