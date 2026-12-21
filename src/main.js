// The page (docs/realtime-poc-spec.md in the BeatFormer repo): browser
// glue around pipeline.js, which holds the signal path.
//
//   camera frame (capture.js) ─► face-worker (landmarks, 36×36 face crop,
//     skin means, eye openness)
//     ├─ model-worker: one ME-rPPG step per frame, in order ─► pipeline.js:
//     │  window ─► POS beats + ME-rPPG and POS windows ─► fusion ─►
//     │  beatfilter ─► a kick (Tone.js) and a flash per beat
//     ├─ blinks.js ─► a closed hi-hat per blink, pitched by eye for a wink
//     └─ mouth aspect ratio ─► a jump tone each time the mouth opens
//
// Space (or the TAP button) on each pulse you feel scores tap − kick.
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock} from './capture.js';
import {LENGTH} from './window.js';
import {FS} from './signal.js';
import {GATE} from './fusion.js';
import {Pipeline} from './pipeline.js';
import {BlinkDetector} from './blinks.js';
import {createSound} from './audio.js';
import {View} from './view.js';

// Mouth: open above this lip gap / mouth width, ready again once below
// the lower one, so one opening plays one tone
const MOUTH_OPEN = 0.3, MOUTH_CLOSED = 0.15;
const SETTLE_MS = 1500;           // auto-exposure settles before it is locked
const READOUT_MS = 100;

const view = new View();
const faceWorker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
const modelWorker = new Worker(new URL('./model-worker.js', import.meta.url), {type: 'module'});
// Every input is recorded, for SAVE SESSION (about 4 kB per second)
const pipe = new Pipeline({record: true});
const {filter, fusion, taps, win, marks} = pipe;
const blinks = new BlinkDetector();
const blinkCount = {both: 0, left: 0, right: 0};
const mouth = {mar: NaN, open: false, opens: 0};

const perf = {faceMs: NaN, modelMs: NaN, late: 0, frames: 0, dropped: 0, modelErrors: 0};
// Face-worker results waiting for ME-rPPG's step on the same frame, oldest first
const pending = [];
let started = false, exposure = '-', sound = null, camera = null;
let faceBusy = false, lastReadout = 0;

const ready = name => worker => new Promise((ok, fail) => worker.addEventListener('message', ({data}) => {
  if (data.type === 'ready') { view.log(`${name} ready${data.threads ? ` (${data.threads} threads)` : ''}`); ok(); }
  if (data.type === 'error') { view.log(`${name}: ${data.message}`); fail(new Error(data.message)); }
}));
const workersReady = Promise.all([ready('face landmarker')(faceWorker), ready('me-rppg')(modelWorker)]);
faceWorker.postMessage({type: 'init'});
if (!crossOriginIsolated) view.log('not cross-origin isolated: coarse timers');

// ---- per camera frame ------------------------------------------------------

function onFrame({captureTime}) {
  perf.frames++;
  // One frame in the worker at a time; a dropped frame is interpolated over
  if (faceBusy) { perf.dropped++; return; }
  faceBusy = true;
  createImageBitmap(view.video).then(bitmap =>
    faceWorker.postMessage({type: 'frame', t: captureTime, bitmap}, [bitmap]));
}

faceWorker.addEventListener('message', ({data}) => {
  if (data.type !== 'sample') return;
  faceBusy = false;
  perf.faceMs = data.ms;
  view.face(data);
  // Blinks: a hi-hat as soon as an eye starts to close
  for (const e of blinks.push(data.t, data.ear ?? null)) {
    if (e.type !== 'close') continue;
    blinkCount[e.eyes]++;
    sound?.hat(e.eyes);
  }
  // Mouth: one jump when it first opens
  mouth.mar = data.mar ?? NaN;
  if (!mouth.open && mouth.mar > MOUTH_OPEN) {
    mouth.open = true;
    mouth.opens++;
    sound?.jump();
  } else if (mouth.open && !(mouth.mar > MOUTH_CLOSED)) {
    mouth.open = false;
  }
  // ME-rPPG's step on this frame; the sample goes to the pipeline with its output
  pending.push({t: data.t, pos: data.pos});
  modelWorker.postMessage({t: data.t, crop: data.input}, data.input ? [data.input.buffer] : []);
});

