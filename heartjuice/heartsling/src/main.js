// The page.
//
//   camera frame (the root's capture.js)
//     ├─► the root's face-worker.js ─► by a port ─► the root's model-worker.js (ME-rPPG)
//     │      └─► where the face is ─► view.js             └─► pulse.js (the root's pipeline.js) ─► beats, known ahead
//     └─► hand-worker.js (the newest frame, whenever free) ──┐                                       │
//   pointer.js (?input=pointer), window.__inject(frame) ─────┤                                       │
//                                                            ▼                                       ▼
//   game.js: hands.js (pinch, pull, release) ─► judged against heart.js ─► flight.js (sparks, chimes)
//     ├─► events ─► mapping.js ─► sound.js: a gesture's at once, a beat's stamped for when it lands
//     └─► view.js, once per display frame
//
// ?heart=72 or window.__heart({bpm}): a simulated pulse, and the page says so.
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock, hiddenTicks} from '../../../src/capture.js';
import {pointerHands} from './pointer.js';
import {createSound, preloadSound} from './sound.js';
import {Camera} from './camera.js';
import {CameraPulse, SimPulse} from './pulse.js';
import {Game} from './game.js';
import {Mapping} from './mapping.js';
import {LOST_MS} from './hands.js';
import {faceOnStage, covers} from './face.js';
import {View} from './view.js';
import {CHIMES} from './flight.js';

const READOUT_MS = 120, LIGHTS_MS = 80, LISTEN_MS = 200;
const FACE_QUEUE = 2;             // frames with the face worker, at work and waiting: one more is dropped, and interpolated over
const LOOK_LINES = 480;           // the models look at a picture this high, as the root's do; at 720 lines the face took longer than a frame
const MISSING_MS = 3000;          // before saying what is missing
const DARK = 0.16;                // mean brightness of the picture, 0..1
const TEST_AFTER_MS = 60000, TEST_FOR_MS = 9000;
const LESSON_S = 6;               // before a simulated pulse without a camera begins
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);

const stage = $('stage'), video = $('video'), startButton = $('start'), info = $('info'), say = $('say');
const game = new Game(), mapping = new Mapping(), view = new View($('picture'), game), heart = game.heart;
let pointer = query.get('input') === 'pointer';
// The simulated pulse, if there is one; else the face's
let sim = null;
const face = new CameraPulse();
let sound = null, started = false, startedAt = 0, injected = false, liveCamera = false;
let faceWorker = null, modelWorker = null, handWorker = null;
let faceReady = false, modelReady = false, handReady = false, handBusy = false;
let faceQueue = 0, handNext = null, gaveWay = false;   // handNext {t, bitmap}: the newest frame, for when the hand worker is free
const looks = [];                 // when the last second's looks for hands came back
let lastFrameAt = 0, lastDraw = 0, lastReadout = 0, lastLights = 0, lastListen = 0, handSeenAt = -Infinity;
let listening = false, stateNow = null;
const seen = {face: 0, hands: 0, dark: 0, edge: -Infinity};    // when each was last as it should be
const perf = {frames: 0, dropped: 0, fps: 0, faceMs: NaN, modelMs: NaN, handMs: NaN, handFrames: 0, yielded: 0, sendMs: NaN, sendMaxMs: 0, lagMs: NaN,
  beats: 0, late: 0, lead: Infinity, catches: 0, launches: 0, shots: [0, 0, 0], offs: [], errors: 0};
const log = [];
const tell = text => { log.push(text); $('log').textContent = log.slice(-14).join('\n'); };
const smooth = (was, v, k = 0.1) => Number.isFinite(was) ? was + k * (v - was) : v;

// ---- events to sound and picture -------------------------------------------

function play(events) {
  if (!events.length) return;
  const now = performance.now();
  // What happened together is one bundle
  sound?.send(events.flatMap(e => mapping.packets(e, now)));
  for (const e of events) view.event(e, now);
}

// One frame of hands: {t, hands: [{landmarks, world}], aspect}, from the
// worker, the pointer or a test, in the task it arrives in
function receive(frame) {
  const t0 = performance.now(), events = game.frame(frame.t, frame);
  play(events);
  const ms = performance.now() - t0;
  if (events.length) {
    perf.sendMs = smooth(perf.sendMs, ms);
    perf.sendMaxMs = Math.max(perf.sendMaxMs, ms);
  }
  for (const e of events) {
    if (e.type === 'catch') perf.catches++;
    if (e.type === 'launch') { perf.launches++; perf.shots[e.shot]++; perf.offs.push(e.off); if (perf.offs.length > 8) perf.offs.shift(); }
  }
  if (frame.hands.length) seen.hands = t0;
  if (game.hands.hands.some(h => h.at.leaving)) seen.edge = t0;
  view.covered = covers(view.face, game.hands.hands.map(h => h.at));
  lastFrameAt = t0;
  return events;
}
window.__inject = frame => { injected = true; view.bones = true; return receive({t: performance.now(), aspect: game.aspect, hands: [], ...frame}); };

