// The page: camera → face worker → singer and heart → sound and picture.
//
//   face-worker ─┬─► gestures.js (Singer: mouth, lips, eyebrows)
//                └─ by a port of its own ─► the root's model-worker (ME-rPPG)
//                     ─► heart.js (Heart, on the root's pipeline.js): beats, ahead of time
//   hand-worker ───► gestures.js (the fingertip on the ladder)
//
//   ?input=pointer   play with the mouse or a finger, on a drawn face and hand
//   ?heart=72        a simulated pulse, after ten seconds of "reading" (0: none is
//                    ever found). The pointer has one of 72 by itself
//   window.__inject(x, t)   one face, through the same path as the worker's
//                    answer: x is what the worker sends, or a pose for puppet.js,
//                    or null for no face; x.hand {x, y} (shares of the stage) a
//                    fingertip, null for none
//   window.__heart({bpm, good, face, readS})   a simulated pulse, from now on
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock, hiddenTicks} from '../../../src/capture.js';
import {Singer} from './gestures.js';
import {Heart, Reading, Simulated} from './heart.js';
import {Cameras} from './cameras.js';
import {createSound, preloadSound} from './sound.js';
import {puppet, puppetHand} from './puppet.js';
import {Pointer} from './pointer.js';
import {View} from './view.js';
import {INDEX_TIP} from './mesh.js';

const HAND_SEEN_MS = 300;        // a hand is in sight this long after it was last found
const MISSING_MS = 3000;         // before a line says what is missing
const DARK = 0.16;               // a face, or a picture, darker than this (0..1)
const TRY_AFTER_MS = 60000, TRY_FOR_MS = 12000;   // of beating: "stand up and sit down"

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search), byPointer = query.get('input') === 'pointer';
const stage = $('stage'), video = $('video'), startButton = $('start'), intro = $('intro'), note = $('note'), say = $('say');
const view = new View($('overlay'));
const singer = new Singer(byPointer ? {rest: {}} : {});
const asked = query.get('heart') ?? (byPointer ? '72' : null);
const heart = new Heart(asked === null ? new Reading() : new Simulated({bpm: Number(asked), readS: 10}));
let sound = null, audio = null, started = false, live = false, injected = false;
let faceWorker = null, modelWorker = null, handWorker = null;
let faceReady = byPointer, modelReady = byPointer, handReady = byPointer, faceBusy = false, handBusy = false;
let waiting = null;              // the frame that waits while the face worker is busy: one, the newest
let handNext = null, gaveWay = false;   // the newest frame, for when the hand worker is free; whether it did without the last one
const looks = [];                // when the last second's looks for a hand came back
let handSeenAt = -Infinity, light = 0.5;
const due = [];                  // beats whose rewards are still to be asked for
const perf = {faceMs: 0, modelMs: 0, handMs: 0, fps: 0, handleMs: 0, handleMaxMs: 0, sinceCaptureMs: 0, lastFrame: null, frames: 0, dropped: 0, late: 0, beats: 0, hands: 0, yielded: 0, errors: []};
const follow = (k, v, a = 0.1) => { perf[k] += a * (v - perf[k]); };

document.body.classList.toggle('pointer', byPointer);
preloadSound();
if (!byPointer) startWorkers();

// ---- the one path from a face or a hand to a sound and a picture -----------

function answer(events, data, t0, t) {
  sound?.frame(singer.state, events, t0);
  if (sound) {
    const ms = performance.now() - t0;
    follow('handleMs', ms);
    if (events.length) perf.handleMaxMs = Math.max(perf.handleMaxMs, ms);
  }
  if (t !== undefined) follow('sinceCaptureMs', performance.now() - t);
  view.push(singer.state, events, data, t0);
}

function onFace(data) {
  const t0 = performance.now(), o = data.shape?.outer;
  if (o) data.x = view.point({x: (o[0].x + o[10].x) / 2, y: 0}).x / view.w;
  if (data.light !== undefined && data.light !== null) light += 0.1 * (data.light - light);
  answer(singer.push(data.t, data.scores ? data : null), data, t0, data.t);
  if (perf.lastFrame !== null && data.t > perf.lastFrame) follow('fps', Math.min(200, 1000 / (data.t - perf.lastFrame)));
  perf.lastFrame = data.t;
  live = true;
}

function onHand(data) {
  const t0 = performance.now();
  if (data.frame) view.frame = data.frame;
  view.pushHand(data.points);
  if (data.points) handSeenAt = t0;
  const tip = data.points && view.point(data.points[INDEX_TIP]);
  answer(singer.hand(data.t, tip && {x: tip.x / view.w, y: tip.y / view.h}), null, t0);
}

// Frames have stopped, or the face is gone: held sounds are let go
function tick(now) {
  const events = singer.tick(now);
  if (events.length) answer(events, null, performance.now());
}

