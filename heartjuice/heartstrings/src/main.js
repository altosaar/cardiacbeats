// The page: browser glue.
//
//   camera frame ─► face-worker ─► model-worker (ME-rPPG) ─► heart.js ─► beats ─┐
//        │              └─► outline                                            ▼
//        └─► hand-worker ─► onHands ─► harp.js ─► events ─► sequence.js ─► player.js
//   pointer, __inject ────────┘                     │                          │
//                                   sound.js, now ◄─┴─► view.js ◄── sound.js, on the beat
//
// The face worker's frames come first (the pulse needs every one); the
// hands skip frames when their model is behind, and when the face's is.
//
// ?input=pointer plays with the mouse, with a simulated pulse; ?heart=72
// simulates one with the camera too. Keys 1 to 8 always pluck.
// window.__heart({bpm, reading, coast}) simulates, __heart(null) stops it;
// window.__inject takes what the hand worker sends. ?delegate=cpu keeps the
// hand model off the graphics card.
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock, hiddenTicks} from '../../../src/capture.js';
import {createSound, preloadSound} from './sound.js';
import {pointerInput} from './pointer.js';
import {Camera} from './camera.js';
import {Harp} from './harp.js';
import {Heart} from './heart.js';
import {Sequence} from './sequence.js';
import {Player} from './player.js';
import {View} from './view.js';

const $ = id => document.getElementById(id), query = new URLSearchParams(location.search);
const FIRST_HINT_MS = 1500, HINT_AFTER_MS = 7000;   // after START; after the last thing played
const STALL_MS = 400;            // no hands' frame for this long: they are taken for lost
const MISSING_MS = 3000, DARK = 0.16;
const TEST_AFTER_MS = 60000, TEST_MS = 12000;       // "Stand up and sit down", after a minute of beats
const FACE_QUEUE = 3;            // frames the face worker may have waiting: late is no harm to the pulse, a gap is
const READOUT_MS = 200, LIGHTS_MS = 100;
const RINGING_MS = 4000;         // after the last pluck, a palm has nothing to silence

const stage = $('stage'), video = $('video'), view = new View($('strings'));
const harp = new Harp(), heart = new Heart(), sequence = new Sequence(), player = new Player(heart, sequence);
let sound = null, pointer = query.get('input') === 'pointer', started = false, held = false;
const camera = new Camera(video, $('camera-name'), $('camera-menu'), e => say(`${e.name === 'NotReadableError' ? 'Another program is using that camera.' : 'That camera did not start.'} Choose another.`, 6000));
const models = {face: 'loading', pulse: 'loading', hands: 'loading'};   // loading, ready or failed
let faceWorker = null, modelWorker = null, handWorker = null, delegate = null;
let faceQueue = 0, handBusy = false, lastHands = -Infinity, faceAt = -Infinity, handAt = -Infinity, light = null;
let startedAt = 0, lastAct = 0, hintAfter = 0, lastPluck = -Infinity, beatingSince = null, tested = false;
let said = null, lastReadout = 0, lastLights = 0;
const perf = {fps: 0, faceMs: 0, modelMs: 0, handMs: 0, lagMs: 0, commandMs: 0, worstMs: 0, frames: 0, faceSkipped: 0, handSkipped: 0, drawMs: 0, beatLateMs: -Infinity};
const counts = {pluck: 0, sweep: 0, palm: 0, grab: 0, drop: 0, take: 0, release: 0, beat: 0, bloom: 0};
const smooth = (k, v, by = 0.1) => { perf[k] = perf[k] ? perf[k] + by * (v - perf[k]) : v; };
const aspect = () => view.w / view.h;

preloadSound();                  // before the workers ask for their models

// ---- from hands to sound, sequence and picture -------------------------------

// Camera points (0..1 of its picture) on the stage: mirrored, and cut as
// object-fit: cover cuts the video
function toStage(points, width, height) {
  const s = Math.max(view.w / width, view.h / height), w = width * s / view.w, h = height * s / view.h;
  return points.map(p => ({x: 0.5 - (p.x - 0.5) * w, y: 0.5 + (p.y - 0.5) * h, z: p.z}));
}

// What joined and left the sequence
function changed({took, let: gone}) {
  for (const i of took) sound?.take(i);
  for (const i of gone) sound?.release(i);
  counts.take += took.length;
  counts.release += gone.length;
  view.order = [...sequence.order];
}

