// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/heartsong.scd. What a gesture does is sent
// for "now"; what the heart does goes ahead of time, as a bundle stamped with
// the moment it should be heard, as the root's src/sound.js does it:
// performance.now() → AudioContext time through getOutputTimestamp (so the
// output's latency is included) → the engine's clock. The limiter's look-ahead delays
// everything by 4 ms, and the engine takes bundles 4 ms early by this reckoning
// (measured, test/sound.mjs): the two cancel, and nothing is added.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {Mapper, NODE} from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['voice', 'onset', 'close', 'breath', 'tick', 'bloom', 'bell', 'drone', 'pulse', 'beat', 'listen', 'arrive', 'echo', 'hall', 'master'].map(n => `so_${n}`);

// SuperSonic gives its workers 5 s to start, which they miss when their
// files queue behind the face model. So these are fetched first
let files = null;
export function preloadSound() {
  return files ??= Promise.all([
    ...['dist/workers/osc_in_worker.js', 'dist/workers/osc_out_log_sab_worker.js', 'core/workers/clockwork_audio_worklet.js',
      'core/wasm/clockwork-scsynth.wasm'].map(f => VENDOR + f), ...SYNTHS.map(n => `${DEFS}${n}.scsyndef`),
  ].map(url => fetch(url).then(r => r.arrayBuffer()).catch(() => null)));
}

const CLOCK_EVERY_MS = 250, CLOCK_KEEP = 9;
const ENGINE_KEEP = 25;          // the engine's clock against the context's does not move: more readings, a steadier median
const LEAD_MS = 40;              // what must land on a beat is sent this long before, and the output's latency
const SWITCHED = 0.03;           // two readings in a row this far (s) from the median: another output
const MOST_LATENCY_MS = 1000;
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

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

  const outs = [], engines = [];
  let sampledAt = -Infinity;
  // Medians of the last readings: each one is quantized to an audio block
  function sampleClocks(now) {
    if (now - sampledAt < CLOCK_EVERY_MS && outs.length) return;
    sampledAt = now;
    const ts = context.getOutputTimestamp?.();
    outs.push(ts?.performanceTime > 0 ? ts.contextTime - ts.performanceTime / 1000
      : context.currentTime - (context.outputLatency || context.baseLatency || 0) - now / 1000);
    engines.push(sonic.clock.now() - context.currentTime);
    // Headphones put on: their latency counts at once, not when the median has come round
    if (outs.length > 3 && outs.slice(-2).every(v => Math.abs(v - median(outs)) > SWITCHED)) outs.splice(0, outs.length - 2);
    if (outs.length > CLOCK_KEEP) outs.shift();
    if (engines.length > ENGINE_KEEP) engines.shift();
  }
  // Context time at which something must sound to be heard at t (ms)
  function toContext(t) {
    sampleClocks(performance.now());
    return t / 1000 + median(outs);
  }
  // Messages to be heard at t. Returns how late they are, in ms
  function at(t, messages) {
    const due = toContext(t), late = 1000 * (context.currentTime - due);
    sonic.sendOSC(SuperSonic.osc.encodeBundle(Math.max(due, context.currentTime) + median(engines), messages));
    return late;
  }
  const now = messages => { for (const m of messages) sonic.send(...m); };

  return {
    context, sonic, mapper, sent: 0, toContext, at,
    // One beat of the heart, ahead of its time. Returns how late it is, in ms (negative: early)
    beat: beat => at(beat.t, mapper.beat(beat)),
    still() { now(mapper.still()); },
    listen(status) { now(mapper.listen(status)); },
    // From the engine to the ear, as the browser reports it
    get latencyMs() { return Math.min(MOST_LATENCY_MS, 1000 * Math.max(0, context.currentTime - toContext(performance.now()))); },
    // How long before a beat its rewards must be asked for
    get leadMs() { return LEAD_MS + this.latencyMs; },
    reward(state, events, t) {
      const r = mapper.reward(state, events, t);
      now(r.now);
      if (r.onBeat.length) at(t, r.onBeat);
    },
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