window.__inject = (x, t = performance.now()) => {
  injected = true;
  const tip = x?.hand;
  onFace(x === null ? {t, scores: null} : x.scores ? {...x, t} : {...puppet(x, view.frame), t});
  if (tip !== undefined) playHand(tip, t);
};
// A made-up hand with its fingertip at a place on the stage
function playHand(tip, t) {
  const {w, h} = view.frame, k = Math.max(view.w / w, view.h / h);
  onHand({t, frame: view.frame, points: tip && puppetHand({x: 0.5 - (tip.x - 0.5) * view.w / (w * k), y: 0.5 + (tip.y - 0.5) * view.h / (h * k)}, view.frame).points});
}
window.__heart = options => {
  if (heart.source instanceof Simulated) heart.source.set(options);
  else { rest(); heart.use(new Simulated(options)); }
};

// ---- the heart -------------------------------------------------------------

function rest() {
  due.length = 0;
  sound?.still();
  view.still();
}

// Per display frame; out of sight on a worker's ticks, so that the reading
// and the beats go on
function play(now) {
  const {beats, stopped} = heart.step(now, sound?.latencyMs);
  if (stopped) rest();
  for (const beat of beats) {
    if (sound && sound.beat(beat) > 0) perf.late++;
    perf.beats++;
    view.beat(beat);
    due.push(beat);
  }
  // On the beat, or as long before it as the sound needs: what a held note earns
  while (due.length && due[0].t - now < (sound?.leadMs ?? 0)) {
    const {t} = due.shift(), events = singer.beat(t);
    if (!events.length) continue;
    sound?.reward(singer.state, events, t);
    view.push(singer.state, events, null, t);
  }
  sound?.listen(started && live ? heart.status : {phase: 'looking'});
}

// ---- where faces and hands come from ---------------------------------------

function startWorkers() {
  const broken = what => ({data}) => { if (data.type === 'error') fail(`The ${what} model did not load (${data.message}).`); };
  modelWorker = new Worker(new URL('../../../src/model-worker.js', import.meta.url), {type: 'module'});
  faceWorker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
  // The face worker's crops go straight to the model worker
  const crops = new MessageChannel();
  modelWorker.postMessage({port: crops.port2}, [crops.port2]);
  modelWorker.addEventListener('message', broken('pulse'));
  faceWorker.addEventListener('message', broken('face'));
  modelWorker.addEventListener('message', ({data}) => {
    if (data.type === 'ready') modelReady = true;
    if (data.type !== 'rppg') return;
    if (data.error && perf.errors.length < 5) perf.errors.push(data.error);
    if (Number.isFinite(data.ms)) follow('modelMs', data.ms);
    heart.source.sample?.(data.t, Number.isFinite(data.rppg) ? data.rppg : null, performance.now());
  });
  faceWorker.addEventListener('message', ({data}) => {
    if (data.type === 'ready') { faceReady = true; startHands(); }
    if (data.type !== 'face') return;
    faceBusy = false;
    follow('faceMs', data.ms);
    if (waiting) { const next = waiting; waiting = null; sendFace(next); }
    if (!injected && !document.hidden) onFace(data);
  });
  // The sound's files first, which are small
  preloadSound().then(() => faceWorker.postMessage({type: 'init', port: crops.port1}, [crops.port1]));
}

// After the face's: two workers that fetch MediaPipe's wasm at once abort one
// of the compilations. Without hands the page still sings
function startHands() {
  handWorker = new Worker(new URL('./hand-worker.js', import.meta.url), {type: 'module'});
  handWorker.addEventListener('message', ({data}) => {
    if (data.type === 'ready') handReady = true;
    if (data.type === 'error') perf.errors.push(`hands: ${data.message}`);
    if (data.type !== 'hand') return;
    handBusy = false;
    follow('handMs', data.ms);
    perf.hands++;
    const now = performance.now();
    looks.push(now);
    while (looks[0] < now - 1000) looks.shift();
    if (handNext) { const next = handNext; handNext = null; lookForHand(next); }
    if (!injected && !document.hidden) onHand(data);
  });
  handWorker.postMessage({type: 'init'});
}

function sendFace(frame) {
  faceBusy = true;
  faceWorker.postMessage({type: 'frame', ...frame}, [frame.bitmap]);
}

// One look at a time, and next the newest frame: waiting for the frame after
// the look would halve the looks, for one takes about as long as a frame
function lookForHand(frame) {
  if (handBusy) { handNext?.bitmap.close(); handNext = frame; return; }
  handBusy = true;
  handWorker.postMessage({type: 'frame', ...frame}, [frame.bitmap]);
}

