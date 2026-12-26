// The page: camera (or pointer) → face worker → singer → sound and picture.
//
//   ?input=pointer        play with the mouse or a finger, on a drawn face
//   window.__inject(x)    one face, through the same path as the worker's
//                         answer: x is what the worker sends, or a pose for
//                         puppet.js, or null for no face; at time t (ms), if given
//
// SPDX-License-Identifier: GPL-3.0-only

import {Singer} from './gestures.js';
import {createSound, preloadSound} from './sound.js';
import {frameClock} from './capture.js';
import {puppet} from './puppet.js';
import {Pointer} from './pointer.js';
import {View} from './view.js';

const $ = id => document.getElementById(id);
const byPointer = new URLSearchParams(location.search).get('input') === 'pointer';
const stage = $('stage'), video = $('video'), startButton = $('start'), intro = $('intro'), note = $('note');
const view = new View($('overlay'));
let singer = new Singer(byPointer ? {rest: {}} : {});
let sound = null, audio = null, started = false, live = false, injected = false;
let worker = null, faceReady = false, busy = false;
const perf = {faceMs: 0, fps: 0, handleMs: 0, handleMaxMs: 0, sinceCaptureMs: 0, lastFrame: null, errors: []};
const follow = (k, v, a = 0.1) => { perf[k] += a * (v - perf[k]); };

document.body.classList.toggle('pointer', byPointer);
preloadSound();
if (!byPointer) startWorker();

// ---- the one path from a face to a sound and a picture ---------------------

function onFace(data) {
  const t0 = performance.now();
  const events = singer.push(data.t, data.scores ? data : null);
  sound?.frame(singer.state, events, t0);
  if (sound) {
    const ms = performance.now() - t0;
    follow('handleMs', ms);
    if (events.length) perf.handleMaxMs = Math.max(perf.handleMaxMs, ms);
  }
  follow('sinceCaptureMs', performance.now() - data.t);
  if (perf.lastFrame !== null && data.t > perf.lastFrame) follow('fps', Math.min(200, 1000 / (data.t - perf.lastFrame)));
  perf.lastFrame = data.t;
  live = true;
  view.push(singer.state, events, data, t0);
}

// Frames have stopped, or the face is gone: held sounds are let go
function tick(now) {
  const events = singer.tick(now);
  if (!events.length) return;
  sound?.frame(singer.state, events, now);
  view.push(singer.state, events, null, now);
}

window.__inject = (x, t = performance.now()) => {
  injected = true;
  onFace(x === null ? {t, scores: null} : x.scores ? {...x, t} : {...puppet(x, view.frame), t});
};

// ---- where faces come from -------------------------------------------------

function startWorker() {
  worker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
  worker.onmessage = ({data}) => {
    if (data.type === 'ready') faceReady = true;
    else if (data.type === 'error') fail(`The face model did not load (${data.message}).`);
    else {
      busy = false;
      follow('faceMs', data.ms);
      if (!injected && !document.hidden) onFace(data);
    }
  };
  // The sound's files first, which are small
  preloadSound().then(() => worker.postMessage({type: 'init'}));
}

// One frame in the worker at a time: the newest
function onFrame(t) {
  if (!faceReady || busy || injected || document.hidden) return;
  busy = true;
  createImageBitmap(video).then(bitmap => worker.postMessage({type: 'frame', t, bitmap}, [bitmap]), () => { busy = false; });
}

async function openCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {width: 640, height: 480, frameRate: {ideal: 60}, facingMode: 'user'}, audio: false});
  video.srcObject = stream;
  await video.play();
  frameClock(video, onFrame);
}

function playPointer() {
  view.resize();
  const pointer = new Pointer(stage, y => view.placeAt(y), target => !!target.closest?.('button, a, #info'));
  const step = now => {
    if (injected || document.hidden) return;
    view.frame = {w: view.w, h: view.h};
    onFace({...puppet(pointer.at(now), view.frame), t: now});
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
    if (byPointer) playPointer(); else await openCamera();
  } catch (e) {
    started = false;
    startButton.disabled = false;
    fail(`No camera (${e.message}).`);
    return;
  }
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
function loop(now) {
  requestAnimationFrame(loop);
  if (started && !injected) tick(performance.now());
  view.draw(performance.now(), {live});
  if (info.hidden || now - readAt < 100) return;
  readAt = now;
  const s = singer.state, n = (v, d = 2) => (v ?? 0).toFixed(d);
  readout([
    ['Faces per second', n(perf.fps, 0)],
    ['Face model', byPointer ? 'not used' : `${n(perf.faceMs, 1)} ms a frame`],
    ['Gesture to sound command', `${n(perf.handleMs)} ms, at most ${n(perf.handleMaxMs)} ms`],
    ['Capture to sound command', `${n(perf.sinceCaptureMs, 0)} ms`],
    ['Mouth', `${n(s.jaw)} above rest, open ${n(s.open)}${s.singing ? ', singing' : ''}`],
    ['Vowel', `${n(s.vowel)} (−1 oo, 0 ah, 1 ee)`],
    ['Head', `up ${n(s.pitch, 1)}°, turn ${n(s.yaw, 1)}°, tilt ${n(s.roll, 1)}°`],
    ['Rung', `${s.rung + 1} of 7, at ${n(s.place + 1)}`],
    ['Eyebrows', `${n(s.brow)}${s.choir ? ', choir' : ''}`],
    ['Held', `${n(s.heldS, 1)} s${s.blooming ? ', in bloom' : ''}`],
  ]);
}
requestAnimationFrame(loop);

// For the console and the tests
window.aah = {view, perf, get singer() { return singer; }, get sound() { return sound; }, get faceReady() { return faceReady; }, get live() { return live; }};
