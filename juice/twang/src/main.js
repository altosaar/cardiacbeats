// The page.
//
//   camera frame (capture.js) ─► hand-worker.js (MediaPipe landmarks) ─┐
//   pointer.js (?input=pointer), window.__inject(frame) ───────────────┤
//                                                                      ▼
//   receive() ─► game.js: hands.js (pinch, pull, release) ─► events ─► mapping.js ─► sound.js
//   display frame ─► game.js: flight.js (sparks, chimes)  ─► events ─┘        └─► view.js
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock} from './capture.js';
import {pointerHands} from './pointer.js';
import {createSound, preloadSound} from './sound.js';
import {Game} from './game.js';
import {Mapping} from './mapping.js';
import {LOST_MS} from './hands.js';
import {View} from './view.js';
import {CHIMES} from './flight.js';

const LOOK_WIDTH = 640;           // the hand model's own input is smaller; a larger picture only costs time
const READOUT_MS = 120;
const $ = id => document.getElementById(id);

const stage = $('stage'), video = $('video'), startButton = $('start'), info = $('info'), note = $('note');
const game = new Game(), mapping = new Mapping(), view = new View($('picture'), game);
let pointer = new URLSearchParams(location.search).get('input') === 'pointer';
let sound = null, started = false, worker = null, handReady = false, busy = false, injected = false;
let lastFrameAt = 0, lastDraw = 0, lastReadout = 0;
const perf = {fps: 0, modelMs: NaN, sendMs: NaN, sendMaxMs: 0, lagMs: NaN, frames: 0, skipped: 0, catches: 0, launches: 0};
const log = [];
const tell = text => { log.push(text); $('log').textContent = log.slice(-12).join('\n'); };

// ---- events to sound and picture -------------------------------------------

function play(events) {
  if (!events.length) return;
  const now = performance.now();
  // What happened together is one bundle
  const packets = events.flatMap(e => mapping.packets(e, now));
  sound?.send(packets);
  for (const e of events) view.event(e, now);
}

// One frame of hands: {t, hands: [{landmarks, world}], aspect}, from the
// worker, the pointer or a test, in the task it arrives in
function receive(frame) {
  const t0 = performance.now(), events = game.frame(frame.t, frame);
  play(events);
  const ms = performance.now() - t0;
  if (events.length) {
    perf.sendMs = Number.isFinite(perf.sendMs) ? perf.sendMs + 0.1 * (ms - perf.sendMs) : ms;
    perf.sendMaxMs = Math.max(perf.sendMaxMs, ms);
  }
  for (const e of events) { if (e.type === 'catch') perf.catches++; if (e.type === 'launch') perf.launches++; }
  if (lastFrameAt) perf.fps += 0.05 * (1000 / Math.max(1, t0 - lastFrameAt) - perf.fps);
  lastFrameAt = t0;
  perf.frames++;
  return events;
}
window.__inject = frame => { injected = true; return receive({t: performance.now(), aspect: game.aspect, hands: [], ...frame}); };
window.twang = {game, view, mapping, perf, log, get sound() { return sound; }};

// ---- the camera --------------------------------------------------------------

function startWorker() {
  worker = new Worker(new URL('./hand-worker.js', import.meta.url), {type: 'module'});
  worker.onmessage = ({data}) => {
    if (data.type === 'ready') { handReady = true; tell('hand model ready'); wait(); return; }
    if (data.type === 'error') { tell(`no hand model: ${data.message}`); usePointer('No hand tracking here'); return; }
    busy = false;
    perf.modelMs = data.ms;
    perf.lagMs = performance.now() - data.t;
    // Without injected hands, which would be lost among the camera's
    if (!injected && !pointer) receive(data);
  };
  worker.postMessage({type: 'init'});
}

function onFrame({captureTime: t}) {
  if (!handReady || pointer) return;
  // One frame in the worker at a time
  if (busy) { perf.skipped++; return; }
  busy = true;
  const k = Math.min(1, LOOK_WIDTH / video.videoWidth);
  createImageBitmap(video, {resizeWidth: Math.round(video.videoWidth * k), resizeHeight: Math.round(video.videoHeight * k), resizeQuality: 'low'})
    .then(bitmap => worker.postMessage({t, bitmap}, [bitmap]), () => { busy = false; });
}

// What is still loading, in a corner; nothing once it plays
function wait(text = null) {
  text ??= !started ? '' : !sound ? 'Tuning the chimes…' : !pointer && !handReady ? 'Learning to see hands…' : '';
  note.textContent = text;
  note.hidden = !text;
}

