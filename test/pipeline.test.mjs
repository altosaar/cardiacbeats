// node --test test/*.test.mjs
//
// Golden vectors: the signal path from the BeatFormer repo
// (export/golden_synthetic.json, spec §5), ME-rPPG's crop and output from
// cv2 and ONNX Runtime (golden_merppg.json, tools/golden-merppg.py); the
// skin means and the 30 Hz window; and the fusion on a simulated heart
// whose rate climbs while two noisy sources report its beats.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {detrended, bandpass, czHr, analyse, peaks, FS} from '../src/signal.js';
import {skinMeans, cropBox, faceBox, areaResize, MODEL_SIZE} from '../src/roi.js';
import {createMerppg} from '../src/merppg.js';
import {SampleWindow, LENGTH} from '../src/window.js';
import {TapScore} from '../src/taps.js';
import {createBeatFilter} from '../src/beatfilter.js';
import {createFusion} from '../src/fusion.js';
import {simulate, rng} from './sim.js';

const root = new URL('../', import.meta.url);
const golden = JSON.parse(await readFile(new URL('test/fixtures/golden_synthetic.json', root)));
const goldenMe = JSON.parse(await readFile(new URL('test/fixtures/golden_merppg.json', root)));
const maxAbs = (a, b) => Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i])));
const scale = a => Math.max(...Array.from(a, Math.abs));

test('detrend, band-pass and HR match the Python pipeline', () => {
  const det = detrended(golden.rppg_onnx);
  assert.ok(maxAbs(det, golden.detrended) <= 1e-6 * scale(golden.detrended), 'detrended');
  const filtered = bandpass(det);
  assert.ok(maxAbs(filtered, golden.filtered) <= 1e-6 * scale(golden.filtered), 'filtered');
  assert.ok(Math.abs(czHr(filtered) - golden.hr_bpm) <= 0.1, `hr ${czHr(filtered)}`);
});

