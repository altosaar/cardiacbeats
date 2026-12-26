// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/airharp.scd. Everything answers a gesture,
// so every message goes at once, with no time stamp.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {STRINGS} from './strings.js';
import * as mapping from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['string', 'body', 'hover', 'bow', 'thud', 'bloom', 'verb', 'master'].map(n => `ah_${n}`);
const GROUP = {voices: 100, body: 101, verb: 102, master: 103};
const NODE = {body: 200, verb: 201, master: 202, hover: 300, bow: 400, first: 1000};
const MAX_VOICES = 16;
const RELEASE_MS = 30, STEAL_S = 0.005;
const BLOOM_MS = 3400;
const START_TRIES = 3;

// Fetched before anything else, so the engine finds its files in the cache:
// it gives its workers 5 s to start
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
  // iOS: play with the ringer switch off, as a music app does
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const phone = matchMedia('(pointer: coarse)').matches;
  const context = new AudioContext({latencyHint: phone ? 'balanced' : 0, sampleRate: 48000});
  context.resume();
  const sonic = await startEngine(context);
  const send = (...m) => sonic.send(...m);
  const start = (def, id, group, args = {}) => send('/s_new', def, id, 1, group, ...Object.entries(args).flat());
  Object.values(GROUP).forEach(id => send('/g_new', id, 1, 0));
  start('ah_body', NODE.body, GROUP.body);
  start('ah_verb', NODE.verb, GROUP.verb);
  start('ah_master', NODE.master, GROUP.master);
  await sonic.sync();

  const voices = STRINGS.map(() => null);   // each string's ringing voice, {id, until}
  let leaving = [];                         // voices let go but not yet silent, {id, gone}
  const hovering = STRINGS.map(() => null); // {id, near}
  const bows = STRINGS.map(() => null);     // {id, pull}
  let next = NODE.first, bloomUntil = 0;

  // Only a voice that is still there: the engine complains of others
  function release(i, now) {
    const v = voices[i];
    voices[i] = null;
    if (!v || now > v.until) return false;
    send('/n_set', v.id, 'gate', 0);
    leaving.push({id: v.id, gone: now + RELEASE_MS});
    return true;
  }

  function stopBow(i) {
    if (bows[i]) send('/n_set', bows[i].id, 'gate', 0);
    bows[i] = null;
  }

  return {
    context, sonic,
    // A string's old voice goes as its new one comes: they do not stack
    pluck(e) {
      const now = performance.now(), id = next++;
      stopBow(e.string);
      release(e.string, now);
      leaving = leaving.filter(v => now < v.gone);
      while (leaving.length && leaving.length + voices.filter(v => v && now < v.until).length >= MAX_VOICES) send('/n_set', leaving.shift().id, 'rel', STEAL_S);
      const p = mapping.pluck(e, random);
      start('ah_string', id, GROUP.voices, p);
      voices[e.string] = {id, until: now + 1250 * p.decay};
    },
    damp(e) {
      const now = performance.now();
      e.strings.forEach(i => release(i, now));
      start('ah_thud', -1, GROUP.voices, mapping.damp(e, random));
      // Nothing else rings: the room stops with the strings
      if (now > bloomUntil && !voices.some(v => v && now < v.until)) send('/n_set', NODE.verb, 't_hush', 1);
    },
    grab({string}) {
      release(string, performance.now());
      stopBow(string);
      bows[string] = {id: next++, pull: 0};
      start('ah_bow', bows[string].id, GROUP.voices, mapping.hover(string));
    },
    pull({string, pull}) {
      const b = bows[string], amount = mapping.pullAmount(pull);
      if (!b || Math.abs(amount - b.pull) < 0.002) return;
      b.pull = amount;
      send('/n_set', b.id, 'pull', amount);
    },
    drop({string}) { stopBow(string); },
    bloom(e) {
      bloomUntil = performance.now() + BLOOM_MS;
      start('ah_bloom', -1, GROUP.voices, mapping.bloom(e, random));
    },
    // How near a finger is to each string, 0..1: one synth per near string
    hover(near) {
      near.forEach((n, i) => {
        const h = hovering[i];
        if (n > 0 && !h) {
          hovering[i] = {id: next++, near: n};
          start('ah_hover', hovering[i].id, GROUP.voices, {...mapping.hover(i), near: n});
        } else if (n <= 0 && h) {
          send('/n_set', h.id, 'gate', 0);
          hovering[i] = null;
        } else if (h && Math.abs(n - h.near) > 0.01) {
          h.near = n;
          send('/n_set', h.id, 'near', n);
        }
      });
    },
    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
    load: () => sonic.getMetrics(),
  };
}