function usePointer(why) {
  if (pointer && !why) return;
  pointer = true;
  if (why) { tell(`${why}: the mouse or a finger plays instead`); wait(`${why}. Press, drag back and let go instead.`); setTimeout(() => wait(), 6000); }
  stage.classList.add('pointer');
  if (started) listen();
}
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  pointerHands(stage, frame => { if (!injected) receive(frame); });
}

async function openCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({audio: false,
      video: {facingMode: 'user', width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 60}}});
    video.srcObject = stream;
    await video.play();
    stream.getVideoTracks()[0].addEventListener('ended', () => usePointer('The camera stopped'));
    stage.classList.add('live');
    frameClock(video, onFrame);
    const s = stream.getVideoTracks()[0].getSettings();
    tell(`camera ${s.width}×${s.height} at ${Math.round(s.frameRate)}`);
  } catch (e) {
    usePointer(e.name === 'NotAllowedError' ? 'The camera is blocked' : 'No camera');
  }
}

// One click: the sound inside it, then the camera
startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  const audio = createSound();
  started = true;
  stage.classList.add('started');
  if (pointer) listen(); else openCamera();
  wait();
  view.begin(performance.now());
  try {
    sound = await audio;
    greet();
    tell(`sound on: ${sound.context.sampleRate} Hz, output latency ${Math.round(1000 * (sound.context.outputLatency || sound.context.baseLatency || 0))} ms`);
  } catch (e) {
    tell(`sound off: ${e.message}`);
  }
  wait();
});

// START's own answer: the five chimes, softly, low to high
function greet() {
  CHIMES.forEach((c, index) => setTimeout(() => play([{type: 'chime', spark: -1, index, count: 1, fresh: true, five: false, speed: 0.04,
    charged: false, x: game.flight.chimeX(c), y: c.top + 0.7 * c.len, dir: index % 2 ? 1 : -1}]), 110 * index));
}

// ---- per display frame -------------------------------------------------------

function resize() {
  const r = stage.getBoundingClientRect();
  if (r.height) game.aspect = mapping.aspect = r.width / r.height;
}
new ResizeObserver(resize).observe(stage);
resize();

function loop(now) {
  requestAnimationFrame(loop);
  now = performance.now();
  const dt = Math.min(0.1, (now - lastDraw) / 1000);
  lastDraw = now;
  if (started) {
    // No frames at all (the camera stalled): no hand either
    if (now - lastFrameAt > 2 * LOST_MS && game.hands.hands.length) play(game.drop());
    play(game.step(dt));
  }
  view.draw(now);
  if (!info.hidden && now - lastReadout > READOUT_MS) { lastReadout = now; readout(); }
}
requestAnimationFrame(loop);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) play(game.drop());
  sound?.on(!document.hidden);
});

// ---- behind the question mark --------------------------------------------------

const f = (v, n = 1) => Number.isFinite(v) ? v.toFixed(n) : '–';
function readout() {
  const hands = game.hands.hands.map(h => h.band
    ? `pull ${f(h.band.pull, 2)} palms, speed ${f(h.band.speed, 2)}${h.band.charged ? ', overcharged' : h.band.strain ? ', strained' : ''}`
    : `gap ${f(h.at.gap, 2)} palms${h.armed ? '' : ', not armed'}`);
  const rows = {
    'Hand frames': `${f(perf.fps, 0)} per second, ${perf.skipped} skipped`,
    'Hand model': `${f(perf.modelMs)} ms per frame`,
    'Capture to hand': `${f(perf.lagMs, 0)} ms`,
    'Gesture to sound command': `${f(perf.sendMs, 2)} ms, at most ${f(perf.sendMaxMs, 2)}`,
    Hands: hands.join('; ') || 'none',
    Sparks: game.flight.sparks.map(s => `${s.hits.size} chimes, ${s.bounces} bounces`).join('; ') || 'none',
    So_far: `${perf.catches} catches, ${perf.launches} launches`,
  };
  $('readout').replaceChildren(...Object.entries(rows).flatMap(([k, v]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    [dt.textContent, dd.textContent] = [k.replace('_', ' '), v];
    return [dt, dd];
  }));
}
const help = $('help');
const show = open => { info.hidden = !open; help.textContent = open ? '×' : '?'; help.setAttribute('aria-expanded', open); };
help.addEventListener('click', () => show(info.hidden));
document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); if (e.key === '?') show(info.hidden); });

if (pointer) usePointer();
preloadSound().then(() => { if (!pointer) startWorker(); });
if (!crossOriginIsolated) tell('not cross-origin isolated: coarse timers');
