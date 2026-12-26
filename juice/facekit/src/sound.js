// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/facekit.scd. After the root src/sound.js.
//
// A hit is sent the moment it is recognised and sounds in the engine's next
// block. Only the bed is stamped ahead: the engine's NTP clock runs a
// constant ahead of the context's time.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {Mapping, TURN_PAN} from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['kick', 'snare', 'hat', 'openhat', 'clap', 'rim', 'pocket_kick', 'pocket_snare', 'pocket_hat', 'bell',
  'shaker', 'bass', 'room', 'bus', 'master'].map(n => `fk_${n}`);
const GROUP = {voices: 100, bus: 101, room: 102, master: 103};
const NODE = {bus: 200, room: 201, master: 202};
const FIRST_VOICE = 1000;
const MAX_VOICES = 20;           // more and the oldest goes, in 5 ms
const BED = {shaker: 0.05, bass: 0.085};
const CLOCK_EVERY_MS = 250, CLOCK_KEEP = 9, START_TRIES = 3;
const STEP = 0.004;              // a continuous control is sent when it has moved this much
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

// SuperSonic gives its workers 5 s to start, which they miss when their
// files queue behind the face model: fetch them first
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
export async function createSound({random = Math.random} = {}) {
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const phone = matchMedia('(pointer: coarse)').matches;
  const context = new AudioContext({latencyHint: phone ? 'balanced' : 0, sampleRate: 48000});
  context.resume();
  const sonic = await startEngine(context);
  const send = (...m) => sonic.send(...m);
  Object.values(GROUP).forEach(id => send('/g_new', id, 1, 0));
  send('/s_new', 'fk_master', NODE.master, 0, GROUP.master);
  send('/s_new', 'fk_room', NODE.room, 0, GROUP.room);
  send('/s_new', 'fk_bus', NODE.bus, 0, GROUP.bus);
  await sonic.sync();

  const mapping = new Mapping(random);
  const clocks = [], engines = [];
  let sampledAt = -Infinity, id = FIRST_VOICE, voices = [], open = null, sent = {};
  // Medians: each reading is quantized to an audio block
  function sampleClocks(ms) {
    if (ms - sampledAt < CLOCK_EVERY_MS && clocks.length) return;
    sampledAt = ms;
    clocks.push(context.currentTime - ms / 1000);
    engines.push(sonic.clock.now() - context.currentTime);
    for (const a of [clocks, engines]) if (a.length > CLOCK_KEEP) a.shift();
  }
  const flat = o => Object.entries(o).flat();

  return {
    context, sonic, mapping,
    // The context's time at performance.now() = ms: when a hit sent now sounds
    time(ms = performance.now()) {
      sampleClocks(ms);
      return ms / 1000 + median(clocks);
    },
    // A hit, now. x: its place on the mirrored picture, 0..1
    hit(e, x, reward) {
      const t = context.currentTime;
      voices = voices.filter(v => v.end > t);
      for (const {def, life, args} of mapping.play(e, x, reward)) {
        if (voices.length >= MAX_VOICES) send('/n_set', voices.shift().id, 'gate', 0);
        send('/s_new', `fk_${def}`, ++id, 0, GROUP.voices, ...flat(args));
        // A little short, so that no message goes to a synth that has gone
        const v = {id, end: t + 0.9 * life};
        voices.push(v);
        if (def === 'openhat') open = v;
      }
    },
    // The winking eye opens
    choke() {
      if (open && open.end > context.currentTime && voices.includes(open)) {
        send('/n_set', open.id, 'gate', 0);
        voices = voices.filter(v => v !== open);
      }
      open = null;
    },
    // The bed's notes (groove.js), at their times
    bed(notes) {
      for (const {t, kind, level, ...args} of notes) {
        const extra = kind === 'shaker' ? {color: Math.random(), pan: 0.25} : args;
        sonic.sendOSC(SuperSonic.osc.encodeBundle(t + median(engines),
          [['/s_new', `fk_${kind}`, -1, 0, GROUP.voices, 'amp', BED[kind] * level, ...flat(extra)]]));
      }
    },
    // The head: yaw −1..1 (+ right), near 0..1. Smoothed in the synths
    head({yaw, near}) {
      if (Math.abs(yaw - (sent.yaw ?? 9)) > STEP) {
        sent.yaw = yaw;
        send('/n_set', NODE.bus, 'pan', TURN_PAN * yaw);
        send('/n_set', NODE.master, 'tilt', yaw);
      }
      if (Math.abs(near - (sent.near ?? 9)) > STEP) {
        sent.near = near;
        send('/n_set', NODE.bus, 'near', near);
        send('/n_set', NODE.room, 'near', near);
      }
    },
    get voices() { return voices.length; },
    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
    load: () => sonic.getMetrics(),
  };
}