// ME-rPPG on the vendored ONNX Runtime Web, through merppg.js as the page runs it
async function merppg() {
  const ort = await import(new URL('vendor/onnxruntime-web@1.30.0/ort.wasm.bundle.min.mjs', root));
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  ort.env.wasm.wasmBinary = await readFile(new URL('vendor/onnxruntime-web@1.30.0/ort-wasm-simd-threaded.wasm', root));
  const dir = new URL('models/merppg/', root);
  const session = await ort.InferenceSession.create(await readFile(new URL('model.onnx', dir)), {logSeverityLevel: 3});
  const layout = JSON.parse(await readFile(new URL('state-layout.json', dir)));
  const bin = await readFile(new URL('state.bin', dir));
  return createMerppg(ort, session, layout, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
}

const goldenFrames = (() => {
  const u8 = Buffer.from(goldenMe.frames, 'base64'), n = MODEL_SIZE * MODEL_SIZE * 3;
  return Array.from({length: u8.length / n}, (_, k) => Float32Array.from(u8.subarray(k * n, (k + 1) * n), v => v / 255));
})();

test('ME-rPPG on ONNX Runtime Web matches ONNX Runtime (Python), fixed and jittered frame times', async () => {
  const m = await merppg();
  for (const [name, dts] of [['out_fixed_dt', goldenFrames.map(() => 1 / 30)], ['out_jittered_dt', goldenMe.dts]]) {
    m.reset();
    let t = 1000;
    const out = [];
    for (const [k, crop] of goldenFrames.entries()) {
      if (k) t += 1000 * dts[k];
      out.push(await m.step(t, crop));
    }
    // merppg.js negates the output
    const want = goldenMe[name].map(v => -v);
    const rel = maxAbs(out, want) / scale(want);
    assert.ok(rel <= 1e-3, `${name}: relative diff ${rel}`);
  }
});

test('ME-rPPG starts over after a 0.2 s gap, as the window does', async () => {
  const m = await merppg();
  const first = await m.step(0, goldenFrames[0]);
  await m.step(33, goldenFrames[1]);
  assert.equal(await m.step(300, goldenFrames[0]), first);
});

test('face crop: the landmarks bounding box, cv2 INTER_AREA to 36×36', () => {
  const {w, h, rgb} = goldenMe.patch, src = Buffer.from(rgb, 'base64'), rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([src[3 * i], src[3 * i + 1], src[3 * i + 2], 255], 4 * i);
  const out = areaResize(rgba, w, h);
  assert.ok(maxAbs(out, goldenMe.area) <= 1e-6, `max diff ${maxAbs(out, goldenMe.area)}`);
  // Python's round() (halves to even); points at 0 or less left out; inside the frame
  const box = faceBox([{x: 0.25, y: 0.5}, {x: 0.75, y: 1.2}, {x: -0.1, y: 0.3}], 2 * 101, 200);
  assert.deepEqual(box, {x: 50, y: 60, w: 102, h: 140});
});

test('skin means: the mean colour of the unmasked pixels', () => {
  // 2 pixels: one masked (0), one skin (10, 20, 30)
  const m = skinMeans(Uint8ClampedArray.from([0, 0, 0, 255, 10, 20, 30, 255]));
  assert.deepEqual(m.pos, [10, 20, 30]);
  assert.equal(m.skin, 0.5);
});

test('crop box: square of the first frame, ×1.2, inside the frame', () => {
  const pts = [[100, 100], [199, 249]];
  const first = {w: 100, h: 150};
  assert.deepEqual(cropBox(pts, first, 640, 480), {x: 60, y: 85, side: 180});
  assert.deepEqual(cropBox(pts.map(([x, y]) => [x + 500, y]), first, 640, 480), {x: 460, y: 85, side: 180});
});

test('window: exact 30 Hz grid from jittered frames, restarts on a gap', () => {
  const w = new SampleWindow();
  const s = v => ({model: [v], pos: [v, v, v]});
  let t = 1000;
  for (let i = 0; i < 400; i++) {
    t += 1000 / 30 + (i % 2 ? 6 : -6);
    w.push(t, s(t));
  }
  assert.equal(w.t.length, LENGTH);
  assert.ok(Math.abs(w.t[1] - w.t[0] - 1000 / 30) < 1e-9);
  assert.ok(Math.abs(w.model.at(-1)[0] - w.t.at(-1)) < 1e-6, 'linear in t');
  assert.equal(w.push(t + 250, s(0)).restarted, true);
  assert.equal(w.t.length, 1);
});

test('window: no face for over 0.5 s restarts', () => {
  const w = new SampleWindow();
  w.push(0, {model: [1], pos: [1, 1, 1]});
  assert.equal(w.push(400, null).restarted, false);
  assert.equal(w.push(600, null).restarted, true);
});

test('peaks: one per beat of a sinusoid, timed between samples', () => {
  const bpm = 72, x = Float64Array.from({length: LENGTH}, (_, i) => Math.cos(2 * Math.PI * bpm / 60 * (i / FS - 0.123)));
  const p = peaks(x, 0, bpm);
  assert.equal(p.length, 12);
  for (const [k, t] of p.entries()) assert.ok(Math.abs(t - (123 + k * 60000 / bpm)) < 5, `${t}`);
});

test('taps: offset to the nearest kick and the tap rate', () => {
  const taps = new TapScore();
  for (let k = 0; k < 10; k++) taps.tick(1000 + k * 800);
  for (let k = 0; k < 8; k++) taps.tap(1030 + k * 800);
  const s = taps.stats();
  assert.equal(s.n, 8);
  assert.ok(Math.abs(s.mean - 30) < 1e-9);
  assert.ok(Math.abs(s.bpm - 75) < 1e-9);
});

// Run a filter over beats [{at, t, sd}] (arrival time, beat time), ticking
// at 60 Hz; returns the kicks
function run(filter, events, until) {
  const ticks = [];
  events.sort((a, b) => a.at - b.at);
  let e = 0;
  for (let now = 0; now < until; now += 1000 / 60) {
    while (e < events.length && events[e].at <= now) filter.addBeat(events[e].t, events[e].sd, 'x'), e++;
    for (const tick of filter.advance(now)) ticks.push(tick.tPlay);
  }
  return ticks;
}

test('beat filter: exact beats a second late, out of order, still give exact kicks', () => {
  const T = 800, truth = Array.from({length: 60}, (_, i) => i * T);
  const filter = createBeatFilter();
  filter.setRate(75, 2);
  // Every other beat arrives 1 s late, after the next one
  const events = truth.map((t, i) => ({at: t + (i % 2 ? 1000 : 100), t, sd: 1}));
  const ticks = run(filter, events, 45000).filter(t => t > 10000);
  assert.ok(ticks.length > 40);
  for (const t of ticks) assert.ok(Math.abs(t - Math.round(t / T) * T) < 3, `${t}`);
});

// 65 → 90 BPM, linear in BPM, so the period's change per beat shrinks: a
// few ms of lag remain (26 ms without the slope state)
test('beat filter: follows a steady climb without lag', () => {
  const truth = [];
  for (let t = 0; t < 60000;) { truth.push(t); t += 60000 / (65 + 25 * t / 60000); }
  const filter = createBeatFilter();
  filter.setRate(65, 2);
  const ticks = run(filter, truth.map(t => ({at: t + 200, t, sd: 5})), 58000).filter(t => t > 15000);
  const err = ticks.map(t => t - truth.reduce((b, u) => Math.abs(u - t) < Math.abs(b - t) ? u : b));
  const mean = err.reduce((a, b) => a + b, 0) / err.length;
  assert.ok(Math.abs(mean) < 10, `mean ${mean}`);
});

test('beat filter: an outlier is down-weighted, a spurious peak does not take a beat', () => {
  const filter = createBeatFilter();
  filter.setRate(75, 2);
  const randn = rng(5);
  for (let i = 0; i < 12; i++) filter.addBeat(i * 800 + 10 * randn(), 10, 'x');
  filter.addBeat(12 * 800 + 300, 10, 'x');                 // 300 ms off
  assert.equal(filter.state(9700).beatsOutliers, 1);
  assert.ok(Math.abs(filter.state(9700).bpm - 75) < 3, `${filter.state(9700).bpm}`);
  // Spurious peaks halfway between beats, then the real beats go on
  for (let i = 13; i < 20; i++) filter.addBeat(i * 800 - 400, 10, 'x'), filter.addBeat(i * 800, 10, 'x');
  const ticks = run(filter, [], 18000).filter(t => t > 16200);
  for (const t of ticks) assert.ok(Math.abs(t - Math.round(t / 800) * 800) < 40, `${t}`);
});

test('beat filter: keeps ticking through 20 s without beats, its sd growing', () => {
  const filter = createBeatFilter();
  filter.setRate(75, 2);
  const ticks = run(filter, Array.from({length: 12}, (_, i) => ({at: i * 800 + 100, t: i * 800, sd: 5})), 30000);
  const late = ticks.filter(t => t > 10000);
  assert.ok(late.length >= 24, `${late.length} kicks after the last beat`);
  for (const t of late) assert.ok(Math.abs(t - Math.round(t / 800) * 800) < 20, `${t}`);
  // One kick per beat: past 20 beats of coasting it once replayed a past tick every frame
  assert.ok(late.length <= 26, `${late.length} kicks after the last beat`);
  assert.equal(filter.state(30000).status, 'coasting');
  assert.ok(filter.state(30000).sigmaPhaseMs > filter.state(9000).sigmaPhaseMs);
});

test('fusion: POS beats alone start the kicks, before any window', () => {
  const filter = createBeatFilter(), fusion = createFusion(filter), ticks = [];
  let next = 0;
  for (let now = 0; now < 8000; now += 1000 / 60) {
    if (now >= next + 200) { fusion.onPosBeat({tPeak: next}); next += 800; }
    for (const tick of filter.advance(now)) ticks.push(tick.tPlay);
  }
  assert.ok(ticks.length >= 5 && ticks[0] < 4000, `${ticks.length} kicks, first at ${ticks[0]}`);
});

// The simulated heart's sources are guesses (sim.js); these bounds, set from
// seeds 1–3 with some margin, catch regressions; the carotid test measures
// the real thing
test('fusion on a simulated heart: kicks land on the beats while the rate climbs', () => {
  for (const seed of [1, 2, 3]) {
    const r = simulate(seed);
    console.log(`seed ${seed}: kick − beat ${r.mean.toFixed(1)} ± ${r.sd.toFixed(1)} ms over ${r.n} kicks ` +
      `(ramp ${r.ramp.mean.toFixed(0)} ± ${r.ramp.sd.toFixed(0)}); sd model edge ${r.stats.sdModel.toFixed(0)} ms, ` +
      `POS ${r.stats.sdPos.toFixed(0)} ms, POS offset ${r.stats.posOffset.toFixed(0)} ms`);
    assert.ok(Math.abs(r.mean) < 20, `mean ${r.mean}`);
    assert.ok(r.sd < 65, `sd ${r.sd}`);
    assert.ok(Math.abs(r.stats.posOffset - 50) < 15, `offset ${r.stats.posOffset}`);
    assert.ok(Math.abs(r.stats.sdModel - 25) < 10 && Math.abs(r.stats.sdPos - 45) < 22, 'learned sds');
  }
});

// A webcam session showed long gaps in the kicks: noisy POS with spurious
// peaks poisoned the filter and the scheduler skipped beats when the
// estimate jumped. Before the fixes these missed 9–92 % of beats
test('fusion on a simulated heart with poor POS: no gaps in the kicks', () => {
  for (const [name, o] of [['noisy POS', {posSdMs: 80}], ['spurious POS peaks', {posSdMs: 80, posFalse: 0.4}]]) {
    for (const seed of [1, 2, 3]) {
      const r = simulate(seed, o);
      assert.ok(r.missed < 0.1, `${name}, seed ${seed}: ${(100 * r.missed).toFixed(0)} % of beats without a kick`);
      assert.ok(r.sd < 90, `${name}, seed ${seed}: sd ${r.sd.toFixed(0)}`);
    }
  }
});