// Every frame is for both workers; for the face, whose pulse needs them all,
// also out of sight. The hand gives way only when the face has two frames to
// do already, and never twice running: however slow the face worker, the hand
// gets every other frame. (That the face is busy says nothing: on many a
// machine it is, whenever a frame comes)
function onFrame({captureTime: t}) {
  if (!faceReady) return;
  perf.frames++;
  const wanted = handReady && !document.hidden;
  gaveWay = wanted && faceBusy && waiting !== null && !gaveWay;
  if (gaveWay) perf.yielded++;
  const forHand = wanted && !gaveWay;
  createImageBitmap(video).then(async bitmap => {
    // The video is read once; the hand gets a copy
    const copy = forHand ? await createImageBitmap(bitmap).catch(() => null) : null;
    if (copy) lookForHand({t, bitmap: copy});
    if (!faceBusy) return sendFace({t, bitmap});
    if (waiting) { perf.dropped++; waiting.bitmap.close(); }
    waiting = {t, bitmap};
  }, () => { perf.dropped++; });
}

const cameras = new Cameras(video, $('camera'), {failed: e => fail(`That camera did not open (${e.message}).`)});

function playPointer() {
  view.resize();
  $('camera').hidden = true;
  const pointer = new Pointer(stage, {ignore: target => !!target.closest?.('button, a, #info'),
    rate: d => { const s = heart.source; if (s.simulated && s.bpm) s.set({bpm: Math.min(150, Math.max(42, s.bpm + d))}); }});
  const step = now => {
    if (injected || document.hidden) return;
    view.frame = {w: view.w, h: view.h};
    const {y, ...pose} = pointer.at(now);
    onFace({...puppet(pose, view.frame), t: now});
    playHand(y === null ? null : {x: 1 - Math.max(100, 0.2 * view.w) / view.w, y}, now);
  };
  const loop = now => { requestAnimationFrame(loop); step(now); };
  requestAnimationFrame(loop);
}

// ---- the page --------------------------------------------------------------

function fail(message) {
  note.hidden = false;
  note.textContent = `${message} `;
  const a = document.createElement('a');
  a.href = '?input=pointer';
  a.textContent = 'Play with the mouse instead.';
  note.append(a);
}

startButton.addEventListener('click', async () => {
  if (started) return;
  started = true;
  startButton.disabled = true;
  note.hidden = true;
  // Inside the click, for autoplay; once, however often the camera is retried
  audio ??= createSound().then(s => { sound = s; s.on(!document.hidden); }, e => {
    perf.errors.push(String(e));
    fail(`No sound: ${e.message}.`);
  });
  try {
    if (byPointer) playPointer(); else { await cameras.open(); frameClock(video, onFrame); }
  } catch (e) {
    started = false;
    startButton.disabled = false;
    fail(`No camera (${e.message}).`);
    return;
  }
  // A simulated reading starts now
  if (heart.source.simulated) heart.source.reset();
  intro.hidden = true;
  document.body.classList.add('live');
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) tick(Infinity);       // let go of what is held
  sound?.on(!document.hidden);
});

const info = $('info'), help = $('help');
const show = open => {
  info.hidden = !open;
  help.textContent = open ? '×' : '?';
  help.setAttribute('aria-expanded', open);
};
help.addEventListener('click', () => show(info.hidden));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') show(false);
  if (e.key === '?') show(info.hidden);
});

// The three lights: what the page sees of you, all the time
const lights = {face: $('light-face'), hand: $('light-hand'), pulse: $('light-pulse')};
function shine(el, state, words) {
  if (el.dataset.state !== state) el.dataset.state = state;
  const b = el.querySelector('b');
  if (b.textContent !== words) b.textContent = words;
}
function drawLights(now) {
  const {phase, fill, bpm, simulated} = heart.status, s = singer.state;
  shine(lights.face, !faceReady ? 'loading' : s.seen ? 'on' : 'off', 'FACE');
  shine(lights.hand, !handReady ? 'loading' : now - handSeenAt < HAND_SEEN_MS ? 'on' : live && !byPointer && !injected ? 'looking' : 'off', 'HAND');
  const word = simulated ? 'SIMULATED PULSE' : 'PULSE';
  shine(lights.pulse, !modelReady ? 'loading' : phase, bpm ? `${word} ${Math.round(bpm)}` : word);
  const mark = lights.pulse.querySelector('i');
  mark.style.setProperty('--fill', fill.toFixed(3));
  mark.style.setProperty('--beat', view.trace.at(now).toFixed(3));
}

