// The page:
//
//   camera frame (root capture.js) ─► face-worker.js
//     ├─ by a port of its own ─► the root's model-worker.js: ME-rPPG ─►
//     │  heart.js (the root's pipeline.js: windows, beat filter) ─► beats,
//     │  0.4 s ahead ─► band.js (the grid, the bed) ─► sound.js, stamped;
//     │  view.js
//     └─ scores, turn, places ─► onSample ─► gestures.js FaceKit ─► hits ─►
//        band.js (in time with the heart?) ─► sound.js: at once; view.js
//   or keys, mouse, touch ─► pointer.js (?input=pointer), window.__inject
//   or a made-up pulse ─► heart.js SimHeart (?heart=72, window.__heart)
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock, hiddenTicks} from '../../../src/capture.js';
import {FaceKit, clamp} from './gestures.js';
import {Heart, SimHeart} from './heart.js';
import {Band} from './band.js';
import {Camera} from './camera.js';
import {View} from './view.js';
import {createSound, preloadSound} from './sound.js';
import {VirtualFace, KEYS, facePoints} from './pointer.js';

const query = new URLSearchParams(location.search);
const POINTER = query.get('input') === 'pointer';
// A drawn face has a made-up heart, unless ?heart=0
const SIM_BPM = query.has('heart') ? Number(query.get('heart')) : POINTER ? 72 : 0;
const HINT_FIRST_MS = 900, HINT_AGAIN_MS = 7000;      // without a hit: after START, and later
const SOFT_BLINK = 0.5;
const READOUT_MS = 100, SAY_MS = 150;
const INJECT_MS = 1000;          // after an injected sample the other inputs wait this long
const WIDEN_MS = 160;            // after a pop the tom's pitch follows the mouth
const MISSING_MS = 3000, TURNED_MS = 700, DARK = 0.16;
const TIP_AFTER_MS = 60000, TIP_FOR_MS = 14000;

const $ = id => document.getElementById(id);
const view = new View(), kit = new FaceKit(), heart = new Heart({record: query.has('record')}), band = new Band(), face = POINTER ? new VirtualFace() : null;
let sim = SIM_BPM > 0 ? new SimHeart(SIM_BPM) : null;
heart.simulated = !!sim;
const perf = {faceMs: NaN, workerMs: NaN, modelMs: NaN, frames: 0, dropped: 0, fps: 0, sendMs: NaN, sendMax: 0, cameraMs: NaN, late: 0, bedLate: 0, modelErrors: 0};
const count = {tom: 0, snare: 0, hat: 0, openhat: 0, clap: 0, rim: 0, pocket: 0, streaks: 0, beats: 0};
const smooth = (k, v, a = 0.1) => { perf[k] = Number.isFinite(perf[k]) ? perf[k] + a * (v - perf[k]) : v; };
let sound = null, started = false, startedAt = 0, lastAct = -Infinity, ringing = null, injectedAt = -Infinity;
let last = null, hint = 0, hintAt = 0, lastReadout = 0, lastSay = 0, lastSampleAt = null, lastDraw = null;
let popped = null, faceSeenAt = -Infinity, turnedAt = null, light = 1, firstBeatAt = null, state = heart.state(performance.now());

preloadSound();                  // before the workers ask for their models
view.drawn = view.keysShown = POINTER;

// ---- one face, from wherever it comes ---------------------------------------

// The clocks of the camera, the drawn face and __inject differ: a change of
// source is a new face
let source = null;
function from(name) { if (source !== name) { source = name; kit.lose(); } }
const virtual = s => { from('drawn'); return onSample(s.t, s, performance.now(), performance.now()); };

// t: its capture time (FaceKit's clock); at: the same on the page's clock,
// which is the heartbeat's; arrived: when it reached this thread. Returns
// whether a drum sounded
function onSample(t, sample, arrived = performance.now(), at = t) {
  if (lastSampleAt !== null) perf.fps += 0.1 * (1000 / Math.max(1, arrived - lastSampleAt) - perf.fps);
  lastSampleAt = arrived;
  last = sample;
  if (sample) faceSeenAt = arrived;
  const events = kit.push(t, sample);
  let sounded = false;
  if (started) {
    for (const e of events) {
      if (e.type === 'choke') { ringing = null; sound?.choke(); continue; }
      sounded = true;
      hit(e, sample, arrived, at);
    }
    if (popped && t - popped.t < WIDEN_MS && kit.wide() > popped.wide) sound?.tomWide(popped.wide = kit.wide());
    sound?.face(kit);
  }
  view.face(sample);
  return sounded;
}