// ---- per camera frame: ME-rPPG's output ------------------------------------

modelWorker.addEventListener('message', ({data}) => {
  if (data.type !== 'rppg') return;
  const frame = pending.shift();
  if (!frame || frame.t !== data.t) throw new Error('model output out of order');
  if (data.error && !perf.modelErrors++) view.log(`me-rppg: ${data.error}`);
  if (Number.isFinite(data.ms)) perf.modelMs = data.ms;
  const sample = frame.pos && Number.isFinite(data.rppg) ? {rppg: data.rppg, pos: frame.pos} : null;
  if (pipe.sample(frame.t, sample, performance.now())) {
    faceWorker.postMessage({type: 'reset'});
    view.log('face lost or frames dropped: the 10 s window and ME-rPPG start over, the beat filter coasts');
  }
});

// ---- per display frame: ticks, kicks, drawing ------------------------------

function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  for (const tick of pipe.advance(now)) {
    if (sound?.kick(tick.tPlay)) perf.late++;
    setTimeout(() => view.flash(), tick.tPlay - performance.now());
  }
  view.timeline(now, marks);
  if (now - lastReadout >= READOUT_MS) {
    lastReadout = now;
    view.readout(rows(now));
  }
}

const f1 = v => Number.isFinite(v) ? v.toFixed(1) : '-';
const f0 = v => Number.isFinite(v) ? Math.round(v).toString() : '-';
const signed = v => Number.isFinite(v) ? (v >= 0 ? '+' : '') + Math.round(v) : '-';

function status() {
  const last = pipe.last;
  if (!started) return 'PRESS START (CAMERA AND SOUND)';
  if (!pipe.face) return 'NO FACE';
  if (!win.full) return `WARMING UP: ${Math.ceil((LENGTH - win.t.length) / FS)} S`;
  if (!last) return 'FIRST WINDOW';
  if (!last.gate.good) return last.gate.hint;
  return last.gate.inRange ? 'GOOD' : `GOOD, BUT OUTSIDE THE VALIDATED ${GATE.range[0]}-${GATE.range[1]} BPM`;
}

function rows(now) {
  const c = filter.state(now), s = fusion.stats(), t = taps.stats(), last = pipe.last;
  const hr = r => r ? `${f1(r.bpm)} BPM   SNR ${f1(r.snrDb)} DB${last.gate.good ? '' : '   NOT GATED'}` : '-';
  return [
    ['STATUS', status()],
    ['ME-RPPG', hr(last?.model)],
    ['POS', hr(last?.pos)],
    ['BEAT FILTER', c.haveRate ? `${f1(c.bpm)} ± ${f1(c.sigmaBpm)} BPM   NEXT BEAT ± ${f0(c.sigmaPhaseMs)} MS   ${c.status.toUpperCase()}   ${c.beatsUsed} BEATS, ${c.beatsOutliers} OUTLIERS` : 'NO RATE YET'],
    ['BEAT SD', `MODEL EDGE ${f0(s.sdModel)} MS (${s.nModel})   POS ${f0(s.sdPos)} MS (${s.nPos})   POS OFFSET ${signed(s.posOffset)} MS`],
    ['TAPS', t.n ? `${t.n}   TAP - KICK ${signed(t.mean)} ± ${f0(t.sd)} MS   TAP RATE ${f1(t.bpm)} BPM` : 'TAP ON EACH PULSE YOU FEEL'],
    ['TIMING', `FACE ${f1(perf.faceMs)} MS/FRAME   MODEL ${f1(perf.modelMs)} MS/FRAME   FRAMES DROPPED ${perf.dropped}/${perf.frames}   KICKS LATE ${perf.late}`],
    ['BLINKS', `${blinkCount.both} BLINKS   ${blinkCount.left} LEFT WINKS   ${blinkCount.right} RIGHT WINKS`],
    ['MOUTH', `${f1(mouth.mar * 100)} % OPEN (TONE ABOVE ${MOUTH_OPEN * 100} %)   ${mouth.opens} OPENINGS`],
    ['CAMERA', `EXPOSURE ${exposure}`],
  ];
}

