// The page: browser glue around harp.js, which decides what the hands do.
//
//   camera frame (capture.js) ─► hand-worker (21 landmarks a hand) ─┐
//   pointer (pointer.js) ───────────────────────────────────────────┼─► onHands
//   window.__inject(message) ───────────────────────────────────────┘     │
//     stage units ─► harp.js ─► events ─► sound.js, in the same task ─► view.js
//
// ?input=pointer plays with the mouse; keys 1 to 8 always pluck.
// ?delegate=cpu keeps the hand model off the graphics card.
// window.__inject takes what the worker sends: {landmarks, worldLandmarks}
// and optionally t (ms), width and height of the picture they are in.
//
// SPDX-License-Identifier: GPL-3.0-only

import {createSound, preloadSound} from './sound.js';
import {frameClock} from './capture.js';
import {pointerInput} from './pointer.js';
import {Harp} from './harp.js';
import {View} from './view.js';

const $ = id => document.getElementById(id);
const FIRST_HINT_MS = 1500, HINT_AFTER_MS = 7000;   // after START; after the last thing played
const STALL_MS = 400;            // no frame for this long: the hands are taken for lost
const READOUT_MS = 200;

const stage = $('stage'), video = $('video'), view = new View($('strings')), harp = new Harp();
let sound = null, camera = false, pointer = new URLSearchParams(location.search).get('input') === 'pointer';
let delegate = null;             // where the hand model runs: GPU or CPU
let held = false;                // the tests' hands only: the camera's are left out
let started = false, worker = null, ready = false, busy = false;
let lastFrame = -Infinity, lastAct = 0, hintAfter = 0, heard = null, lastReadout = 0;
const perf = {fps: 0, modelMs: 0, lagMs: 0, commandMs: 0, worstMs: 0, frames: 0, skipped: 0, drawMs: 0};
const counts = {pluck: 0, bloom: 0, damp: 0, grab: 0, drop: 0};
const smooth = (k, v, by = 0.1) => { perf[k] += by * (v - perf[k]); };
const aspect = () => view.w / view.h;

preloadSound();                  // before the worker asks for its model

// ---- from hands to sound and picture ---------------------------------------

// Camera points (0..1 of its picture) on the stage: mirrored, and cut as
// object-fit: cover cuts the video
function toStage(landmarks, width, height) {
  const s = Math.max(view.w / width, view.h / height), w = width * s / view.w, h = height * s / view.h;
  return landmarks.map(p => ({x: 0.5 - (p.x - 0.5) * w, y: 0.5 + (p.y - 0.5) * h, z: p.z}));
}

function answer(events, t0) {
  for (const e of events) sound?.[e.type](e);
  sound?.hover(harp.state.near);
  const now = performance.now();
  if (events.some(e => e.type !== 'pull')) {
    smooth('commandMs', now - t0, perf.commandMs ? 0.2 : 1);
    perf.worstMs = Math.max(perf.worstMs, now - t0);
  }
  for (const e of events) {
    view.event(e, now);
    if (e.type in counts) counts[e.type]++;
    if (e.type === 'pluck') heard = e;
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
  if (t <= lastFrame) return;    // time only goes on
  if (lastFrame > 0) smooth('fps', 1000 / (t - lastFrame));
  lastFrame = t;
  perf.frames++;
  const {width = view.w, height = view.h} = data;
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

// ---- the camera ------------------------------------------------------------

function startWorker() {
  worker = new Worker(new URL('./hand-worker.js', import.meta.url), {type: 'module'});
  worker.onmessage = ({data}) => {
    if (data.type === 'ready') { ready = true; delegate = data.delegate; }
    else if (data.type === 'error') usePointer(`The hand model did not load (${data.message}).`);
    else {
      busy = false;
      if (data.message) console.warn(data.message);
      smooth('modelMs', data.ms, perf.modelMs ? 0.1 : 1);
      smooth('lagMs', performance.now() - data.t, perf.lagMs ? 0.1 : 1);
      if (!pointer && !held && !document.hidden) onHands(data);
    }
  };
  worker.onerror = e => usePointer(`The hand model did not load (${e.message}).`);
  worker.postMessage({type: 'init', delegate: new URLSearchParams(location.search).get('delegate')?.toUpperCase()});
}

async function startCamera() {
  const media = await navigator.mediaDevices.getUserMedia({audio: false,
    // 60 frames where the camera has them: less blur, and less between two positions
    video: {facingMode: 'user', width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 60}}});
  video.srcObject = media;
  await video.play();
  camera = true;
  frameClock(video, captureTime => {
    if (!ready || pointer) return;
    if (busy) { perf.skipped++; return; }
    busy = true;
    createImageBitmap(video).then(bitmap => worker.postMessage({type: 'frame', t: captureTime, bitmap}, [bitmap]), () => { busy = false; });
  });
}

function usePointer(why) {
  if (pointer) return;
  pointer = true;
  note(`${why} Play with the mouse, or keys 1 to 8.`);
  listen();
}
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  stage.classList.add('pointer');
  pointerInput($('strings'), aspect, onHands);
}