function hit(e, sample, arrived, at) {
  const pad = e.drum === 'rim' ? 'tom' : e.drum === 'openhat' ? e.side : e.drum === 'hat' ? null : e.drum;
  if (!view.w) view.fit();
  if (!view.target) view.face(sample);
  // A blink is on both eyes, in the middle
  const x = pad ? view.xOf(pad) : (view.xOf('left') + view.xOf('right')) / 2;
  // In time with the heart: judged by when the camera saw it, as the beats are
  const reward = band.hit(at);
  if (sound) {
    sound.hit(e, x, reward);
    const ms = performance.now() - arrived;
    smooth('sendMs', ms, 0.2);
    perf.sendMax = Math.max(perf.sendMax, ms);
    if (reward.streakStarts) sound.crash(0.6);
  }
  if (e.drum === 'tom') popped = {t: e.t, wide: e.wide};
  count[e.drum]++;
  if (reward.pocket) count.pocket++;
  if (reward.streakStarts) count.streaks++;
  if (e.drum === 'openhat') ringing = e.side;
  const now = performance.now();
  // A natural blink answers, but is not the person playing: the hint stays
  if (e.drum !== 'hat' || e.v >= SOFT_BLINK) lastAct = now;
  for (const p of pad ? [pad] : ['left', 'right']) view.hit(e.drum, p, e.v, reward, now);
}

// ---- the heart ----------------------------------------------------------------

// The music's step: beats, and what is sequenced on them. Per display frame
// in sight, on a worker's ticks out of it
function play(now) {
  if (sim && started) for (const {t, v} of sim.samples(now)) heart.sample(t, v, now);
  if (started && sound) {
    const latency = sound.latency;
    for (const tick of heart.advance(now, latency)) {
      const at = band.beat(tick);
      if (sound.heart(tick) > 0) perf.late++;
      if (at.step === 0) sound.long(band.feel === 'half' ? 1 : 0);
      count.beats++;
      if (tick.first) firstBeatAt = tick.t;
      view.beat({...tick, step: at.step});
    }
    const s = heart.pipe.filter.state(now);
    if (s.haveRate && !heart.script) band.predict(s.bpm);
    perf.bedLate += sound.bed(band.schedule(now, latency)) || 0;
  }
  state = heart.state(now);
  if (sound && started) sound.listen(state.mode === 'reading' ? state.progress : null);
}

// ---- per display frame --------------------------------------------------------

function loop(now) {
  requestAnimationFrame(loop);
  if (document.hidden) return;
  const dt = lastDraw === null ? 16 : Math.min(100, now - lastDraw);
  lastDraw = now;
  const ms = performance.now();
  if (face && ms - injectedAt > INJECT_MS) {
    if (sim && !sim.face) { from('drawn'); onSample(face.t + 1, null); face.t += dt; } else virtual(face.frame(dt));
  }
  play(ms);
  // The gesture is taught while the heart is read, and again whenever nothing is done
  const idle = started && kit.t !== null && last && ms - Math.max(lastAct, startedAt) > (lastAct > 0 ? HINT_AGAIN_MS : HINT_FIRST_MS);
  if (idle && hint < 0.02) hintAt = ms;          // from its beginning: the brows first
  hint += ((idle ? 1 : 0) - hint) * (1 - Math.exp(-dt / (idle ? 250 : 60)));
  band.tick(ms);
  view.draw(ms, {levels: kit.levels(), mouth: kit.mouth, hint: hint > 0.02 ? hint : 0, hintAt, ringing, live: started, heart: state, turned: kit.turned,
    band: {position: band.position(ms), lit: band.lit, streak: band.streak, feel: band.feel}});
  if (started && ms - lastSay > SAY_MS) { lastSay = ms; lights(ms); say(ms); }
  if (!$('info').hidden && ms - lastReadout > READOUT_MS) { lastReadout = ms; readout(ms); }
}

