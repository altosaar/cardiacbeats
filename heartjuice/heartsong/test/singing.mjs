// How the pulse reading holds while the mouth opens and shuts. There is no
// recording of anybody singing here, so real recordings of people at rest are
// read as they are, and what an opening mouth does to the pulse model's input
// is done to that input (36×36 colours) alone, two seconds in every three from
// 20 s on:
//   rest   nothing
//   mouth  the box about the face grows downwards by 15 %, as a jaw pulls it,
//          and a flat dark patch lies where the mouth would be
// The rest is the page's own path: face landmarker, roi.js, ME-rPPG, heart.js,
// run frame by frame as fast as it goes.
//
// Usage: node heartjuice/heartsong/test/singing.mjs [--seconds 40] [<rest.y4m> ...]   (640×480, 4:2:0, 30 fps)

import {open} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {ROOT, arg} from './audio.mjs';

const given = process.argv.slice(2).filter(a => a.endsWith('.y4m')), video = n => join(ROOT, 'test/fixtures/video', `${n}.y4m`);
const files = given.length ? given : [video('pure09-01'), video('pure10-01')], SECONDS = Number(arg('seconds', 40)), SIZE = 640 * 480 * 3 / 2;
const server = await serve(ROOT), browser = await chromium.launch();

await Promise.all(files.map(async file => {
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('page error', String(e)));
  await page.goto(`http://localhost:${server.address().port}/README.md`);
  await page.evaluate(async () => {
    const V = '/vendor/tasks-vision@1.0.1', {FaceLandmarker, FilesetResolver} = await import(`${V}/vision_bundle.mjs`);
    window.ModuleFactory = (await import(`${V}/wasm/vision_wasm_module_internal.js`)).default;
    const [ort, {createMerppg}, {faceBox, areaResize}, {Heart, Reading}] = await Promise.all(['/vendor/onnxruntime-web@1.30.0/ort.wasm.bundle.min.mjs',
      '/src/merppg.js', '/src/roi.js', '/heartjuice/heartsong/src/heart.js'].map(m => import(m)));
    const finder = await FaceLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(`${location.origin}${V}/wasm`, true), {
      baseOptions: {modelAssetPath: '/vendor/face_landmarker@1/face_landmarker.task', delegate: 'CPU'}, runningMode: 'IMAGE', numFaces: 1});
    ort.env.wasm.wasmPaths = {wasm: `${location.origin}/vendor/onnxruntime-web@1.30.0/ort-wasm-simd-threaded.wasm`};
    ort.env.wasm.numThreads = 1;
    const get = f => fetch(`/models/merppg/${f}`), layout = await (await get('state-layout.json')).json(), state = await (await get('state.bin')).arrayBuffer();
    window.kinds = {};
    for (const kind of ['rest', 'mouth']) {
      const session = await ort.InferenceSession.create('/models/merppg/model.onnx', {executionProviders: ['wasm'], logSeverityLevel: 3});
      window.kinds[kind] = {model: createMerppg(ort, session, layout, state.slice(0)), heart: new Heart(new Reading()), beats: [], phases: {}, bpm: [], snr: [], solidAt: null, judged: null};
    }
    const image = new ImageData(640, 480), canvas = new OffscreenCanvas(640, 480), ctx = canvas.getContext('2d', {willReadFrequently: true});
    const smooth = u => { const v = Math.min(1, Math.max(0, u)); return v * v * (3 - 2 * v); };
    window.frame = async (b64, n) => {
      const s = atob(b64), p = 640 * 480, d = image.data, t = n * 1000 / 30, clip = v => v;
      for (let y = 0, i = 0; y < 480; y++) for (let x = 0; x < 640; x++, i++) {
        const c = (y >> 1) * 320 + (x >> 1), Y = s.charCodeAt(i), U = s.charCodeAt(p + c) - 128, V = s.charCodeAt(p * 5 / 4 + c) - 128;
        d[4 * i] = clip(Y + 1.402 * V); d[4 * i + 1] = Y - 0.344136 * U - 0.714136 * V; d[4 * i + 2] = Y + 1.772 * U; d[4 * i + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      const face = finder.detect(canvas).faceLandmarks[0], box = face && faceBox(face.slice(0, 468), 640, 480);
      const u = (t / 1000 - 20) % 3, open = t < 20000 ? 0 : smooth(u / 0.15) * (1 - smooth((u - 2) / 0.15));
      for (const [kind, k] of Object.entries(window.kinds)) {
        let crop = null;
        if (box) {
          const b = {...box, h: Math.min(480 - box.y, box.h * (1 + (kind === 'rest' ? 0 : 0.15 * open)))}, w = Math.round(b.w), h = Math.round(b.h);
          crop = areaResize(ctx.getImageData(b.x, b.y, w, h).data, w, h);
          // The mouth: a third of the face wide, up to a seventh of it high, below its lower third's start
          if (kind === 'mouth') for (let y = 25; y < 25 + 5 * open; y++) for (let x = 12; x < 24; x++) for (let c = 0; c < 3; c++) crop[3 * (36 * y + x) + c] = [0.16, 0.07, 0.07][c];
        }
        k.heart.source.sample(t, crop && await k.model.step(t, crop), t);
        for (let j = 0; j < 2; j++) {
          const {beats} = k.heart.step(t + j * 1000 / 60);
          k.beats.push(...beats.map(b => b.t));
        }
        const {phase, bpm} = k.heart.status, {last} = k.heart.source.pipe;
        if (phase === 'beating') k.solidAt ??= t;
        if (t < 20000) continue;
        k.phases[phase] = (k.phases[phase] ?? 0) + 1;
        if (last && last !== k.judged) { k.judged = last; k.snr.push(last.model.snrDb); if (bpm) k.bpm.push(bpm); }
      }
    };
  });
  const input = await open(file), head = Buffer.alloc(256);
  await input.read(head, 0, 256, 0);
  const start = head.indexOf('\n') + 1, mark = head.indexOf('\n', start) + 1 - start, buffer = Buffer.alloc(SIZE);
  for (let n = 0; n < SECONDS * 30; n++) {
    if ((await input.read(buffer, 0, SIZE, start + n * (mark + SIZE) + mark)).bytesRead < SIZE) break;
    await page.evaluate(([b, n]) => window.frame(b, n), [buffer.toString('base64'), n]);
  }
  await input.close();
  const got = await page.evaluate(() => Object.fromEntries(Object.entries(window.kinds).map(([k, v]) => [k, {beats: v.beats, phases: v.phases, bpm: v.bpm, snr: v.snr, solidAt: v.solidAt}])));
  const lines = Object.entries(got).map(([kind, g]) => {
    const total = Object.values(g.phases).reduce((a, b) => a + b, 0), median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
    const off = g.beats.filter(t => t > 25000).map(t => got.rest.beats.reduce((b, u) => Math.abs(u - t) < Math.abs(b - t) ? u : b, Infinity) - t);
    const spread = median(off.map(Math.abs));
    return `  ${kind.padEnd(6)} first beat at ${g.solidAt === null ? '-' : (g.solidAt / 1000).toFixed(1)} s; from 20 s on: beating ${(100 * (g.phases.beating ?? 0) / total).toFixed(0)} % of the time, rate ${Math.min(...g.bpm).toFixed(1)} to ${Math.max(...g.bpm).toFixed(1)} BPM, `
      + `windows' SNR ${median(g.snr).toFixed(1)} dB, ${g.snr.filter(v => v >= 1).length} of ${g.snr.length} pass; beats ${spread.toFixed(0)} ms (median) from those at rest`;
  });
  console.log([basename(file), ...lines].join('\n'));
}));
await browser.close();
server.close();