// One line at a time: what is missing, or what comes next
const since = {};
const lasting = (k, yes, now) => { since[k] = yes ? since[k] ?? now : null; return yes ? now - since[k] : 0; };
function line(now) {
  const {phase, fill, left} = heart.status, s = singer.state;
  const faceless = lasting('faceless', !s.seen, now), dark = lasting('dark', light < DARK, now);
  const coasting = lasting('coasting', phase === 'coasting', now), beating = phase === 'beating' ? (since.beating ??= now, now - since.beating) : 0;
  const handless = lasting('handless', handReady && !view.handed && !view.hand, now);
  if (!started) return '';
  if (!faceReady) return 'Loading the face model';
  if (dark > MISSING_MS) return 'Too dark: face a light';
  if (faceless > (phase === 'looking' ? 800 : MISSING_MS)) return 'Show your face';
  if (coasting > 700 || (phase === 'reading' && fill >= 1)) return 'Hold still, face a light';
  if (phase === 'reading') return left > 0 ? `Listening for your heart: ${Math.ceil(left)} s` : 'Listening for your heart';
  if (handless > MISSING_MS && !byPointer) return 'Raise a hand beside your face to change the note';
  if (beating > TRY_AFTER_MS && beating < TRY_AFTER_MS + TRY_FOR_MS) return byPointer ? 'Press the up arrow, and listen to the heart speed up' : 'Stand up and sit down, and listen to it speed up';
  return '';
}

const rows = new Map();
function readout(entries) {
  for (const [label, text] of entries) {
    let dd = rows.get(label);
    if (!dd) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      rows.set(label, dd = document.createElement('dd'));
      $('readout').append(dt, dd);
    }
    if (dd.textContent !== text) dd.textContent = text;
  }
}

let readAt = 0;
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  if (started && !injected) tick(now);
  if (started) play(now);
  const h = heart.status;
  view.draw(now, {live, heart: h, warm: h.mood});
  drawLights(now);
  if (now - readAt < 100) return;
  readAt = now;
  const text = line(now);
  if (say.textContent !== text) say.textContent = text;
  say.hidden = !text;
  if (info.hidden) return;
  const s = singer.state, n = (v, d = 2) => (v ?? 0).toFixed(d), pipe = heart.source.pipe;
  readout([
    ['Pulse', `${h.phase}${h.simulated ? ', simulated' : ''}${h.bpm ? `, ${n(h.bpm, 1)} BPM, next beat ± ${n(h.sigma, 0)} ms, depth ${n(h.depth)}` : ''}`],
    ['Pulse signal', pipe?.last ? `${n(pipe.last.model.snrDb, 1)} dB over the noise, ${n(pipe.last.model.bpm, 1)} BPM in the last window` : '-'],
    ['Resting rate', h.rest ? `${n(h.rest, 0)} BPM; now ${['calm', 'as at rest', 'quick'][h.mood + 1]}` : 'after 30 s of beats'],
    ['Beats', `${perf.beats} sent ahead, ${perf.late} late`],
    ['Output latency', sound ? `${n(sound.latencyMs, 0)} ms: beats are sent that much sooner, gestures are heard that much later` : '-'],
    ['Faces per second', `${n(perf.fps, 0)}, ${perf.dropped} of ${perf.frames} frames dropped`],
    ['Models', byPointer ? 'not used' : `face ${n(perf.faceMs, 1)} ms, pulse ${n(perf.modelMs, 1)} ms, hand ${n(perf.handMs, 1)} ms a frame`],
    ['Gesture to sound command', `${n(perf.handleMs)} ms, at most ${n(perf.handleMaxMs)} ms`],
    ['Capture to sound command', `${n(perf.sinceCaptureMs, 0)} ms`],
    ['Mouth', `${n(s.jaw)} above rest, open ${n(s.open)}${s.singing ? ', singing' : ''}`],
    ['Vowel', `${n(s.vowel)} (−1 oo, 0 ah, 1 ee)`],
    ['Hand', `${s.hand ? `at ${n(s.place + 1)} on the ${s.side > 0 ? 'right' : 'left'}` : 'not at the ladder'}; rung ${s.rung + 1} of 7`],
    ['Looks for a hand', byPointer ? 'none: the pointer plays' : `${looks.filter(t => t > now - 1000).length} per second, ${now - handSeenAt < HAND_SEEN_MS ? 'found' : 'looking'}; ${perf.yielded} frames left to the face`],
    ['Eyebrows', `${n(s.brow)}${s.choir ? ', choir' : ''}`],
    ['Held', `${s.held} beats${s.blooming ? ', in bloom' : ''}`],
    ['Camera', byPointer ? 'not used' : `exposure ${cameras.exposure}; brightness ${n(light)}`],
  ]);
}
requestAnimationFrame(loop);
hiddenTicks(now => { if (started) play(now); });

// For the console and the tests
window.heartsong = {view, perf, singer, heart, cameras, get sound() { return sound; }, get faceReady() { return faceReady; }, get handReady() { return handReady; }, get live() { return live; }, get light() { return light; }};