// ---- being seen: the lights, the camera's name, one line of help ------------------

let workerReady = POINTER, modelReady = POINTER;
function lights(now) {
  const seen = now - faceSeenAt < 400;
  $('l-face').dataset.state = !workerReady ? 'loading' : seen ? 'on' : 'off';
  const pulse = $('l-pulse');
  pulse.dataset.state = !modelReady && !sim ? 'loading' : {looking: 'off', reading: 'filling', beating: 'beating', coasting: 'coasting'}[state.mode];
  pulse.dataset.simulated = state.simulated;
  pulse.style.setProperty('--p', state.progress.toFixed(3));
}

function say(now) {
  const seen = now - faceSeenAt < 400, gone = now - Math.max(faceSeenAt, startedAt);
  turnedAt = seen && kit.turned ? turnedAt ?? now : null;
  let text = null;
  if (!workerReady) text = 'Loading the face model…';
  else if (!seen && gone > (heart.alive ? MISSING_MS / 3 : MISSING_MS / 2)) text = light < DARK ? 'Too dark: face a light' : 'Show your face';
  else if (seen && turnedAt !== null && now - turnedAt > TURNED_MS) text = 'Face the camera: turned away, your pulse is hidden';
  else if (seen && light < DARK && state.mode !== 'beating') text = 'Too dark: face a light';
  else if (state.hint && seen) text = state.hint;
  else if (firstBeatAt !== null && state.mode === 'beating' && now - firstBeatAt > TIP_AFTER_MS && now - firstBeatAt < TIP_AFTER_MS + TIP_FOR_MS) {
    text = 'Stand up and sit down, and listen to it speed up';
  }
  note(text);
}
function note(text) { $('note').hidden = !text; if (text && $('note').textContent !== text) $('note').textContent = text; }

const camera = POINTER ? null : new Camera(view.video, () => {
  const select = $('camera'), one = camera.list.length < 2;
  // One camera: its name, no menu
  select.hidden = one;
  $('camera-name').hidden = !one;
  $('camera-name').textContent = camera.label;
  select.replaceChildren(...camera.list.map(({id, label}) => new Option(label, id, false, id === camera.id)));
});

// ---- readout -------------------------------------------------------------------