// ---- the heart ---------------------------------------------------------------

// Beats known ahead: their sound stamped for the moment they land
function beats(now) {
  if (sound) (sim ?? face).latency = sound.latency();
  for (const tick of (sim ?? face).advance(now)) {
    const events = game.beat(tick, now);
    perf.beats++;
    if (view.mark.x !== null) mapping.heartX = view.mark.x;
    if (sound) {
      const late = sound.at(tick.t, mapping.beat(events));
      if (late > 0) perf.late++;
      perf.lead = Math.min(perf.lead, -late);
      // The rising breath of the ring bends toward the beat as it is now known
      const from = Math.max(sound.soonest(), heart.beats.at(-2)?.t + 6 || 0), p = heart.phase(from);
      if (p && p.next === tick.t && tick.t - from > 20) sound.at(from, [mapping.aim((1 - p.u) / ((tick.t - from) / 1000))]);
    }
    if (events[0].first) tell(`first beat, ${Math.round(tick.bpm)} a minute`);
    for (const e of events) if (e.type === 'level') tell(`the room goes to ${e.to} from ${e.from}: ${heart.running.toFixed(1)} a minute, ${heart.rest.toFixed(1)} at rest`);
  }
}

// A simulated pulse in place of the face's: {bpm, state, fill, sure}; null
// gives the face its place back
window.__heart = o => {
  if (o === null || !sim) { heart.reset(); view.lesson = false; mapping.hall = mapping.settle = 0; sound?.send(mapping.still()); }
  if (o === null) { sim = null; return; }
  if (sim) sim.set(o); else sim = new SimPulse(o, performance.now());
};
window.heartsling = {game, heart, view, mapping, perf, log, face, seen, get sim() { return sim; }, get sound() { return sound; }, get camera() { return camera; }};

// The breath that says "listening", while the ten seconds fill
function listen(now, p) {
  const on = started && !document.hidden && p.state === 'reading' && !p.weak;
  if (!sound || now - lastListen < LISTEN_MS || (!on && !listening)) return;
  lastListen = now;
  listening = on;
  sound.send(mapping.listen(on ? p.fill : null));
}

// ---- the camera --------------------------------------------------------------

const camera = new Camera(video, {onChange: pick, onLost: usePointer});

function startWorkers() {
  // The root's own, joined as it joins them: the crops go straight from one to the other
  faceWorker = new Worker(new URL('../../../src/face-worker.js', import.meta.url), {type: 'module'});
  modelWorker = new Worker(new URL('../../../src/model-worker.js', import.meta.url), {type: 'module'});
  const crops = new MessageChannel();
  modelWorker.postMessage({port: crops.port2}, [crops.port2]);
  faceWorker.onmessage = ({data}) => {
    if (data.type === 'ready') { faceReady = true; tell('face model ready'); }
    if (data.type === 'error') { tell(`no face model: ${data.message}`); perf.errors++; }
    // Two workers fetching MediaPipe at once abort one another: the hands come second
    if (data.type === 'ready' || data.type === 'error') startHands();
    if (data.type !== 'sample') return;
    faceQueue--;
    perf.faceMs = smooth(perf.faceMs, data.ms);
    view.face = faceOnStage(data, game.aspect);
    if (view.face) seen.face = performance.now();
  };
  modelWorker.onmessage = ({data}) => {
    if (data.type === 'ready') { modelReady = true; tell('pulse model ready'); }
    if (data.type === 'error') { tell(`no pulse model: ${data.message}`); perf.errors++; }
    if (data.type !== 'rppg') return;
    if (data.error && !perf.errors++) tell(`pulse model: ${data.error}`);
    if (Number.isFinite(data.ms)) perf.modelMs = smooth(perf.modelMs, data.ms);
    if (face.sample(data.t, Number.isFinite(data.rppg) ? data.rppg : null, performance.now())) tell('face lost or frames dropped: the ten seconds start over');
  };
  faceWorker.postMessage({type: 'init', port: crops.port1}, [crops.port1]);
}

