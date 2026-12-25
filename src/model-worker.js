// Model worker: ME-rPPG (merppg.js) on ONNX Runtime Web's wasm backend,
// one step per camera frame, in order. The crops come from the face worker
// through a port the page hands over; the samples go to the page.
//
// SPDX-License-Identifier: GPL-3.0-only

import * as ort from '../vendor/onnxruntime-web@1.30.0/ort.wasm.bundle.min.mjs';
import {createMerppg} from './merppg.js';

const DIR = new URL('../models/merppg/', import.meta.url);
// The bundle carries its own glue: point it at the binary only
ort.env.wasm.wasmPaths = {wasm: new URL('../vendor/onnxruntime-web@1.30.0/ort-wasm-simd-threaded.wasm', import.meta.url).href};
// One step takes a few ms; at this size threads add more than they save
ort.env.wasm.numThreads = 1;

const model = Promise.all([
  // logSeverityLevel 3: errors only
  ort.InferenceSession.create(new URL('model.onnx', DIR).href, {executionProviders: ['wasm'], logSeverityLevel: 3}),
  fetch(new URL('state-layout.json', DIR)).then(r => r.json()),
  fetch(new URL('state.bin', DIR)).then(r => r.arrayBuffer()),
]).then(([session, layout, state]) => createMerppg(ort, session, layout, state));
model.then(() => self.postMessage({type: 'ready', threads: ort.env.wasm.numThreads}),
  e => self.postMessage({type: 'error', message: String(e?.message || e)}));

async function step({t, crop}) {
  if (!crop) return {t, rppg: null};
  try {
    const m = await model, t0 = performance.now();
    const rppg = await m.step(t, crop);
    return {t, rppg, ms: performance.now() - t0};
  } catch (e) {
    return {t, rppg: null, error: String(e?.message || e)};
  }
}

// One message per camera frame on the port, {t, crop} or {t, crop: null}
// (no face), each answered in order to the page with {type: 'rppg', t,
// rppg}. Steps are chained: each needs the state the one before left
let queue = Promise.resolve();
self.onmessage = ({data}) => {
  data.port.onmessage = ({data}) => {
    queue = queue.then(() => step(data)).then(r => self.postMessage({type: 'rppg', ...r}));
  };
};