// ---- the page --------------------------------------------------------------

function note(text) {
  $('note').hidden = !text;
  $('note').textContent = text ?? '';
}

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
  const problems = [];
  const sounds = audio.then(s => { sound = window.sound = s; s.on(!document.hidden); }, e => { problems.push('The sound did not start.'); console.warn(e); });
  await cam?.catch(e => usePointer(e.name === 'NotAllowedError' ? 'The camera is not allowed.' : 'No camera was found.'));
  if (pointer) listen();
  await sounds;
  if (problems.length) note(problems[0]);
  $('intro').hidden = true;
  stage.classList.add('live');
  started = true;
  lastAct = performance.now();
  hintAfter = FIRST_HINT_MS;
  view.hint(null);
});

function readout(now) {
  const h = harp.state.hands, near = harp.state.near.map(n => n > 0 ? n.toFixed(1) : '·').join(' ');
  const rows = {
    'Frames a second': perf.frames ? perf.fps.toFixed(0) : '–',
    'Hand model': pointer ? 'off' : ready ? `${perf.modelMs.toFixed(1)} ms a frame on the ${delegate}, ${perf.skipped} skipped` : 'loading',
    'Camera to page': pointer ? '–' : `${perf.lagMs.toFixed(0)} ms`,
    'Gesture to sound': `${perf.commandMs.toFixed(2)} ms, worst ${perf.worstMs.toFixed(2)}`,
    'Audio output': sound ? `${(1000 * (sound.context.outputLatency || sound.context.baseLatency)).toFixed(0)} ms` : 'off',
    'Drawing': `${perf.drawMs.toFixed(1)} ms`,
    'Hands': h.length ? h.map(k => `pinch gap ${k.gap.toFixed(2)}, ${k.speed.toFixed(1)} palms/s${k.damping ? ', at rest' : ''}${k.hold ? `, pull ${k.hold.pull.toFixed(2)}` : ''}`).join('; ') : 'none',
    'Near': near,
    'Last pluck': heard ? `${heard.speed ? `${heard.speed.toFixed(1)} palms/s, ` : ''}velocity ${heard.vel.toFixed(2)}, height ${heard.y.toFixed(2)}` : '–',
    'So far': Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', '),
  };
  const dl = $('readout');
  if (!dl.children.length) for (const k of Object.keys(rows)) dl.append(Object.assign(document.createElement('dt'), {textContent: k}), document.createElement('dd'));
  Object.values(rows).forEach((v, i) => { const dd = dl.children[2 * i + 1]; if (dd.textContent !== v) dd.textContent = v; });
}

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  // Frames have stopped coming: nothing is held for ever
  if (harp.hands.length && now - lastFrame > STALL_MS) onHands({landmarks: [], t: now});
  const late = harp.tick(now);
  if (late.length) answer(late, now);
  // The ghost: behind START, and whenever nobody has played for a while
  if (!started || now - lastAct > hintAfter) view.hint(now);
  view.draw(now);
  smooth('drawMs', performance.now() - now);
  if (!$('info').hidden && now - lastReadout > READOUT_MS) { lastReadout = now; readout(now); }
}
requestAnimationFrame(frame);

document.addEventListener('visibilitychange', () => {
  sound?.on(!document.hidden);
  if (document.hidden && harp.hands.length) onHands({landmarks: [], t: Math.max(performance.now(), lastFrame + 100)});
});

if (!pointer) startWorker();
window.airharp = {harp, view, perf, counts, state: () => ({ready, delegate, camera, pointer, started}), hold: yes => { held = yes; }};