function startHands() {
  if (pointer) return;
  handWorker = new Worker(new URL('./hand-worker.js', import.meta.url), {type: 'module'});
  handWorker.onmessage = ({data}) => {
    if (data.type === 'ready') { handReady = true; seen.hands = performance.now(); tell('hand model ready'); return; }
    if (data.type === 'error') { tell(`no hand model: ${data.message}`); pointerHandsOnly('No hand tracking here'); return; }
    handBusy = false;
    perf.handMs = smooth(perf.handMs, data.ms);
    perf.lagMs = smooth(perf.lagMs, performance.now() - data.t);
    perf.handFrames++;
    const now = performance.now();
    looks.push(now);
    while (looks[0] < now - 1000) looks.shift();
    if (data.hands.length) handSeenAt = now;
    if (handNext) { const next = handNext; handNext = null; lookForHands(next); }
    // Without injected hands, which would be lost among the camera's
    if (!injected && !pointer) { view.bones = true; receive(data); }
  };
  handWorker.postMessage({type: 'init'});
}

function lookForHands({t, bitmap}) {
  // One at a time, and next the newest: a look takes longer than a frame, and waiting for the frame after it would halve them
  if (handBusy) { handNext?.bitmap.close(); handNext = {t, bitmap}; return; }
  handBusy = true;
  handWorker.postMessage({t, bitmap}, [bitmap]);
}

function onFrame({captureTime: t}) {
  if (!faceReady) return;
  const now = performance.now();
  if (perf.last) perf.fps += 0.05 * (1000 / Math.max(1, now - perf.last) - perf.fps);
  perf.last = now;
  perf.frames++;
  // Every frame is for both. Only when the face has two to do already does it lose this one; the hands then
  // give way too, but never twice running: however slow the face, they get every other frame
  const forFace = faceQueue < FACE_QUEUE, wanted = handReady && !pointer;
  gaveWay = wanted && !forFace && !gaveWay;
  const forHands = wanted && !gaveWay;
  if (!forFace) perf.dropped++;
  if (gaveWay) perf.yielded++;
  if (!forFace && !forHands) return;
  if (forFace) faceQueue++;
  const k = Math.min(1, LOOK_LINES / video.videoHeight), size = {resizeWidth: Math.round(k * video.videoWidth), resizeHeight: Math.round(k * video.videoHeight), resizeQuality: 'medium'};
  createImageBitmap(video, k < 1 ? size : {}).then(async bitmap => {
    // The video is read once; the hands get a copy
    const copy = forFace && forHands ? await createImageBitmap(bitmap).catch(() => null) : bitmap;
    if (forFace) faceWorker.postMessage({type: 'frame', t, bitmap}, [bitmap]);
    if (forHands && copy) lookForHands({t, bitmap: copy});
  }, () => { if (forFace) faceQueue--; });
}

// The mouse in place of the hands; the face goes on being read
let hears = false;
function pointerHandsOnly(why) {
  pointer = true;
  view.bones = false;
  if (why) tell(`${why}: the mouse or a finger plays instead`);
  stage.classList.add('pointer');
  if (hears || !started) return;
  hears = true;
  pointerHands(stage, frame => { if (!injected) receive(frame); });
}

// No camera at all: the mouse plays, on a simulated pulse
let because = '';
function usePointer(why) {
  liveCamera = false;
  view.face = null;
  stage.classList.remove('live');
  if (why) because = `${why}. Press, drag back and let go instead`;
  pointerHandsOnly(why);
  if (!sim && started) window.__heart({bpm: 72, read: LESSON_S});
  pick();
}

// The picker: a menu, or with one camera its name
function pick() {
  const menu = $('cameras'), name = $('camera-name');
  $('camera').hidden = !liveCamera;
  if (!liveCamera) return;
  menu.hidden = camera.list.length < 2;
  name.hidden = !menu.hidden;
  name.textContent = camera.label;
  menu.replaceChildren(...camera.list.map(c => Object.assign(document.createElement('option'), {value: c.id, textContent: c.label, selected: c.id === camera.id})));
}
$('cameras').addEventListener('change', async e => {
  seen.face = seen.hands = performance.now();
  try { await camera.choose(e.target.value); tell(`camera: ${camera.label}`); } catch (error) { tell(`that camera did not open: ${error.message}`); }
});

async function openCamera() {
  try {
    if (!navigator.mediaDevices) throw new Error('none');
    liveCamera = true;
    await camera.open();
    stage.classList.add('live');
    seen.face = seen.hands = seen.dark = performance.now();
    frameClock(video, onFrame);
    tell(`camera: ${camera.label}, ${video.videoWidth}×${video.videoHeight}`);
  } catch (e) {
    usePointer(e.name === 'NotAllowedError' ? 'The camera is blocked' : 'No camera');
  }
}

