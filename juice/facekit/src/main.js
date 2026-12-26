// The page:
//
//   camera frame (capture.js) ─► face-worker.js (scores, turn, height,
//     where the pads sit)
//   or keys, mouse, touch ─► pointer.js (?input=pointer)
//   or window.__inject(sample)
//     ─► onSample ─► gestures.js FaceKit ─► hits ─► groove.js (in the
//        pocket?) ─► mapping.js, sound.js: at once;  view.js: the pad pops
//   every 25 ms ─► groove.js: the bed's next notes, stamped ahead
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock} from './capture.js';
import {FaceKit, clamp} from './gestures.js';
import {Groove} from './groove.js';
import {View} from './view.js';
import {createSound, preloadSound} from './sound.js';
import {VirtualFace, KEYS, facePoints} from './pointer.js';

const POINTER = new URLSearchParams(location.search).get('input') === 'pointer';
const BED_AHEAD_S = 0.18, BED_EVERY_MS = 25;
const HINT_FIRST_MS = 1200, HINT_AGAIN_MS = 6000;     // without a hit: after START, and later
const SOFT_BLINK = 0.5;
const READOUT_MS = 100;
const INJECT_MS = 1000;          // after an injected sample the other inputs wait this long

const $ = id => document.getElementById(id);
const view = new View(), kit = new FaceKit(), groove = new Groove(), face = POINTER ? new VirtualFace() : null;
const perf = {faceMs: NaN, frames: 0, dropped: 0, fps: 0, sendMs: NaN, sendMax: 0, cameraMs: NaN};
const count = {kick: 0, snare: 0, hat: 0, openhat: 0, clap: 0, rim: 0, pocket: 0, streaks: 0};
let sound = null, started = false, startedAt = 0, lastAct = -Infinity, ringing = null, injectedAt = -Infinity;
let last = null, hint = 0, hintAt = 0, lastReadout = 0, lastSampleAt = null, lastDraw = null;

preloadSound();
view.drawn = view.keysShown = POINTER;

// ---- one face, from wherever it comes ---------------------------------------

// The clocks of the camera, the drawn face and __inject differ: a change of
// source is a new face
let source = null;
function from(name) { if (source !== name) { source = name; kit.lose(); } }
const virtual = s => { from('drawn'); return onSample(s.t, s); };

// t: its capture time (FaceKit's clock); arrived: when it reached this
// thread. Returns whether a drum sounded
function onSample(t, sample, arrived = performance.now()) {
  if (lastSampleAt !== null) perf.fps += 0.1 * (1000 / Math.max(1, arrived - lastSampleAt) - perf.fps);
  lastSampleAt = arrived;
  last = sample;
  const events = kit.push(t, sample);
  let sounded = false;
  if (started) {
    for (const e of events) {
      if (e.type === 'choke') { ringing = null; sound?.choke(); continue; }
      sounded = true;
      hit(e, sample, arrived);
    }
    sound?.head(kit);
  }
  view.face(sample);
  return sounded;
}

function hit(e, sample, arrived) {
  const pad = e.drum === 'rim' ? 'kick' : e.drum === 'openhat' ? e.side : e.drum === 'hat' ? null : e.drum;
  if (!view.w) view.fit();
  if (!view.target) view.face(sample);
  // A blink is on both eyes, in the middle
  const x = pad ? view.xOf(pad) : (view.xOf('left') + view.xOf('right')) / 2;
  let reward = {pocket: false, note: null};
  if (sound) {
    reward = groove.hit(sound.time());
    sound.hit(e, x, reward);
    const ms = performance.now() - arrived;
    perf.sendMs = Number.isFinite(perf.sendMs) ? perf.sendMs + 0.2 * (ms - perf.sendMs) : ms;
    perf.sendMax = Math.max(perf.sendMax, ms);
    if (reward.streakStarts) count.streaks++;
    bed();
  }
  count[e.drum]++;
  if (reward.pocket) count.pocket++;
  if (e.drum === 'openhat') ringing = e.side;
  const now = performance.now();
  // A natural blink answers, but is not the person playing: the hint stays
  if (e.drum !== 'hat' || e.v >= SOFT_BLINK) lastAct = now;
  for (const p of pad ? [pad] : ['left', 'right']) view.hit(e.drum, p, e.v, reward, now);
}

