// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/twang.scd. Everything here answers a
// gesture, so everything is sent at once, for now: what belongs together
// (the band's end, the snap, the spark's whoosh) in one bundle, so the
// engine starts it on one sample.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {GROUP, NODE} from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['catch', 'band', 'snap', 'fly', 'bounce', 'chime', 'burst', 'run', 'plip', 'sigh', 'chord', 'verb', 'master'].map(n => `tw_${n}`);
const START_TRIES = 3;

// SuperSonic gives its workers 5 s to start, which they miss when their
// files queue behind the hand model. So the page calls this first: from
// then on the files come from the browser's cache
let files = null;
export function preloadSound() {
  return files ??= Promise.all([
    ...['dist/workers/osc_in_worker.js', 'dist/workers/osc_out_log_sab_worker.js', 'core/workers/clockwork_audio_worklet.js',
      'core/wasm/clockwork-scsynth.wasm'].map(f => VENDOR + f), ...SYNTHS.map(n => `${DEFS}${n}.scsyndef`),
  ].map(url => fetch(url).then(r => r.arrayBuffer()).catch(() => null)));
}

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
export async function createSound() {
  // iOS: play with the ringer switch off, as a music app does
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const phone = matchMedia('(pointer: coarse)').matches;
  // 0: the smallest buffer the browser has
  const context = new AudioContext({latencyHint: phone ? 'balanced' : 0, sampleRate: 48000});
  context.resume();
  const sonic = await startEngine(context);
  Object.values(GROUP).forEach(id => sonic.send('/g_new', id, 1, 0));
  sonic.send('/s_new', 'tw_master', NODE.master, 0, GROUP.master);
  sonic.send('/s_new', 'tw_verb', NODE.verb, 0, GROUP.fx);
  await sonic.sync();
  return {
    context, sonic,
    // OSC packets (mapping.js), heard as soon as the output allows
    send(packets) {
      if (packets.length === 1) sonic.send(...packets[0]);
      else if (packets.length) sonic.sendOSC(SuperSonic.osc.encodeBundle(sonic.clock.now(), packets));
    },
    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      sonic.send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
    load: () => sonic.getMetrics(),
  };
}
