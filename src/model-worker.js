// Model worker: BeatFormer (ONNX, means → rPPG) on ONNX Runtime Web's wasm
// backend. Input float32 [1, 300, 3] mean RGB, oldest first; output
// float32 [1, 300] rPPG (spec §4.5).
//
// SPDX-License-Identifier: GPL-3.0-only

import * as ort from '../vendor/onnxruntime-web@1.30.0/ort.wasm.bundle.min.mjs';

const MODEL = new URL('../models/beatformer_means.onnx', import.meta.url).href;
// The bundle carries its own glue: point it at the binary only
ort.env.wasm.wasmPaths = {wasm: new URL('../vendor/onnxruntime-web@1.30.0/ort-wasm-simd-threaded.wasm', import.meta.url).href};
// Threads need cross-origin isolation (SharedArrayBuffer)
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

// logSeverityLevel 3: errors only ("can't constant fold CastLike" at load is harmless)
const session = ort.InferenceSession.create(MODEL, {executionProviders: ['wasm'], logSeverityLevel: 3});
session.then(() => self.postMessage({type: 'ready', threads: ort.env.wasm.numThreads}),
  e => self.postMessage({type: 'error', message: String(e?.message || e)}));

self.onmessage = async ({data: {id, means}}) => {
  try {
    const s = await session;
    const t0 = performance.now();
    const out = await s.run({means: new ort.Tensor('float32', means, [1, 300, 3])});
    self.postMessage({type: 'rppg', id, rppg: out.rppg.data, ms: performance.now() - t0});
  } catch (e) {
    self.postMessage({type: 'error', id, message: String(e?.message || e)});
  }
};
