// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/cardiacbeats.scd. Every event goes to the
// engine as a bundle stamped with the moment it should be heard, so timing
// does not depend on this thread.
//
// Times map performance.now() → AudioContext time through
// getOutputTimestamp (which pairs a context time with the moment it leaves
// the speakers, so output latency is included) → the engine's NTP clock,
// a constant ahead of context time. The limiter looks ahead, which delays
// everything by MASTER_DELAY_S (measured, test/sound.mjs); events are sent
// that much earlier.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../vendor/supersonic@0.107.1/dist/supersonic.js';

const VENDOR = new URL('../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
const SYNTHS = ['kick', 'voice', 'bass', 'padfx', 'bell', 'pluck', 'crash', 'hall', 'master'].map(n => `cb_${n}`);
export const MASTER_DELAY_S = 0.006;
const GROUP = {voices: 100, fx: 101, hall: 102, master: 103};
const NODE = {voice: 200, bass: 204, padfx: 210, hall: 211, master: 212};
const BASS_AMP = 0.09;
const VOICE_PAN = [-0.55, 0.3, -0.25, 0.6];
const CLOCK_EVERY_MS = 250, CLOCK_KEEP = 9;
const LATE_MS = 30;              // a note later than this is left out; a kick never is
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

// The kick follows the harmony's root, kept between 49 and 69 Hz by taking
// the root or its fifth
export function kickHz(root) {
  const midi = [0, 7].map(i => 31 + (((root + i - 31) % 12) + 12) % 12).find(m => m <= 37);
  return 440 * 2 ** ((midi - 69) / 12);
}

// SuperSonic gives its workers 5 s to start, which they miss when their
// files queue behind the page's models. So main.js calls this before it
// asks for those: from then on the files come from the browser's cache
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
export async function createSound() {
  // iOS: play with the ringer switch off, as a music app does
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const phone = matchMedia('(pointer: coarse)').matches;
  // 0: the smallest buffer the browser has (Chrome: 140 frames, 3 ms, against 279 for 'interactive'; Firefox: the same)
  const context = new AudioContext({latencyHint: phone ? 'balanced' : 0, sampleRate: 48000});
  context.resume();
  const sonic = await startEngine(context);
  const send = (...m) => sonic.send(...m);
  Object.values(GROUP).forEach(id => send('/g_new', id, 1, 0));
  send('/s_new', 'cb_master', NODE.master, 0, GROUP.master);
  send('/s_new', 'cb_hall', NODE.hall, 0, GROUP.hall);
  send('/s_new', 'cb_padfx', NODE.padfx, 0, GROUP.fx);
  await sonic.sync();

  const outs = [], engines = [];
  let sampledAt = -Infinity, started = false, freq = 52;
  // Medians of the last readings: each one is quantized to an audio block
  function sampleClocks(now) {
    if (now - sampledAt < CLOCK_EVERY_MS && outs.length) return;
    sampledAt = now;
    const ts = context.getOutputTimestamp?.();
    outs.push(ts?.performanceTime > 0 ? ts.contextTime - ts.performanceTime / 1000
      : context.currentTime - (context.outputLatency || context.baseLatency || 0) - now / 1000);
    engines.push(sonic.clock.now() - context.currentTime);
    for (const a of [outs, engines]) if (a.length > CLOCK_KEEP) a.shift();
  }
  // Context time at which something must sound to be heard at t (ms)
  function toContext(t) {
    sampleClocks(performance.now());
    return t / 1000 + median(outs);
  }
  // What to play as messages, heard at t. Returns how late it is, in ms
  function at(t, ...packets) {
    const due = toContext(t) - MASTER_DELAY_S, late = 1000 * (context.currentTime - due);
    sonic.sendOSC(SuperSonic.osc.encodeBundle(Math.max(due, context.currentTime) + median(engines), packets));
    return late;
  }
  const lateBy = t => 1000 * (context.currentTime - (toContext(t) - MASTER_DELAY_S));

  function chord({t, chord: c, glideS, release}) {
    freq = kickHz(c.root);
    if (!started) {
      started = true;
      at(t, ...c.voices.map((midi, i) => ['/s_new', 'cb_voice', NODE.voice + i, 1, GROUP.voices,
        'midi', midi, 'pan', VOICE_PAN[i], 'amp', 0.15]),
        ['/s_new', 'cb_bass', NODE.bass, 1, GROUP.voices, 'midi', c.bass, 'amp', BASS_AMP]);
      return;
    }
    at(t, ...c.voices.map((midi, i) => ['/n_set', NODE.voice + i, 'glide', glideS * (0.8 + 0.13 * i), 'midi', midi]),
      ['/n_set', NODE.bass, 'glide', 0.4 * glideS, 'midi', c.bass, 'amp', BASS_AMP * (release ? 1.25 : 1)]);
  }

  return {
    context, sonic, toContext,
    // Events from conductor.js. Returns true when the kick was already due.
    // atOnce: the answer to a movement, which could not be sent ahead: the
    // first note as soon as the output allows (its latency may be 200 ms,
    // wireless), the others as far behind it as written
    play(events, atOnce = false) {
      let kickLate = false;
      const shift = atOnce && events.length ? Math.max(0, lateBy(Math.min(...events.map(e => e.t)))) : 0;
      // The chord first: the kick is tuned to it
      for (const e of [...events].sort((a, b) => (b.kind === 'chord') - (a.kind === 'chord'))) {
        if (e.kind === 'chord') chord(e);
        else if (e.kind === 'kick') {
          kickLate = at(e.t, ['/s_new', 'cb_kick', -1, 0, GROUP.voices, 'freq', freq, 'conf', e.sure,
            'rel', Math.min(0.55, 0.62 * 60 / e.bpm)]) > 0;
        } else if (atOnce || lateBy(e.t) < LATE_MS) {
          const {kind, t, ...args} = e;
          at(t + shift, ['/s_new', `cb_${kind}`, -1, 0, GROUP.voices, ...Object.entries(args).flat()]);
        }
      }
      return kickLate;
    },
    // Now: a blink cannot be foreseen
    bell(b) {
      if (b) send('/s_new', 'cb_bell', -1, 0, GROUP.voices, 'midi', b.midi, 'pan', b.pan, 'amp', b.amp);
    },
    // Now: a pinch's crash, {amp, pan}
    crash({amp, pan}) { send('/s_new', 'cb_crash', -1, 0, GROUP.voices, 'amp', amp, 'pan', pan); },
    mouth(v) { send('/n_set', NODE.padfx, 'mouth', v); },
    timbre({t60, shimmer, wet, damp, tone, near, stereo, detune, warm}) {
      send('/n_set', NODE.padfx, 'tone', tone, 'near', near, 'stereo', stereo, 'wet', wet);
      send('/n_set', NODE.hall, 't60', t60, 'shimmer', shimmer, 'damp', damp);
      if (started) send('/n_set', GROUP.voices, 'detune', detune, 'warm', warm);
    },
    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
    load: () => sonic.getMetrics(),
  };
}