// One click: the sound inside it, then the camera
startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  const audio = createSound();
  started = true;
  startedAt = performance.now();
  stage.classList.add('started');
  if (needsCamera) openCamera(); else usePointer();
  if (pointer && needsCamera) pointerHandsOnly();
  view.begin(performance.now());
  try {
    sound = await audio;
    greet();
    tell(`sound on: ${sound.context.sampleRate} Hz, output latency ${Math.round(1000 * (sound.context.outputLatency || sound.context.baseLatency || 0))} ms`);
  } catch (e) {
    tell(`sound off: ${e.message}`);
  }
});

// START's own answer: the five chimes, softly, low to high
function greet() {
  CHIMES.forEach((c, index) => setTimeout(() => play([{type: 'chime', spark: -1, index, count: 1, fresh: true, five: false, speed: 0.04,
    shot: 0, climb: 0, x: game.flight.chimeX(c), y: c.top + 0.7 * c.len, dir: index % 2 ? 1 : -1}]), 110 * index));
}

// How bright the picture is, from a handful of its pixels, once a second
const tiny = Object.assign(document.createElement('canvas'), {width: 16, height: 12}), tinyCtx = tiny.getContext('2d', {willReadFrequently: true});
setInterval(() => {
  if (!liveCamera || video.readyState < 2) return;
  tinyCtx.drawImage(video, 0, 0, 16, 12);
  const d = tinyCtx.getImageData(0, 0, 16, 12).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  if (sum / 192 / 255 > DARK) seen.dark = performance.now();
}, 1000);

// ---- the lights, and the one line under them -----------------------------------

const light = (id, state, title) => { const el = $(id); if (el.dataset.state !== state) el.dataset.state = state; if (el.title !== title) el.title = title; };

function lights(now, p) {
  const loading = needsCamera && liveCamera;
  light('light-face', p.simulated && !liveCamera ? 'none' : loading && !faceReady ? 'loading' : now - seen.face < 600 ? 'on' : 'off', 'Your face');
  light('light-hands', loading && !handReady && !pointer ? 'loading' : now - seen.hands < 400 && (pointer || injected || handSeenAt > now - 400) ? 'on' : pointer || !handReady ? 'off' : 'looking',
    'Your hands');
  const pulse = loading && !modelReady && !p.simulated ? 'loading' : p.state === 'looking' ? 'off' : p.state;
  light('light-pulse', pulse, 'Your pulse');
  $('light-pulse').style.setProperty('--fill', p.fill.toFixed(3));
  const text = line(now, p);
  if (say.textContent !== text) say.textContent = text;
  say.hidden = !text;
}

// The most pressing thing, in one line
function line(now, p) {
  if (!started) return '';
  if (!sound && !log.some(l => /^sound off/.test(l))) return 'Tuning the chimes…';
  const reads = !sim && liveCamera, gone = k => now - Math.max(seen[k], startedAt) > MISSING_MS;
  if (reads) {
    if (!faceReady) return 'Learning to see faces…';
    if (gone('dark')) return 'Too dark: face a light';
    if (p.state === 'looking' || gone('face')) return 'Show your face';
    if (view.covered) return 'Your hand hides your face: play beside it';
    if (!pointer && now - seen.edge < 1200) return 'Keep your whole hand in the picture';
    if (p.weak && p.state === 'reading') return 'Hold still, face a light';
  }
  if (p.state === 'coasting') return p.fill < 1 && p.seconds ? `From memory. Hold still: ${p.seconds} s` : 'From memory. Hold still, face a light';
  if (because && now - startedAt < 9000) return because;
  if (now - view.firstBeat > TEST_AFTER_MS && now - view.firstBeat < TEST_AFTER_MS + TEST_FOR_MS) return 'Stand up and sit down, and listen to it speed up';
  if (!pointer && handReady && gone('hands')) return 'Raise a hand into the picture';
  if (p.state === 'reading') return p.simulated ? 'Pinch, pull back, let go' : `Finding your heartbeat: ${p.seconds} s`;
  if (view.lesson) return 'Let go as the ring closes';
  return '';
}

// ---- per display frame -------------------------------------------------------

function resize() {
  const r = stage.getBoundingClientRect();
  if (r.height) game.aspect = mapping.aspect = r.width / r.height;
}
new ResizeObserver(resize).observe(stage);
resize();

