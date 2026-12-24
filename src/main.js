// The page (docs/realtime-poc-spec.md in the BeatFormer repo): browser
// glue around pipeline.js, which holds the signal path.
//
//   camera frame (capture.js) ─► face-worker (landmarks, 36×36 face crop,
//     eye openness)
//     ├─ model-worker: one ME-rPPG step per frame, in order ─► pipeline.js:
//     │  window ─► stream beats + 10 s windows ─► fusion ─►
//     │  beatfilter ─► conductor.js (chords, arpeggio) ─► sound.js: a kick
//     │  and a flash per beat, the harmony around it
//     ├─ blinks.js ─► a bell per blink, by side for a wink
//     └─ mouth aspect ratio ─► the pad's filter
//   every 80 ms ─► pose-worker (hands, shoulders, motion) ─► gestures.js ─►
//     conductor.js: how bright, how fast, how open the harmony is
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
import {createSound, preloadSound} from './sound.js';
import {Conductor} from './conductor.js';
import {Gestures, ramp} from './gestures.js';
import {View} from './view.js';

// Mouth: lip gap / mouth width at which the filter starts to open, and is
// fully open
const MOUTH_FROM = 0.03, MOUTH_TO = 0.6;
const POSE_EVERY_MS = 80;        // at least, and twice what a pose takes
const TIMBRE_MS = 100;
const SETTLE_MS = 1500;           // auto-exposure settles before it is locked
const READOUT_MS = 100;

const view = new View();
preloadSound();                  // before the workers ask for their models
const faceWorker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
const modelWorker = new Worker(new URL('./model-worker.js', import.meta.url), {type: 'module'});
// Every input is recorded, for SAVE SESSION (about 4 kB per second)
const pipe = new Pipeline({record: true});
const {filter, fusion, taps, win, marks} = pipe;
const blinks = new BlinkDetector();
const blinkCount = {both: 0, left: 0, right: 0};
const mouth = {mar: NaN, open: 0};
const gestures = new Gestures(), conductor = new Conductor();

const perf = {faceMs: NaN, modelMs: NaN, poseMs: NaN, late: 0, frames: 0, dropped: 0, modelErrors: 0};
// Face-worker results waiting for ME-rPPG's step on the same frame, oldest first
const pending = [];
let started = false, exposure = '-', sound = null, camera = null;
let faceBusy = false, lastReadout = 0, lastTimbre = 0;
let poseWorker = null, poseReady = false, poseBusy = false, lastPose = -Infinity, hands = null, sure = 0;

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
  // The pose model takes what time is left: never more than half a core
  if (poseReady && !poseBusy && captureTime - lastPose >= Math.max(POSE_EVERY_MS, 2 * (perf.poseMs || 0))) {
    poseBusy = true;
    lastPose = captureTime;
    createImageBitmap(view.video, {resizeWidth: 320, resizeQuality: 'low'}).then(bitmap =>
      poseWorker.postMessage({type: 'frame', t: captureTime, bitmap}, [bitmap]));
  }
}

// Gestures are a bonus: without the pose model the page plays on
function startPose() {
  poseWorker = new Worker(new URL('./pose-worker.js', import.meta.url), {type: 'module'});
  poseWorker.addEventListener('message', ({data}) => {
    if (data.type === 'ready') { poseReady = true; view.log('gestures ready'); }
    if (data.type === 'error') view.log(`no gestures: ${data.message}`);
    if (data.type !== 'pose') return;
    poseBusy = false;
    perf.poseMs = data.ms;
    hands = data.features?.hands ?? null;
    gestures.pose(data.features, data.diff);
  });
  poseWorker.postMessage({type: 'init'});
}

faceWorker.addEventListener('message', ({data}) => {
  if (data.type !== 'sample') return;
  faceBusy = false;
  perf.faceMs = data.ms;
  view.face(data, hands);
  gestures.face(data.box ? data.box.h / data.box.frameH : null);
  // Blinks: a bell as soon as an eye starts to close
  for (const e of blinks.push(data.t, data.eyes ?? null)) {
    if (e.type !== 'close') continue;
    blinkCount[e.eyes]++;
    sound?.bell(conductor.bell(e.eyes));
  }
  const eyes = blinks.eyes;
  gestures.brow(data.brows ?? null, eyes.left.closed || eyes.right.closed);
  // Mouth: the pad's filter, on every frame
  mouth.mar = data.mar ?? NaN;
  mouth.open = ramp(data.mar ?? 0, MOUTH_FROM, MOUTH_TO);
  sound?.mouth(mouth.open);
  // ME-rPPG's step on this frame; the pipeline gets its output in order
  pending.push(data.t);
  modelWorker.postMessage({t: data.t, crop: data.input}, data.input ? [data.input.buffer] : []);
});

// ---- per camera frame: ME-rPPG's output ------------------------------------

