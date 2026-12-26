// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/pulsekit.scd. After the root src/sound.js
// and juice/facekit.
//
// A hit of the face is sent the moment it is recognised and sounds in the
// engine's next block. The heartbeat and the bed are stamped ahead with the
// moment they are to be *heard*: getOutputTimestamp pairs the context's time
// with the moment it leaves the speakers, so the output's latency is taken
// off (as far as the browser knows it), and the limiter's delay too.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {Mapping, TURN_PAN} from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['heart', 'tom', 'crash', 'snare', 'hat', 'openhat', 'clap', 'rim', 'pocket_tom', 'pocket_snare', 'pocket_hat', 'bell',
  'shaker', 'bass', 'listen', 'wah', 'room', 'bus', 'master'].map(n => `pk_${n}`);
const GROUP = {voices: 100, bus: 101, room: 102, master: 103};
const NODE = {bus: 200, room: 201, master: 202, wah: 203, listen: 204};
// From a bundle's stamp to its sound, measured in test/sound.mjs: the limiter
// is 2 ms late, the readings of the engine's clock put a stamp 3.5 ms early
export const MASTER_DELAY_S = -0.0015;
const FIRST_VOICE = 1000;
const MAX_VOICES = 20;           // more and the oldest goes, in 5 ms
const BED = {shaker: 0.045, bass: 0.06, fill: 0.2}, LISTEN_AMP = 0.055;
const ROOM = {dry: 0.1, full: 0.9};        // before the first beat, and after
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
  send('/s_new', 'pk_master', NODE.master, 0, GROUP.master);
  send('/s_new', 'pk_room', NODE.room, 0, GROUP.room);
  send('/s_new', 'pk_bus', NODE.bus, 0, GROUP.bus);
  send('/s_new', 'pk_wah', NODE.wah, 0, GROUP.bus);
  send('/n_set', NODE.room, 'amp', ROOM.dry);
  await sonic.sync();

  const mapping = new Mapping(random);
  const outs = [], engines = [];
  let sampledAt = -Infinity, id = FIRST_VOICE, voices = [], open = null, tom = null, sent = {}, listening = false;
  // Medians: each reading is quantized to an audio block
  const engine = () => median(engines);
  function sampleClocks(ms) {
    if (ms - sampledAt < CLOCK_EVERY_MS && outs.length) return;
    sampledAt = ms;
    const ts = context.getOutputTimestamp?.();
    outs.push(ts?.performanceTime > 0 ? ts.contextTime - ts.performanceTime / 1000
      : context.currentTime - (context.outputLatency || context.baseLatency || 0) - ms / 1000);
    engines.push(sonic.clock.now() - context.currentTime);
    for (const a of [outs, engines]) if (a.length > CLOCK_KEEP) a.shift();
  }
  const flat = o => Object.entries(o).flat();
  // The context's time at which something must leave the engine to be heard at t (ms)
  function toContext(t) {
    sampleClocks(performance.now());
    return t / 1000 + median(outs);
  }
  // Messages, heard at t. Returns how late they are, in ms
  function at(t, ...packets) {
    const due = toContext(t) - MASTER_DELAY_S, late = 1000 * (context.currentTime - due);
    sonic.sendOSC(SuperSonic.osc.encodeBundle(Math.max(due, context.currentTime) + engine(), packets));
    return late;
  }
  const once = (def, args) => ['/s_new', `pk_${def}`, -1, 0, GROUP.voices, ...flat(args)];

  return {
    context, sonic, mapping,
    toContext,
    // From leaving the engine to being heard, in ms
    get latency() { return Math.max(0, 1000 * (context.currentTime - toContext(performance.now()))); },
    // A hit, now. x: its place on the mirrored picture, 0..1
    hit(e, x, reward) {
      const t = context.currentTime;
      voices = voices.filter(v => v.end > t);
      for (const {def, life, args} of mapping.play(e, x, reward)) {
        if (voices.length >= MAX_VOICES) send('/n_set', voices.shift().id, 'gate', 0);
        send('/s_new', `pk_${def}`, ++id, 0, GROUP.voices, ...flat(args));
        // A little short, so that no message goes to a synth that has gone
        const v = {id, end: t + 0.9 * life};
        voices.push(v);
        if (def === 'openhat') open = v;
        if (def === 'tom') tom = v;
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
    // The mouth is still opening after the pop: the tom's pitch follows it
    tomWide(wide) {
      if (tom && tom.end > context.currentTime && voices.includes(tom)) send('/n_set', tom.id, 'wide', wide);
    },
    // A heartbeat (heart.js), at its time. The first one brings the crash and
    // opens the room. Returns how late it is, in ms: under 0 is in time
    heart(beat) {
      const packets = [once('heart', mapping.heart(beat))];
      if (beat.first) {
        packets.push(once('crash', mapping.crash()), ['/n_set', NODE.room, 'amp', ROOM.full]);
        if (listening) packets.push(['/n_set', NODE.listen, 'gate', 0]);
        listening = false;
      }
      return at(beat.t, ...packets);
    },
    // A streak starts, now
    crash(level) { send(...once('crash', mapping.crash(level))); },
    // The bed's notes (band.js), at their times. Returns how many are late
    bed(notes) {
      let late = 0;
      for (const {t, kind, level, wide, ...args} of notes) {
        const amp = BED[kind] * level;
        late += 0 < at(t, kind === 'fill' ? once('tom', {amp, wide, vel: 0.5, tune: 1 + 0.01 * (Math.random() - 0.5), pan: args.pan})
          : once(kind, kind === 'shaker' ? {amp: amp * (0.92 + 0.16 * Math.random()), color: Math.random(), pan: 0.25, ...args} : {amp, ...args}));
      }
      return late;
    },
    // While the heart is being read: progress 0..1, or null for silence
    listen(progress) {
      if (progress === null) {
        if (listening) send('/n_set', NODE.listen, 'gate', 0);
        listening = false;
      } else if (!listening) {
        listening = true;
        sent.progress = progress;
        send('/s_new', 'pk_listen', NODE.listen, 0, GROUP.voices, 'amp', LISTEN_AMP, 'progress', progress);
      } else if (Math.abs(progress - sent.progress) > STEP) {
        sent.progress = progress;
        send('/n_set', NODE.listen, 'progress', progress);
      }
    },
    // The half-time feel's long room
    long(v) { if (v !== sent.long) send('/n_set', NODE.room, 'long', sent.long = v); },
    // The face's continuous controls: yaw −1..1 (+ right), mouth 0..1. Smoothed in the synths
    face({yaw, mouth}) {
      if (Math.abs(yaw - (sent.yaw ?? 9)) > STEP) {
        sent.yaw = yaw;
        send('/n_set', NODE.bus, 'pan', TURN_PAN * yaw);
        send('/n_set', NODE.master, 'tilt', yaw);
      }
      if (Math.abs(mouth - (sent.mouth ?? 9)) > STEP) {
        sent.mouth = mouth;
        send('/n_set', NODE.wah, 'mouth', mouth);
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