function loop() {
  requestAnimationFrame(loop);
  const now = performance.now(), dt = Math.min(0.1, (now - lastDraw) / 1000);
  lastDraw = now;
  if (started) {
    beats(now);
    // No frames at all (the camera stalled): no hand either
    if (now - lastFrameAt > 2 * LOST_MS && game.hands.hands.length) play(game.drop());
    play(game.step(dt));
  }
  const p = view.pulse = (sim ?? face).read(now);
  if (p.bpm && heart.rate) p.bpm = heart.rate;
  if (p.state !== stateNow) { stateNow = p.state; if (started) tell(`heart: ${p.state}`); }
  listen(now, p);
  view.draw(now);
  if (now - lastLights > LIGHTS_MS) { lastLights = now; lights(now, p); }
  if (!info.hidden && now - lastReadout > READOUT_MS) { lastReadout = now; readout(now, p); }
}
requestAnimationFrame(loop);

// Out of sight the page is silent, but goes on reading the pulse
hiddenTicks(now => { if (started) beats(now); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) play(game.drop());
  sound?.on(!document.hidden);
});

// ---- behind the question mark --------------------------------------------------

const f = (v, n = 1) => Number.isFinite(v) ? v.toFixed(n) : '–';
function readout(now, p) {
  const last = face.pipe.last, c = face.pipe.filter.state(now);
  const hands = game.hands.hands.map(h => h.band ? `pull ${f(h.band.pull, 2)} palms, speed ${f(h.band.speed, 2)}${h.band.strain ? ', strained' : ''}`
    : `gap ${f(h.at.gap, 2)} palms${h.armed ? '' : ', not armed'}`);
  const rows = {
    Heart: `${p.state}${p.simulated ? ', simulated' : ''}${p.bpm ? `, ${f(p.bpm)} a minute, ${Math.round(100 * p.sure)} % sure` : ''}`,
    'Pulse reading': last ? `${f(last.model.bpm)} a minute, SNR ${f(last.model.snrDb)} dB, ${face.windows.good} of ${face.windows.all} windows good${c.haveRate ? `, next beat ± ${f(c.sigmaPhaseMs, 0)} ms` : ''}` : `${Math.round(100 * p.fill)} % of the first window`,
    Settling: heart.rest === null ? 'the first 30 s of beats give your resting rate' : `${f(heart.running)} a minute now, ${f(heart.rest)} at rest, room ${f(heart.settle, 2)}`,
    Shots: `${perf.shots[2]} on the beat, ${perf.shots[1]} near, ${perf.shots[0]} plain; last off by ${perf.offs.slice(-4).map(v => v === null ? '–' : `${v > 0 ? '+' : ''}${Math.round(v)}`).join(', ') || '–'} ms`,
    'Camera frames': `${f(perf.fps, 0)} per second, ${perf.dropped} of ${perf.frames} dropped; exposure ${camera.exposure}`,
    'Time per frame': `face ${f(perf.faceMs)} ms, pulse ${f(perf.modelMs)} ms, hands ${f(perf.handMs)} ms`,
    'Looks for hands': pointer ? 'none: the pointer plays' : `${looks.filter(t => t > now - 1000).length} per second, ${now - handSeenAt < 400 ? 'found' : 'looking'}; ${perf.yielded} frames yielded to the face`,
    'Capture to hand': `${f(perf.lagMs, 0)} ms`,
    'Gesture to sound command': `${f(perf.sendMs, 2)} ms, at most ${f(perf.sendMaxMs, 2)}`,
    'Beats sent ahead by': `${f(perf.lead, 0)} ms at least; ${perf.late} of ${perf.beats} late; output latency ${f(1000 * (sound?.context.outputLatency ?? NaN), 0)} ms`,
    Hands: hands.join('; ') || 'none',
  };
  $('readout').replaceChildren(...Object.entries(rows).flatMap(([k, v]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    [dt.textContent, dd.textContent] = [k, v];
    return [dt, dd];
  }));
}
const help = $('help');
const show = open => { info.hidden = !open; help.textContent = open ? '×' : '?'; help.setAttribute('aria-expanded', open); };
help.addEventListener('click', () => show(info.hidden));
document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); if (e.key === '?') show(info.hidden); });

// ?heart=72: simulated; ?heart=camera: the face's, also with the pointer
const asked = Number(query.get('heart'));
const needsCamera = !pointer || query.get('heart') === 'camera';
if (asked) sim = new SimPulse({bpm: asked}, performance.now());
preloadSound().then(() => { if (needsCamera) startWorkers(); });
if (!crossOriginIsolated) tell('not cross-origin isolated: coarse timers');