modelWorker.addEventListener('message', ({data}) => {
  if (data.type !== 'rppg') return;
  const t = pending.shift();
  if (t !== data.t) throw new Error('model output out of order');
  if (data.error && !perf.modelErrors++) view.log(`me-rppg: ${data.error}`);
  if (Number.isFinite(data.ms)) perf.modelMs = data.ms;
  if (pipe.sample(t, Number.isFinite(data.rppg) ? data.rppg : null, performance.now())) {
    view.log('face lost or frames dropped: the 10 s window and ME-rPPG start over, the beat filter coasts');
  }
});

// ---- per display frame: ticks, kicks, drawing ------------------------------

function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  const flashes = gestures.flashes, g = gestures.step(now);
  if (gestures.flashes > flashes) sound?.play(conductor.flash(now + 20));
  for (const tick of pipe.advance(now)) {
    // How sure the beat is: the filter's next-beat sd, less without a good window
    const c = filter.state(now), good = pipe.last?.gate.good && c.status === 'tracking';
    sure += 0.35 * ((good ? 1 : 0.35) * (1 - 0.7 * ramp(c.sigmaPhaseMs, 25, 90)) - sure);
    if (sound?.play(conductor.beat(tick, sure, g))) perf.late++;
    setTimeout(() => view.flash(), tick.tPlay - performance.now());
  }
  if (sound && now - lastTimbre >= TIMBRE_MS) {
    lastTimbre = now;
    sound.timbre(conductor.timbre(g));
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
  const h = conductor.harmony.chord, g = gestures.value, pct = v => `${f0(v * 100)} %`;
  const hr = r => r ? `${f1(r.bpm)} BPM   SNR ${f1(r.snrDb)} DB${last.gate.good ? '' : '   NOT GATED'}` : '-';
  return [
    ['STATUS', status()],
    ['ME-RPPG', hr(last?.model)],
    ['BEAT FILTER', c.haveRate ? `${f1(c.bpm)} ± ${f1(c.sigmaBpm)} BPM   NEXT BEAT ± ${f0(c.sigmaPhaseMs)} MS   ${c.status.toUpperCase()}   ${c.beatsUsed} BEATS, ${c.beatsOutliers} OUTLIERS` : 'NO RATE YET'],
    ['BEAT SD', `WINDOW EDGE ${f0(s.sdModel)} MS (${s.nModel})   STREAM ${f0(s.sdStream)} MS (${s.nStream})   STREAM OFFSET ${signed(s.streamOffset)} MS`],
    ['TAPS', t.n ? `${t.n}   TAP - KICK ${signed(t.mean)} ± ${f0(t.sd)} MS   TAP RATE ${f1(t.bpm)} BPM` : 'TAP ON EACH PULSE YOU FEEL'],
    ['TIMING', `FACE ${f1(perf.faceMs)} MS/FRAME   MODEL ${f1(perf.modelMs)} MS/FRAME   POSE ${f1(perf.poseMs)} MS   FRAMES DROPPED ${perf.dropped}/${perf.frames}   KICKS LATE ${perf.late}`],
    ['BLINKS', `${blinkCount.both} BLINKS   ${blinkCount.left} LEFT WINKS   ${blinkCount.right} RIGHT WINKS`],
    ['BROWS', `${g.brow > 0.15 ? 'RAISED' : g.brow < -0.15 ? 'FROWN' : 'AT REST'}   ${signed(g.brow * 100)}   ${gestures.flashes} RAISES`],
    ['MOUTH', `FILTER ${f0(mouth.open * 100)} % OPEN`],
    ['HARMONY', h ? `${h.name}   IN ${h.key}   ${conductor.beatsPerChord(g)} BEATS PER CHORD` : '-'],
    ['BODY', `HANDS NEAR HEAD ${pct(g.near)}   RAISED ${pct(g.raised)}   APART ${pct(g.spread)}   LEAN ${signed(g.lean * 100)}   MOTION ${pct(g.motion)}`],
    ['TENSION', `${pct(conductor.tension)}   HEART ${conductor.trend > 0.15 ? 'QUICKENING' : conductor.trend < -0.15 ? 'SLOWING' : 'STEADY'}   ${conductor.releases} RELEASES`],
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
  const audio = createSound();    // inside the click, for autoplay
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
    view.log('sound on: a kick on each predicted beat, with the harmony around it');
  } catch (e) {
    view.log(`sound off: ${e.message}`);
  }
  started = true;
  frameClock(view.video, onFrame);
  startPose();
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

// The display loop, and so the kicks, stop in a hidden tab: so does the rest
document.addEventListener('visibilitychange', () => sound?.on(!document.hidden));

window.cardiacbeats = {pipe, filter, fusion, taps, win, perf, marks, blinks, mouth, gestures, conductor,
  get sound() { return sound; }};   // for the console and tests
requestAnimationFrame(loop);