function answer(events, t0) {
  // The note first, whatever it means
  for (const e of events) if (['pluck', 'grab', 'pull', 'drop'].includes(e.type)) sound?.[e.type](e);
  sound?.hover(harp.state.near);
  const now = performance.now();
  if (events.some(e => e.type !== 'pull')) {
    smooth('commandMs', now - t0, 0.2);
    perf.worstMs = Math.max(perf.worstMs, now - t0);
  }
  for (const e of events) {
    if (e.type in counts) counts[e.type]++;
    if (e.type === 'pluck') {
      lastPluck = now;
      const wasHeld = e.snap > 0 && sequence.has(e.string);
      sequence.double(e.string, false);
      // Let go of after a pull, a chosen string stays chosen
      if (!wasHeld) changed(sequence.pluck(now, e.string));
    } else if (e.type === 'sweep') changed(sequence.sweep(now, e.strings));
    else if (e.type === 'grab') sequence.double(e.string, true);
    else if (e.type === 'drop') sequence.double(e.string, false);
    else if (e.type === 'palm') {
      if (sequence.order.length || now - lastPluck < RINGING_MS) sound?.clear(e.x);
      sequence.clear();
      changed({took: [], let: []});
      lastPluck = -Infinity;
    }
    view.event(e, now);
  }
  if (events.length || harp.state.near.some(n => n > 0)) act(now);
}

function act(now) {
  lastAct = now;
  hintAfter = HINT_AFTER_MS;
  view.hint(null);
}

function onHands(data) {
  const t0 = performance.now(), t = data.t ?? t0;
  if (t <= lastHands) return;    // time only goes on
  lastHands = t;
  const {width = view.w, height = view.h} = data;
  if (data.landmarks.length) handAt = t0;
  const events = harp.push({t, aspect: aspect(), hands: data.landmarks.map((lm, i) => ({pts: toStage(lm, width, height), world: data.worldLandmarks?.[i] ?? null}))});
  answer(events, t0);
  view.hands(harp.state);
}
window.__inject = onHands;

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') help(false);
  if (e.key === '?') help($('info').hidden);
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !/^[1-8]$/.test(e.key) || !started) return;
  const t0 = performance.now();
  answer(harp.key(t0, e.key - 1), t0);
});

// ---- the heart ---------------------------------------------------------------

window.__heart = options => heart.simulate(options, performance.now());

function beat(now) {
  if (!started) return;
  for (const b of player.step(now, sound?.delayMs ?? 0)) {
    const late = sound?.beat(b);
    if (late !== undefined) perf.beatLateMs = late;
    view.beat(b);
    counts.beat++;
    if (b.bloom !== null) counts.bloom++;
  }
}

// ---- the camera and its three models -------------------------------------------

function startWorkers() {
  const crops = new MessageChannel();
  modelWorker = new Worker(new URL('../../../src/model-worker.js', import.meta.url), {type: 'module'});
  modelWorker.postMessage({port: crops.port2}, [crops.port2]);
  modelWorker.onmessage = ({data}) => {
    if (data.type === 'ready') models.pulse = 'ready';
    else if (data.type === 'error') { models.pulse = 'failed'; console.warn(data.message); }
    else {
      if (data.error) console.warn(data.error);
      if (data.ms) smooth('modelMs', data.ms);
      heart.sample(data.t, Number.isFinite(data.rppg) ? data.rppg : null, performance.now());
    }
  };
  faceWorker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
  faceWorker.onmessage = ({data}) => {
    if (data.type === 'ready' || data.type === 'error') {
      models.face = data.type === 'ready' ? 'ready' : 'failed';
      if (data.message) console.warn(data.message);
      // One after the other: two workers fetching MediaPipe's wasm at once abort each other
      startHandWorker();
      return;
    }
    faceQueue--;
    if (data.message) console.warn(data.message);
    smooth('faceMs', data.ms);
    light = data.light;
    const now = performance.now();
    if (data.face) { faceAt = now; heart.seen(now); view.outline(toStage(data.face, data.width, data.height), now); }
  };
  for (const [worker, what] of [[modelWorker, 'pulse'], [faceWorker, 'face']]) worker.onerror = e => { models[what] = 'failed'; console.warn(e.message); };
  faceWorker.postMessage({type: 'init', port: crops.port1}, [crops.port1]);
}

function startHandWorker() {
  handWorker = new Worker(new URL('./hand-worker.js', import.meta.url), {type: 'module'});
  handWorker.onmessage = ({data}) => {
    if (data.type === 'ready') { models.hands = 'ready'; delegate = data.delegate; }
    else if (data.type === 'error') handsFailed(data.message);
    else {
      handBusy = false;
      if (data.message) console.warn(data.message);
      smooth('handMs', data.ms);
      smooth('lagMs', performance.now() - data.t);
      if (!pointer && !held && !document.hidden) onHands(data);
    }
  };
  handWorker.onerror = e => handsFailed(e.message);
  handWorker.postMessage({type: 'init', delegate: query.get('delegate')?.toUpperCase()});
}
function handsFailed(why) {
  models.hands = 'failed';
  console.warn(why);
  listen();
  say('The hand model did not load. Play with the mouse, or keys 1 to 8.', 8000);
}

