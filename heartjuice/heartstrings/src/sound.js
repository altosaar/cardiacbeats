// Sound: SuperCollider's synth engine in an AudioWorklet (SuperSonic),
// playing the SynthDefs of synth/heartstrings.scd. What answers a finger
// goes at once, with no time stamp; what the heart plays goes as a bundle
// stamped with the moment it should be heard, as the root's kick does
// (../../../src/sound.js): performance.now() → AudioContext time through
// getOutputTimestamp, which includes the output's latency → the engine's
// clock. The limiter's look-ahead delays everything by MASTER_DELAY_S
// (measured, test/sound.mjs), so the heart's bundles are sent that much
// earlier.
//
// Each string has a group in the engine. A pluck closes the gate of
// whatever is in it as it adds its own voice, in the same bundle, so a
// string never stacks up, whoever plucks it and whenever that was sent.
//
// SPDX-License-Identifier: GPL-3.0-only

import {SuperSonic} from '../../../vendor/supersonic@0.107.1/dist/supersonic.js';
import {STRINGS} from './strings.js';
import * as mapping from './mapping.js';

const VENDOR = new URL('../../../vendor/supersonic@0.107.1/', import.meta.url).href;
const DEFS = new URL('../synth/defs/', import.meta.url).href;
export const SYNTHS = ['string', 'knock', 'take', 'release', 'listen', 'body', 'hover', 'bow', 'thud', 'bloom', 'verb', 'master'].map(n => `hs_${n}`);
export const MASTER_DELAY_S = 0.003;
const GROUP = {voices: 100, body: 101, verb: 102, master: 103, string: 110, echo: 120};   // string + i, echo + i, inside voices
const NODE = {body: 200, verb: 201, master: 202, first: 1000};
const BLOOM_MS = 3400;
const START_TRIES = 3;
const CLOCK_EVERY_MS = 250, CLOCK_KEEP = 9;
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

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
  let next = NODE.first;
  const synth = (def, args = {}, group = GROUP.voices, id = -1) => ['/s_new', def, id, 1, group, ...Object.entries(args).flat()];
  const start = (...a) => send(...synth(...a));
  for (const g of ['voices', 'body', 'verb', 'master']) send('/g_new', GROUP[g], 1, 0);
  STRINGS.forEach((_, i) => { send('/g_new', GROUP.string + i, 0, GROUP.voices); send('/g_new', GROUP.echo + i, 0, GROUP.voices); });
  start('hs_body', {}, GROUP.body, NODE.body);
  start('hs_verb', {}, GROUP.verb, NODE.verb);
  start('hs_master', {}, GROUP.master, NODE.master);
  await sonic.sync();

  // ---- clocks, as the root's sound.js ----
  const outs = [], engines = [];
  let sampledAt = -Infinity;
  function sampleClocks(now) {
    if (now - sampledAt < CLOCK_EVERY_MS && outs.length) return;
    sampledAt = now;
    const ts = context.getOutputTimestamp?.();
    outs.push(ts?.performanceTime > 0 ? ts.contextTime - ts.performanceTime / 1000
      : context.currentTime - (context.outputLatency || context.baseLatency || 0) - now / 1000);
    engines.push(sonic.clock.now() - context.currentTime);
    for (const a of [outs, engines]) if (a.length > CLOCK_KEEP) a.shift();
  }
  // Context time at which something must leave the engine to be heard at t (ms)
  function toContext(t) {
    sampleClocks(performance.now());
    return t / 1000 + median(outs);
  }
  // What to play as messages, heard at t. Returns how late it is, in ms
  function at(t, packets) {
    const due = toContext(t) - MASTER_DELAY_S, late = 1000 * (context.currentTime - due);
    sonic.sendOSC(SuperSonic.osc.encodeBundle(Math.max(due, context.currentTime) + median(engines), packets));
    return late;
  }

  // A voice on string i, in place of the one there
  const voice = (i, args, group = GROUP.string) => [['/n_set', group + i, 'gate', 0], synth('hs_string', args, group + i)];
  const hovering = STRINGS.map(() => null); // {id, near}
  const bows = STRINGS.map(() => null);     // {id, pull}
  let bloomUntil = 0, listening = null, ahead = [];   // ahead: when plucks already sent will sound

  function stopBow(i) {
    if (bows[i]) send('/n_set', bows[i].id, 'gate', 0);
    bows[i] = null;
  }

  return {
    context, sonic, toContext, at,
    // From a bundle sent now to the ear: how far ahead the heart must be sent, ms
    get delayMs() { return Math.max(0, 1000 * (context.currentTime - toContext(performance.now()) + MASTER_DELAY_S)); },

    // ---- a finger, now ----
    pluck(e) {
      if (e.snap) stopBow(e.string);
      for (const m of voice(e.string, mapping.pluck(e, random))) send(...m);
    },
    grab({string}) {
      stopBow(string);
      bows[string] = {id: next++, pull: 0};
      start('hs_bow', mapping.hover(string), GROUP.voices, bows[string].id);
    },
    pull({string, pull}) {
      const b = bows[string], amount = mapping.pullAmount(pull);
      if (!b || Math.abs(amount - b.pull) < 0.002) return;
      b.pull = amount;
      send('/n_set', b.id, 'pull', amount);
    },
    drop({string}) { stopBow(string); },
    take(i) { start('hs_take', mapping.hover(i)); },
    release(i) { start('hs_release', mapping.hover(i)); },
    // Everything let go: the strings stop, and the room with them
    clear(x = 0.5) {
      STRINGS.forEach((_, i) => { send('/n_set', GROUP.string + i, 'gate', 0); send('/n_set', GROUP.echo + i, 'gate', 0); });
      // What was sent and has not sounded yet cannot be taken back: it is stopped as it begins
      for (const t of ahead) if (t > performance.now()) at(t + 1, STRINGS.flatMap((_, i) => [['/n_set', GROUP.string + i, 'gate', 0], ['/n_set', GROUP.echo + i, 'gate', 0]]));
      ahead = [];
      start('hs_thud', mapping.thud(x, random));
      if (performance.now() > bloomUntil) send('/n_set', NODE.verb, 't_hush', 1);
    },
    // How near a finger is to each string, 0..1: one synth per near string
    hover(near) {
      near.forEach((n, i) => {
        const h = hovering[i];
        if (n > 0 && !h) {
          hovering[i] = {id: next++, near: n};
          start('hs_hover', {...mapping.hover(i), near: n}, GROUP.voices, hovering[i].id);
        } else if (n <= 0 && h) {
          send('/n_set', h.id, 'gate', 0);
          hovering[i] = null;
        } else if (h && Math.abs(n - h.near) > 0.01) {
          h.near = n;
          send('/n_set', h.id, 'near', n);
        }
      });
    },

    // ---- the heart, on its beat ----
    // A beat of player.js: the knock, the string whose turn it is, its echo,
    // a bloom. Returns how late it was sent, in ms
    beat(b) {
      const packets = [synth('hs_knock', mapping.knock(b, random))];
      if (b.string !== null) packets.push(...voice(b.string, mapping.heartPluck(b, random)));
      if (b.bloom !== null) {
        packets.push(synth('hs_bloom', mapping.bloom({strings: b.strings, level: b.bloom}, random)));
        bloomUntil = b.t + BLOOM_MS;
      }
      ahead = ahead.filter(t => t > performance.now());
      if (b.string !== null) ahead.push(b.t, ...b.double ? [b.t + b.periodMs / 2] : []);
      if (b.string !== null && b.double) at(b.t + b.periodMs / 2, voice(b.string, mapping.echo(b, random), GROUP.echo));
      return at(b.t, packets);
    },
    // While the heart is being read: how far, 0..1; null when not
    listen(far) {
      if (far === null) {
        if (listening) send('/n_set', listening.id, 'gate', 0);
        listening = null;
      } else if (!listening) {
        listening = {id: next++, far};
        start('hs_listen', {far}, GROUP.voices, listening.id);
      } else if (Math.abs(far - listening.far) > 0.01) {
        listening.far = far;
        send('/n_set', listening.id, 'far', far);
      }
    },

    // Fades the output, for a page out of sight
    on(yes) {
      if (yes && context.state !== 'running') context.resume();
      send('/n_set', NODE.master, 'amp', yes ? 1 : 0);
    },
    load: () => sonic.getMetrics(),
  };
}