// The bed's notes for the next moments
function bed() {
  if (!sound || document.hidden) return;
  const t = sound.time();
  sound.bed(groove.schedule(t, t + BED_AHEAD_S));
}

// ---- per display frame --------------------------------------------------------

function loop(now) {
  requestAnimationFrame(loop);
  const dt = lastDraw === null ? 16 : Math.min(100, now - lastDraw);
  lastDraw = now;
  const ms = performance.now();
  if (face && ms - injectedAt > INJECT_MS) virtual(face.frame(dt));
  const idle = started && kit.t !== null && last && ms - Math.max(lastAct, startedAt) > (lastAct > 0 ? HINT_AGAIN_MS : HINT_FIRST_MS);
  if (idle && hint < 0.02) hintAt = ms;          // from its beginning: the mouth first
  hint += ((idle ? 1 : 0) - hint) * (1 - Math.exp(-dt / (idle ? 250 : 60)));
  const t = sound?.time() ?? 0;
  groove.tick(t);
  view.draw(ms, {levels: kit.levels(), hint: hint > 0.02 ? hint : 0, hintAt, ringing, live: started,
    groove: {position: groove.position(t), lit: groove.lit, streak: groove.streak, level: groove.level(t), t}});
  if (!$('info').hidden && ms - lastReadout > READOUT_MS) { lastReadout = ms; readout(t); }
}

const f = (v, n = 1) => Number.isFinite(v) ? v.toFixed(n) : '-';
const rows = new Map();
function readout(t) {
  const c = kit.ch, bar = k => `${f(c[k].r, 2).padStart(5)} (rest ${f(c[k].rest ?? NaN, 2)}, ${f(c[k].rate)}/s)`;
  const all = {
    FACES: `${f(perf.fps, 0)} per second, ${perf.dropped} of ${perf.frames} frames dropped`,
    MODEL: `${f(perf.faceMs)} ms a frame; ${f(perf.cameraMs, 0)} ms from capture to here`,
    'GESTURE TO SOUND COMMAND': `${f(perf.sendMs, 2)} ms, at most ${f(perf.sendMax, 2)} ms`,
    'AUDIO OUTPUT': sound ? `${f(1000 * (sound.context.outputLatency || sound.context.baseLatency), 0)} ms, ${sound.voices} voices` : '-',
    MOUTH: bar('kick'), BROWS: bar('snare'), SMILE: bar('clap'), KISS: bar('rim'), 'LEFT EYE': bar('left'), 'RIGHT EYE': bar('right'),
    HEAD: `turn ${f(kit.yaw, 2)}, near ${f(kit.near, 2)}`,
    HITS: `${Object.entries(count).map(([k, n]) => `${k} ${n}`).join('  ')}  companions dropped ${kit.dropped}`,
    BED: groove.playing ? `step ${Math.floor(groove.position(t)) + 1}, ${groove.inRow} in a row${groove.streak ? ', STREAK' : ''}` : 'silent',
  };
  for (const [k, text] of Object.entries(all)) {
    let dd = rows.get(k);
    if (!dd) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      dd = document.createElement('dd');
      $('readout').append(dt, dd);
      rows.set(k, dd);
    }
    dd.textContent = text;
  }
}

// ---- camera -------------------------------------------------------------------

let worker = null, workerReady = false, busy = false;
function note(text) { $('note').hidden = !text; $('note').textContent = text ?? ''; }
if (!POINTER) {
  worker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
  worker.addEventListener('message', ({data}) => {
    const arrived = performance.now();
    if (data.type === 'ready') { workerReady = true; if (started) note(null); }
    if (data.type === 'error') note(`The face model did not load: ${data.message}`);
    if (data.type !== 'sample') return;
    busy = false;
    perf.faceMs = Number.isFinite(perf.faceMs) ? perf.faceMs + 0.1 * (data.ms - perf.faceMs) : data.ms;
    perf.cameraMs = Number.isFinite(perf.cameraMs) ? perf.cameraMs + 0.1 * (arrived - data.t - perf.cameraMs) : arrived - data.t;
    if (arrived - injectedAt > INJECT_MS) { from('camera'); onSample(data.t, data.sample, arrived); }
  });
  worker.postMessage({type: 'init'});
}

function onFrame({captureTime}) {
  if (!workerReady || document.hidden) return;
  perf.frames++;
  // One frame in the worker at a time
  if (busy) { perf.dropped++; return; }
  busy = true;
  createImageBitmap(view.video).then(bitmap => worker.postMessage({type: 'frame', t: captureTime, bitmap}, [bitmap]), () => { busy = false; });
}