async function startCamera() {
  await camera.start();
  let last = null;
  frameClock(video, ({captureTime}) => {
    perf.frames++;
    if (last !== null && captureTime > last) smooth('fps', 1000 / (captureTime - last));
    last = captureTime;
    const face = models.face === 'ready' && faceQueue < FACE_QUEUE, hands = models.hands === 'ready' && !handBusy && !pointer && faceQueue < 2;
    if (models.face === 'ready' && !face) perf.faceSkipped++;
    if (models.hands === 'ready' && !hands) perf.handSkipped++;
    if (!face && !hands) return;
    if (face) faceQueue++;
    if (hands) handBusy = true;
    createImageBitmap(video).then(async bitmap => {
      const copy = face && hands ? await createImageBitmap(bitmap) : bitmap;
      if (face) faceWorker.postMessage({type: 'frame', t: captureTime, bitmap}, [bitmap]);
      if (hands) handWorker.postMessage({type: 'frame', t: captureTime, bitmap: copy}, [copy]);
    }).catch(() => { if (face) faceQueue--; if (hands) handBusy = false; });
  });
}

// No camera: the mouse, and a pulse that says it is made up
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  stage.classList.add('pointer');
  pointerInput($('strings'), aspect, onHands);
}
function usePointer(why) {
  pointer = true;
  if (why) say(`${why} Play with the mouse, or keys 1 to 8.`, 10000);
  listen();
  if (!heart.sim) window.__heart({bpm: Number(query.get('heart')) || 72, reading: 6});
}

// ---- the page ------------------------------------------------------------------

function say(text, ms) { said = {text, until: performance.now() + ms}; }

function help(open) {
  $('info').hidden = !open;
  $('help').textContent = open ? '×' : '?';
  $('help').setAttribute('aria-expanded', open);
}
$('help').addEventListener('click', () => help($('info').hidden));

$('start').addEventListener('click', async () => {
  $('start').disabled = true;
  // Both in the click: the sound must be, and the camera asks at once
  const audio = createSound(), cam = pointer ? null : startCamera();
  const sounds = audio.then(s => { sound = window.sound = s; s.on(!document.hidden); }, e => { say('The sound did not start. Reload the page.', 1e9); console.warn(e); });
  await cam?.catch(e => { console.warn(e.message); usePointer(e.name === 'NotAllowedError' ? 'The camera is not allowed.' : 'No camera was found.'); });
  if (pointer) usePointer();
  await sounds;
  $('intro').hidden = true;
  $('top').hidden = false;
  stage.classList.add('live');
  started = true;
  startedAt = lastAct = performance.now();
  hintAfter = FIRST_HINT_MS;
  view.hint(null);
  if (!pointer && query.has('heart')) window.__heart({bpm: Number(query.get('heart')) || 72, reading: 6});
});

// The three lights, and the one line under them
function lights(now, s) {
  const set = (id, state, words) => {
    const el = $(id);
    if (el.dataset.state !== state) el.dataset.state = state;
    if (el.lastElementChild.textContent !== words) el.lastElementChild.textContent = words;
  };
  const face = now - faceAt < 500, hands = now - handAt < 300;
  const model = (k, on) => pointer && k !== 'hands' ? 'off' : models[k] === 'ready' || (k === 'hands' && (pointer || on)) ? (on ? 'on' : 'off') : models[k];
  const words = {loading: 'loading', failed: 'did not load'};
  const f = model('face', face), h = model('hands', hands);
  set('light-face', f, words[f] ?? '');
  set('light-hands', h, words[h] ?? '');
  const p = s.simulated || models.pulse === 'ready' ? {looking: 'off', reading: 'filling', beating: 'beating', coasting: 'coasting'}[s.name] : models.pulse;
  set('light-pulse', p, words[p] ?? (s.simulated ? 'simulated' : p === 'filling' ? (s.secondsLeft > 0 ? `${s.secondsLeft} s` : '…') : p === 'coasting' ? 'from memory' : ''));
  $('light-pulse').style.setProperty('--far', s.progress);

  if (s.name !== 'beating') beatingSince = null;
  else beatingSince ??= now;
  let line = '';
  if (said && now < said.until) line = said.text;
  else if (!pointer && models.face === 'ready') {
    const missing = now - Math.max(startedAt, faceAt) > (s.name === 'looking' ? 300 : MISSING_MS);
    if (light !== null && light < DARK && (missing || s.weak)) line = 'Too dark: face a light';
    else if (s.name === 'looking') line = missing ? 'Show your face' : '';
    else if (s.name === 'coasting') line = 'Hold still, face a light';
    else if (s.weak && s.name === 'reading') line = 'Hold still, face a light';
    else if (models.hands === 'ready' && !held && now - Math.max(startedAt, handAt) > MISSING_MS && !sequence.order.length) line = 'Raise a hand into the picture';
    else if (s.name === 'reading') line = 'Listening for your heart';
  }
  if (!line && !tested && beatingSince !== null && now - beatingSince > TEST_AFTER_MS && !s.simulated) {
    tested = true;
    say(line = 'Stand up and sit down, and listen to it speed up.', TEST_MS);
  }
  if ($('note').textContent !== line) { $('note').textContent = line; $('note').hidden = !line; }
}