const f = (v, n = 1) => Number.isFinite(v) ? v.toFixed(n) : '-';
const rows = new Map();
function readout(now) {
  const c = kit.ch, bar = k => `${f(c[k].r, 2).padStart(5)} (rest ${f(c[k].rest ?? NaN, 2)}, ${f(c[k].rate)}/s)`;
  const s = heart.pipe.filter.state(now), w = heart.pipe.last;
  const all = {
    HEART: `${state.mode}${state.simulated ? ', SIMULATED PULSE' : ''}${state.mode === 'reading' ? `, ${state.left} s left` : ''}`,
    RATE: state.bpm ? `${f(state.bpm)} BPM measured, beat clock at ${f(s.bpm)} ± ${f(state.sigmaBpm)}, next beat ± ${f(s.sigmaPhaseMs, 0)} ms, sure ${f(heart.sure, 2)}` : '-',
    'LAST 10 S': w ? `${f(w.model.bpm)} BPM, SNR ${f(w.model.snrDb)} dB${w.gate.good ? '' : ', too weak'}` : '-',
    FEEL: `${band.feel}${band.nextFeel ? ` → ${band.nextFeel}` : ''}; your resting rate ${band.rest ? f(band.rest) : `is learned in the first 30 s (${band.early.length} beats)`}`,
    FACES: `${f(perf.fps, 0)} per second, ${perf.dropped} of ${perf.frames} frames dropped`,
    MODELS: `face ${f(perf.faceMs)} ms, with the crop ${f(perf.workerMs)}; pulse ${f(perf.modelMs)} ms a frame; ${f(perf.cameraMs, 0)} ms from capture to here`,
    'GESTURE TO SOUND COMMAND': `${f(perf.sendMs, 2)} ms, at most ${f(perf.sendMax, 2)} ms`,
    'AUDIO OUTPUT': sound ? `${f(1000 * (sound.context.outputLatency || sound.context.baseLatency), 0)} ms, ${sound.voices} voices; ${perf.late} of ${count.beats} beats late` : '-',
    MOUTH: `${bar('tom')}, open ${f(kit.mouth, 2)}`, BROWS: bar('snare'), SMILE: bar('clap'), KISS: bar('rim'), 'LEFT EYE': bar('left'), 'RIGHT EYE': bar('right'),
    HEAD: `turn ${f(kit.yaw, 2)}${kit.turned ? ', TOO FAR for the pulse' : ''}; light ${f(light, 2)}`,
    HITS: `${Object.entries(count).map(([k, n]) => `${k} ${n}`).join('  ')}  companions dropped ${kit.dropped}`,
    BAR: band.playing ? `step ${Math.floor((band.position(now) ?? 0) % 16) + 1}, ${band.inRow} in a row${band.streak ? ', STREAK' : ''}` : 'waits for your heart',
    CAMERA: camera ? `${camera.label}, exposure ${camera.exposure}` : 'none: a drawn face',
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

let worker = null, busy = false, waiting = null, framing = false;
if (!POINTER) {
  worker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
  const model = new Worker(new URL('../../../src/model-worker.js', import.meta.url), {type: 'module'});
  // The face worker's crops go straight to the model worker
  const crops = new MessageChannel();
  model.postMessage({port: crops.port2}, [crops.port2]);
  worker.addEventListener('message', ({data}) => {
    const arrived = performance.now();
    if (data.type === 'ready') workerReady = true;
    if (data.type === 'error') fail(`The face model did not load: ${data.message}`);
    if (data.type === 'done') { next(); light += 0.1 * (data.light - light); smooth('workerMs', data.ms); }
    if (data.type !== 'sample') return;
    smooth('faceMs', data.ms);
    smooth('cameraMs', arrived - data.t);
    if (arrived - injectedAt > INJECT_MS) { from('camera'); onSample(data.t, data.sample, arrived); }
  });
  model.addEventListener('message', ({data}) => {
    if (data.type === 'ready') modelReady = true;
    if (data.type === 'error') fail(`The pulse model did not load: ${data.message}`);
    if (data.type !== 'rppg') return;
    if (data.error && !perf.modelErrors++) console.error(`ME-rPPG: ${data.error}`);
    if (Number.isFinite(data.ms)) smooth('modelMs', data.ms);
    if (!sim) heart.sample(data.t, Number.isFinite(data.rppg) ? data.rppg : null, performance.now());
  });
  worker.postMessage({type: 'init', port: crops.port1}, [crops.port1]);
}
function fail(text) { $('error').hidden = false; $('error').textContent = text; }

function onFrame({captureTime}) {
  if (!workerReady) return;
  perf.frames++;
  // One frame in the worker at a time. While it is busy the newest one waits
  // (a stall of one frame then loses none); one that is overtaken is lost, and
  // the pulse's window interpolates over it
  createImageBitmap(view.video).then(bitmap => {
    if (waiting) { waiting.bitmap.close(); perf.dropped++; }
    waiting = {type: 'frame', t: captureTime, bitmap};
    if (!busy) next();
  }, () => { perf.dropped++; });
}
function next() {
  busy = !!waiting;
  if (waiting) worker.postMessage(waiting, [waiting.bitmap]);
  waiting = null;
}

let audio = null;
async function start() {
  $('start').disabled = true;
  $('error').hidden = true;
  // Inside the click, for autoplay; once, however often the camera is retried
  audio ??= createSound().then(s => { sound = s; s.face(kit); }, e => { audio = null; fail(`No sound: ${e.message}`); });
  if (camera) {
    try {
      await camera.open();
    } catch (e) {
      fail(`No camera (${e.message}). Allow it and press START again.`);
      $('start').disabled = false;
      return;
    }
    if (!framing) frameClock(view.video, onFrame);
    framing = true;
  }
  await audio;
  if (!sound) { $('start').disabled = false; return; }
  started = true;
  startedAt = performance.now();
  $('intro').hidden = true;
  $('top').hidden = false;
}

// ---- controls -------------------------------------------------------------------

$('start').addEventListener('click', start);
$('camera').addEventListener('change', async e => {
  const select = e.currentTarget;
  try { $('error').hidden = true; await camera.choose(select.value); } catch (err) { fail(`That camera did not open: ${err.message}`); await camera.refresh(); }
  select.blur();
});
const show = open => {
  $('info').hidden = !open;
  $('help').textContent = open ? '×' : '?';
  $('help').setAttribute('aria-expanded', open);
};
$('help').addEventListener('click', e => { show($('info').hidden); e.currentTarget.blur(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); if (e.key === '?') show($('info').hidden); });

if (POINTER) {
  $('todo').textContent = 'Press J, H and F. Your heart plays the kick.';
  $('keys').hidden = false;
  $('camera-name').textContent = 'Drawn face, no camera';
  $('camera-name').hidden = false;
  $('intro').querySelector('.small').textContent = 'A drawn face with a simulated pulse: no camera is used.';
  const press = drum => { injectedAt = -Infinity; face.press(drum, performance.now(), virtual); };
  const release = drum => face.release(drum, performance.now(), virtual);
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || !started) return;
    if (e.key === ' ') { e.preventDefault(); face.open = 1; return; }
    const drum = KEYS[e.key.toLowerCase()];
    if (drum && !e.repeat) press(drum);
  });
  document.addEventListener('keyup', e => { if (e.key === ' ') face.open = 0; const drum = KEYS[e.key.toLowerCase()]; if (drum) release(drum); });
  addEventListener('blur', () => { face.open = 0; for (const drum of [...face.held.keys()]) release(drum); });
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
  // The mouse turns the head; a finger only plays. The wheel opens the mouth
  stage.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') face.yaw = clamp(2 * e.clientX / innerWidth - 1, -1, 1); });
  stage.addEventListener('wheel', e => { e.preventDefault(); face.open = clamp(face.open - e.deltaY / 800); }, {passive: false});
}