let audio = null;
async function start() {
  $('start').disabled = true;
  // Inside the click, for autoplay; once, however often the camera is retried
  audio ??= createSound().then(s => { sound = s; s.head(kit); }, e => { audio = null; note(`No sound: ${e.message}`); });
  if (!POINTER) {
    try {
      view.video.srcObject = await navigator.mediaDevices.getUserMedia({
        video: {width: 640, height: 480, frameRate: {ideal: 60}, facingMode: 'user'}, audio: false});
      await view.video.play();
    } catch (e) {
      note(`No camera (${e.message}). Allow it and press START again.`);
      $('start').disabled = false;
      return;
    }
    frameClock(view.video, onFrame);
  }
  await audio;
  if (!sound) { $('start').disabled = false; return; }
  note(POINTER || workerReady ? null : 'Loading the face model…');
  started = true;
  startedAt = performance.now();
  $('intro').hidden = true;
}

// ---- controls -------------------------------------------------------------------

$('start').addEventListener('click', start);
const show = open => {
  $('info').hidden = !open;
  $('help').textContent = open ? '×' : '?';
  $('help').setAttribute('aria-expanded', open);
};
$('help').addEventListener('click', e => { show($('info').hidden); e.currentTarget.blur(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); if (e.key === '?') show($('info').hidden); });

if (POINTER) {
  $('todo').textContent = 'Press F, J and H. Or press the pads.';
  $('keys').hidden = false;
  $('intro').querySelector('.small').textContent = 'A drawn face: no camera is used.';
  const press = drum => { injectedAt = -Infinity; face.press(drum, performance.now(), virtual); };
  const release = drum => face.release(drum, performance.now(), virtual);
  document.addEventListener('keydown', e => {
    const drum = KEYS[e.key.toLowerCase()];
    if (drum && started && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) press(drum);
  });
  document.addEventListener('keyup', e => { const drum = KEYS[e.key.toLowerCase()]; if (drum) release(drum); });
  addEventListener('blur', () => { for (const drum of [...face.held.keys()]) release(drum); });
  const stage = $('stage'), fingers = new Map();
  stage.addEventListener('pointerdown', e => {
    const pad = started && view.padAt(e.clientX, e.clientY);
    if (!pad) return;
    const drum = pad === 'left' ? 'openhat' : pad === 'right' ? 'hat' : pad;
    fingers.set(e.pointerId, drum);
    press(drum);
  });
  for (const type of ['pointerup', 'pointercancel']) {
    addEventListener(type, e => { if (fingers.has(e.pointerId)) release(fingers.get(e.pointerId)); fingers.delete(e.pointerId); });
  }
  // The mouse turns the head; a finger only plays
  stage.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') face.yaw = clamp(2 * e.clientX / innerWidth - 1, -1, 1); });
  stage.addEventListener('wheel', e => { e.preventDefault(); face.near = clamp(face.near - e.deltaY / 1200); }, {passive: false});
}

// A synthetic face through the same path as the worker's: {scores, yaw,
// faceHeight, points, frame}, any part left out is at rest; null: no face
window.__inject = (sample, t = performance.now()) => {
  injectedAt = performance.now();
  from('injected');
  if (!sample) return onSample(t, null);
  const scores = {jawOpen: 0, browInnerUp: 0, browOuterUpLeft: 0, browOuterUpRight: 0, eyeBlinkLeft: 0, eyeBlinkRight: 0,
    mouthSmileLeft: 0, mouthSmileRight: 0, mouthPucker: 0, ...sample.scores};
  const yaw = sample.yaw ?? 0, faceHeight = sample.faceHeight ?? 0.5;
  return onSample(t, {frame: {w: 4, h: 3}, yaw, faceHeight, points: facePoints(0.5, 0.5, faceHeight, yaw, scores), ...sample, scores});
};

// ---- in sight and out of it -----------------------------------------------------

setInterval(bed, BED_EVERY_MS);
document.addEventListener('visibilitychange', () => {
  sound?.on(!document.hidden);
  if (document.hidden) { sound?.choke(); ringing = null; groove.stop(); }
});

window.facekit = {view, kit, groove, perf, count, face, get sound() { return sound; }, get started() { return started; }};   // for the console and tests
requestAnimationFrame(loop);