function readout(now, s) {
  const h = harp.state.hands, c = heart.pipe.filter.state(now), m = heart.pipe.last?.model;
  const rows = {
    'Camera': pointer ? 'off' : `${perf.fps.toFixed(0)} frames a second${light === null ? '' : `, brightness ${(100 * light).toFixed(0)} %`}`,
    'Face model': pointer ? 'off' : models.face === 'ready' ? `${perf.faceMs.toFixed(1)} ms a frame, ${perf.faceSkipped} skipped` : models.face,
    'Pulse model': pointer ? 'off' : models.pulse === 'ready' ? `${perf.modelMs.toFixed(1)} ms a frame` : models.pulse,
    'Hand model': pointer ? 'off' : models.hands === 'ready' ? `${perf.handMs.toFixed(1)} ms a frame on the ${delegate}, ${perf.handSkipped} skipped` : models.hands,
    'Heart': `${s.name}${s.simulated ? ', SIMULATED' : ''}${s.bpm ? `, ${s.bpm.toFixed(1)} BPM` : ''}${s.rest ? `, at rest ${s.rest.toFixed(0)}` : ''}`,
    'Last window': m && !s.simulated ? `${m.bpm?.toFixed(1)} BPM, SNR ${m.snrDb?.toFixed(1)} dB` : '–',
    'How sure': s.bpm ? `${(100 * s.sure).toFixed(0)} %${s.simulated ? '' : `, next beat ± ${c.sigmaPhaseMs?.toFixed(0)} ms`}` : '–',
    'Sequence': sequence.order.length ? `${sequence.order.map(i => i + 1).join(' ')}, ${sequence.passes} times through` : 'empty',
    'Camera to page': pointer ? '–' : `${perf.lagMs.toFixed(0)} ms`,
    'Gesture to sound': `${perf.commandMs.toFixed(2)} ms, worst ${perf.worstMs.toFixed(2)}`,
    'Beat to engine': counts.beat ? `${(-perf.beatLateMs).toFixed(0)} ms ahead` : '–',
    'Audio output': sound ? `${(1000 * (sound.context.outputLatency || sound.context.baseLatency)).toFixed(0)} ms` : 'off',
    'Drawing': `${perf.drawMs.toFixed(1)} ms`,
    'Hands': h.length ? h.map(k => `pinch gap ${k.gap.toFixed(2)}, ${k.speed.toFixed(1)} palms/s${k.damping ? ', at rest' : ''}${k.hold ? `, pull ${k.hold.pull.toFixed(2)}` : ''}`).join('; ') : 'none',
    'So far': Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', '),
  };
  const dl = $('readout');
  if (!dl.children.length) for (const k of Object.keys(rows)) dl.append(Object.assign(document.createElement('dt'), {textContent: k}), document.createElement('dd'));
  Object.values(rows).forEach((v, i) => { const dd = dl.children[2 * i + 1]; if (dd.textContent !== v) dd.textContent = v; });
}

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  beat(now);
  // Frames have stopped coming: nothing is held for ever
  if (harp.hands.length && now - lastHands > STALL_MS) onHands({landmarks: [], t: now});
  const s = heart.state(now);
  // The ghost: behind START, and whenever nobody has played for a while and nothing is chosen
  if (!started || (now - lastAct > hintAfter && !sequence.order.length)) view.hint(now);
  view.heart = started ? s : null;
  view.coming = player.coming;
  view.draw(now);
  smooth('drawMs', performance.now() - now);
  if (started) sound?.listen(s.name === 'reading' && !document.hidden ? s.progress : null);
  if (started && now - lastLights > LIGHTS_MS) { lastLights = now; lights(now, s); }
  if (!$('info').hidden && now - lastReadout > READOUT_MS) { lastReadout = now; readout(now, s); }
}
requestAnimationFrame(frame);
// Out of sight the beats go on, unheard, so they are in step on the return
hiddenTicks(beat);

document.addEventListener('visibilitychange', () => {
  sound?.on(!document.hidden);
  if (document.hidden && harp.hands.length) onHands({landmarks: [], t: Math.max(performance.now(), lastHands + 100)});
});

if (!pointer) startWorkers();
window.heartstrings = {harp, heart, sequence, player, view, perf, counts, camera, models, hold: yes => { held = yes; },
  state: () => ({...heart.state(performance.now()), models: {...models}, delegate, pointer, started, order: [...sequence.order], light})};