// ---- controls --------------------------------------------------------------

// Auto-exposure and white balance changes look like pulse: lock them once
// they have settled, where the camera allows it
async function lockExposure(track) {
  const caps = track.getCapabilities?.() ?? {}, set = track.getSettings(), adv = {};
  if (caps.exposureMode?.includes('manual') && set.exposureTime) Object.assign(adv, {exposureMode: 'manual', exposureTime: set.exposureTime});
  if (caps.whiteBalanceMode?.includes('manual') && set.colorTemperature) Object.assign(adv, {whiteBalanceMode: 'manual', colorTemperature: set.colorTemperature});
  if (!Object.keys(adv).length) return 'AUTO (THIS CAMERA CANNOT LOCK IT)';
  try {
    await track.applyConstraints({advanced: [adv]});
    return `LOCKED (${Object.keys(adv).filter(k => k.endsWith('Mode')).join(', ').replace(/Mode/g, '').toUpperCase()})`;
  } catch (e) {
    return `AUTO (${e.message})`;
  }
}

async function start() {
  view.startButton.disabled = true;
  const audio = createSound(window.Tone);    // inside the click, for autoplay
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {width: 640, height: 480, frameRate: 30, facingMode: 'user'}, audio: false});
    view.video.srcObject = stream;
    await view.video.play();
    const track = stream.getVideoTracks()[0], s = track.getSettings();
    camera = {label: track.label, width: s.width, height: s.height, frameRate: s.frameRate};
    view.log(`camera ${s.width}x${s.height} at ${s.frameRate} fps`);
    await workersReady;
    await new Promise(ok => setTimeout(ok, SETTLE_MS));
    exposure = await lockExposure(track);
  } catch (e) {
    view.log(`camera: ${e.message}`);
    view.startButton.disabled = false;
    return;
  }
  try {
    sound = await audio;
    view.log('sound on: a kick on each predicted beat from the first few beats on, a hi-hat on each blink, a jump when the mouth opens');
  } catch (e) {
    view.log(`sound off: ${e.message}`);
  }
  started = true;
  frameClock(view.video, onFrame);
  view.tapButton.disabled = view.resetTapsButton.disabled = view.saveButton.disabled = false;
}

function tap(t) {
  if (!started) return;
  pipe.tap(t);
  view.tapButton.classList.add('on');
  setTimeout(() => view.tapButton.classList.remove('on'), 80);
}

view.startButton.addEventListener('click', start);
view.tapButton.addEventListener('pointerdown', e => tap(e.timeStamp));
view.resetTapsButton.addEventListener('click', () => pipe.resetTaps());
// The whole session as JSON, for node test/replay.mjs
view.saveButton.addEventListener('click', () => {
  const session = pipe.session({userAgent: navigator.userAgent, camera, exposure, perf,
    savedAt: new Date().toISOString()});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(session)], {type: 'application/json'}));
  a.download = `cardiacbeats-session-${session.meta.savedAt.replace(/[:.]/g, '-')}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  view.log(`session saved: ${session.events.length} events`);
});
// Space taps. Caught on the way down (capture), before the page can
// scroll or a focused button can be pressed
const isSpace = e => e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';
for (const type of ['keydown', 'keypress', 'keyup']) {
  document.addEventListener(type, e => {
    if (!isSpace(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (type === 'keydown' && !e.repeat) tap(e.timeStamp);
  }, {capture: true, passive: false});
}

window.cardiacbeats = {pipe, filter, fusion, taps, win, perf, marks, blinks, mouth};   // for the console and tests
requestAnimationFrame(loop);
