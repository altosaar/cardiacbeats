// ME-rPPG (Wang et al. 2025, github.com/KegangWangCCNU/ME-rPPG, MIT), a
// streaming rPPG model: one step per camera frame takes the 36×36 RGB face
// crop in [0, 1] (roi.js areaResize), the time since the previous frame
// and the recurrent state (36 tensors), and gives one rPPG sample and the
// next state. Runs on any ONNX Runtime (Web in model-worker.js, Node in the
// tests); models/merppg/ holds the model and its initial state
// (tools/import-merppg.mjs).
//
// The state starts over from the initial state after a gap of over 0.2 s
// between face frames: the same rule that starts the 10 s window over
// (window.js), so model and window restart on the same frame.
//
// ME-rPPG's output and POS's are 108–119° apart at the heart rate (on
// windows where both are within 3 BPM of the PPG: PURE's 12 test sessions
// and MMPD's stationary ones), so the output is negated: then POS follows
// it by 60–70°, about 0.15 s, an offset the fusion learns online. The
// page times beats at the peaks of the model signal; on PURE these come
// near the troughs of PURE's finger PPG, as BeatFormer's did.
//
// SPDX-License-Identifier: GPL-3.0-only

import {MAX_GAP_MS} from './window.js';
import {MODEL_SIZE} from './roi.js';

export const SIGN = -1;
const DT_MIN_S = 1 / 90;          // as ME-rPPG's web demo
const DT_FIRST_S = 1 / 30;

// ort: the ONNX Runtime module; session: an InferenceSession of model.onnx;
// layout: state-layout.json; stateBuffer: state.bin (ArrayBuffer)
export function createMerppg(ort, session, layout, stateBuffer) {
  const all = new Float32Array(stateBuffer);
  let at = 0;
  const initial = layout.map(({name, shape}) => {
    const n = shape.reduce((a, b) => a * b, 1);
    return {name, shape, data: all.subarray(at, at += n)};
  });
  if (at !== all.length) throw new Error(`state.bin holds ${all.length} floats, the layout ${at}`);
  // Inputs: the crop, the 36 state tensors (layout order), dt. Outputs: the
  // sample, then the next state in the same order
  const [image, ...rest] = session.inputNames, dtName = rest.pop();
  if (rest.join() !== initial.map(s => s.name).join()) throw new Error('state layout does not match the model inputs');
  const [sampleName, ...nextNames] = session.outputNames;

  let state = null, lastT = null;
  const reset = () => {
    state = Object.fromEntries(initial.map(s => [s.name, new ort.Tensor('float32', s.data, s.shape)]));
    lastT = null;
  };

  // One frame: capture time t (ms) and its crop (Float32Array, 36·36·3, HWC).
  // Returns the (negated) rPPG sample. Steps must not overlap: each needs
  // the state the one before left
  async function step(t, crop) {
    if (!state || t - lastT > MAX_GAP_MS) reset();
    const dt = lastT === null ? DT_FIRST_S : Math.max(DT_MIN_S, (t - lastT) / 1000);
    lastT = t;
    const out = await session.run({
      [image]: new ort.Tensor('float32', crop, [1, 1, MODEL_SIZE, MODEL_SIZE, 3]),
      [dtName]: new ort.Tensor('float32', Float32Array.of(dt), []),
      ...state,
    });
    initial.forEach((s, i) => { state[s.name] = out[nextNames[i]]; });
    return SIGN * out[sampleName].data[0];
  }

  return {step, reset};
}