// A synthetic face through the same path as the worker's: {scores, yaw,
// points, frame}, any part left out is at rest; null: no face. t: when the
// camera saw it, on performance.now()'s clock
window.__inject = (sample, t = performance.now()) => {
  injectedAt = performance.now();
  from('injected');
  if (!sample) return onSample(t, null);
  const scores = {jawOpen: 0, browInnerUp: 0, browOuterUpLeft: 0, browOuterUpRight: 0, eyeBlinkLeft: 0, eyeBlinkRight: 0,
    mouthSmileLeft: 0, mouthSmileRight: 0, mouthPucker: 0, ...sample.scores};
  const yaw = sample.yaw ?? 0;
  return onSample(t, {frame: {w: 4, h: 3}, yaw, points: facePoints(0.5, 0.42, 0.42, yaw, scores), ...sample, scores});
};

// A made-up pulse, and the page says so: {bpm} its rate from now on, {face}
// false hides the face, {noise} spoils the reading (2: past the gate),
// {beats: [{t, bpm}]} beats given outright
window.__heart = ({bpm, face: seen, noise, beats} = {}) => {
  heart.simulated = true;
  sim ??= new SimHeart(bpm);
  if (bpm) sim.bpm = bpm;
  if (seen !== undefined) sim.face = seen;
  if (noise !== undefined) sim.noise = noise;
  if (beats) heart.script = [...beats];
  return sim;
};

// ---- in sight and out of it -----------------------------------------------------

// Out of sight the heart is still read and the bar goes on, unheard: it is all there on return
hiddenTicks(play);
document.addEventListener('visibilitychange', () => {
  sound?.on(!document.hidden);
  if (document.hidden) { sound?.choke(); ringing = null; }
});

window.pulsekit = {view, kit, heart, band, perf, count, face, camera, get sim() { return sim; }, get state() { return state; }, get light() { return light; },
  get sound() { return sound; }, get started() { return started; }};   // for the console and tests
requestAnimationFrame(loop);
