// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/heartsling.scd. Two ways in:
//   send()  the answer to a gesture: now, what belongs together (the band's
//           end, the snap, the spark's whoosh) in one bundle, so the engine
//           starts it on one sample
//   at()    a heartbeat, known ahead: a bundle stamped with the moment it
//           should be heard, as the root's sound.js does. performance.now()
//           → context time through getOutputTimestamp, which includes the
//           output's latency → the engine's clock, less the limiter's delay
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {GROUP, NODE, HELD_BUS} from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['catch', 'band', 'snap', 'fly', 'bounce', 'chime', 'burst', 'run', 'plip', 'sigh', 'chord',
  'heart', 'ring', 'hum', 'listen', 'first', 'split', 'level', 'verb', 'master'].map(n => `sl_${n}`);
const START_TRIES = 3;
export const MASTER_DELAY_S = 0;       // the limiter's 1 ms and the engine's blocks cancel: measured, test/sound.mjs
const CLOCK_EVERY_MS = 250, CLOCK_KEEP = 9;
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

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
  sonic.send('/s_new', 'sl_master', NODE.master, 0, GROUP.master);
  sonic.send('/s_new', 'sl_verb', NODE.verb, 0, GROUP.fx);
  for (const name of ['ring', 'hum', 'listen']) sonic.send('/s_new', `sl_${name}`, NODE[name], 0, GROUP.voices);
  sonic.send('/c_set', HELD_BUS, 0);
  await sonic.sync();

  const outs = [], engines = [];
  let sampledAt = -Infinity;
  // Medians of the last readings: each one is quantized to an audio block
  function clocks() {
    const now = performance.now();
    if (now - sampledAt < CLOCK_EVERY_MS && outs.length) return;
    sampledAt = now;
    const ts = context.getOutputTimestamp?.();
    outs.push(ts?.performanceTime > 0 ? ts.contextTime - ts.performanceTime / 1000
      : context.currentTime - (context.outputLatency || context.baseLatency || 0) - now / 1000);
    engines.push(sonic.clock.now() - context.currentTime);
    for (const a of [outs, engines]) if (a.length > CLOCK_KEEP) a.shift();
  }
  const bundle = (time, packets) => sonic.sendOSC(SuperSonic.osc.encodeBundle(time, packets));
  // Context time at which something must leave the engine to be heard at t
  const due = t => { clocks(); return t / 1000 + median(outs) - MASTER_DELAY_S; };
  return {
    context, sonic, due,
    // Packets to be heard at t (performance.now() ms). Returns how late they are, in ms: 0 or less is in time
    at(t, packets) {
      const when = due(t), late = 1000 * (context.currentTime - when);
      if (packets.length) bundle(Math.max(when, context.currentTime) + median(engines), packets);
      return late;
    },
    // From sending to hearing, in ms: 170 to 300 on Bluetooth
    latency: () => Math.max(0, 1000 * (context.currentTime - due(performance.now()))),
    // The earliest moment something sent now can be heard
    soonest: () => performance.now() + Math.max(0, 1000 * (context.currentTime - due(performance.now()))) + 5,
    // OSC packets (mapping.js), heard as soon as the output allows
    send(packets) {
      if (packets.length === 1) sonic.send(...packets[0]);
      else if (packets.length) bundle(sonic.clock.now(), packets);
    },
    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      sonic.send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
    load: () => sonic.getMetrics(),
  };
}
