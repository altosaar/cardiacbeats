// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/aah.scd. Everything is sent for "now".
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {Mapper, NODE} from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['voice', 'onset', 'close', 'breath', 'tick', 'bloom', 'bell', 'drone', 'hall', 'master'].map(n => `aa_${n}`);

// SuperSonic gives its workers 5 s to start, which they miss when their
// files queue behind the face model. So these are fetched first
let files = null;
export function preloadSound() {
  return files ??= Promise.all([
    ...['dist/workers/osc_in_worker.js', 'dist/workers/osc_out_log_sab_worker.js', 'core/workers/clockwork_audio_worklet.js',
      'core/wasm/clockwork-scsynth.wasm'].map(f => VENDOR + f), ...SYNTHS.map(n => `${DEFS}${n}.scsyndef`),
  ].map(url => fetch(url).then(r => r.arrayBuffer()).catch(() => null)));
}

const START_TRIES = 3;
async function startEngine(context) {
  await preloadSound();
  for (let tries = 1; ; tries++) {
    const sonic = new SuperSonic({baseURL: `${VENDOR}dist/`, coreBaseURL: `${VENDOR}core/`, synthdefBaseURL: DEFS,
      audioContext: context, scsynthOptions: {numInputBusChannels: 0, maxWireBufs: 256}});
    try {
      await sonic.init();
      await sonic.loadSynthDefs(SYNTHS);
      return sonic;
    } catch (e) {
      if (tries === START_TRIES) throw e;
    }
  }
}

// Call inside a click: the AudioContext is made before the first await
export async function createSound({random} = {}) {
  // iOS: play with the ringer switch off, as a music app does
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const phone = matchMedia('(pointer: coarse)').matches;
  const context = new AudioContext({latencyHint: phone ? 'balanced' : 0, sampleRate: 48000});
  context.resume();
  const sonic = await startEngine(context);
  const mapper = new Mapper({random});
  for (const m of mapper.setup()) sonic.send(...m);
  await sonic.sync();
  return {
    context, sonic, mapper, sent: 0,
    // One frame of the singer. Returns the messages sent
    frame(state, events, now = performance.now()) {
      const messages = mapper.frame(state, events, now);
      for (const m of messages) sonic.send(...m);
      this.sent += messages.length;
      return messages;
    },
    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      sonic.send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
  };
}
