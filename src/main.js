// The page (docs/realtime-poc-spec.md in the BeatFormer repo): browser
// glue around pipeline.js, which holds the signal path.
//
//   camera frame (capture.js) ─► face-worker (landmarks, 36×36 face crop,
//     eye openness)
//     ├─ by a port of its own ─► model-worker: one ME-rPPG step per frame,
//     │  in order ─► pipeline.js: window ─► stream beats + 10 s windows ─►
//     │  fusion ─► beatfilter ─► conductor.js (chords, arpeggio) ─►
//     │  sound.js: a kick per beat from the first good window on, the
//     │  harmony around it
//     ├─ the pulse map of the crop ─► view.js
//     ├─ blinks.js ─► a bell per blink, by side for a wink
//     └─ mouth aspect ratio ─► the pad's filter
//   every 80 ms ─► pose-worker (hands, shoulders, motion) ─► gestures.js ─►
//     conductor.js: how bright, how fast, how open the harmony is; and
//     as each gesture begins, its own notes at once and a new chord on
//     the next kick
//   whatever you do is also drawn at once, as pixel art over the camera
//     (view.js, sprites.js): tears, the mouth, chevrons, sparks, pops
//   camera frame ─► hand-worker (pinches) ─► pipeline.js: a tap that also
//     sets the kicks' offset, kept in localStorage
//
// The page shows the camera and the pulse map; the rest is behind the
// question mark. Space (or the TAP button) on each pulse you feel scores
// tap − kick.
//
// SPDX-License-Identifier: GPL-3.0-only

import {frameClock, hiddenTicks} from './capture.js';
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
const POSE_EVERY_MS = 30;        // at least, and twice what a pose takes: every frame where a pose takes under 17 ms, else every other
const HAND_IDLE_MS = 60;         // between looks for a hand while none is in sight: every other frame
// Every frame goes on this long after a hand was last seen: one may be lost for a frame or two mid-pinch. No
// longer: while every frame goes to the hand worker, the face worker misses about 2 % of its own
const HAND_KEEP_MS = 600;
const PINCH_NOTE_MS = 2500;      // a pinch's count stays in the corner this long
const OFFSET_KEY = 'cardiacbeats.offset';
const TIMBRE_MS = 30;
const SETTLE_MS = 1500;           // auto-exposure settles before it is locked
const READOUT_MS = 100;

const view = new View();
preloadSound();                  // before the workers ask for their models
const faceWorker = new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'});
const modelWorker = new Worker(new URL('./model-worker.js', import.meta.url), {type: 'module'});
// The face worker's crops go straight to the model worker
const crops = new MessageChannel();
modelWorker.postMessage({port: crops.port2}, [crops.port2]);
// localStorage throws where storage is blocked: then the offset lasts the visit
const stored = {
  get: () => { try { return localStorage.getItem(OFFSET_KEY); } catch { return null; } },
  set: v => { try { v === null ? localStorage.removeItem(OFFSET_KEY) : localStorage.setItem(OFFSET_KEY, v); } catch { /* blocked */ } },
};
const offsetAtStart = Number(stored.get()) || 0;
// Every input is recorded, for SAVE THE SESSION (about 4 kB per second)
const pipe = new Pipeline({record: true, offset: offsetAtStart});
const {filter, fusion, taps, win, marks, calibration} = pipe;
const blinks = new BlinkDetector();
const blinkCount = {both: 0, left: 0, right: 0};
const mouth = {mar: NaN, open: 0};
const gestures = new Gestures(), conductor = new Conductor();

// lag: from a frame's capture to the callback that brings it (camera), to its posting to the workers (post), and
// to the face worker's answer (face), ms, smoothed
const perf = {faceMs: NaN, modelMs: NaN, poseMs: NaN, handMs: NaN, late: 0, frames: 0, dropped: 0, modelErrors: 0,
  lag: {camera: 0, post: 0, face: 0}, handEvery: 0};
const lagged = (k, t) => { perf.lag[k] += 0.05 * (performance.now() - t - perf.lag[k]); };
let started = false, exposure = '-', clock = '-', sound = null, camera = null;
let faceBusy = false, lastReadout = 0, lastTimbre = 0;
let poseWorker = null, poseReady = false, poseBusy = false, lastPose = -Infinity, sure = 0;
let handAt = 0;                  // capture time of the hand worker's last frame
let pinchGapNow = null;          // thumb to index, in palm sizes, for the readout
let handWorker = null, handReady = false, handBusy = false, handSeenAt = -Infinity, lastHand = -Infinity;

const ready = name => worker => new Promise((ok, fail) => worker.addEventListener('message', ({data}) => {
  if (data.type === 'ready') { view.log(`${name} ready${data.threads ? ` (${data.threads} threads)` : ''}`); ok(); }
  if (data.type === 'error') { view.log(`${name}: ${data.message}`); fail(new Error(data.message)); }
}));
// Each model's sounds join as it is ready; a failure is in the log
// The pose and hand models load behind the face's, before START is pressed
let faceReady = false, audio = null, pinchNote = {until: -Infinity, text: ''};
ready('face landmarker')(faceWorker).then(() => { faceReady = true; }, () => {}).then(startPose);
ready('me-rppg')(modelWorker).catch(() => {});
faceWorker.postMessage({type: 'init', port: crops.port1}, [crops.port1]);
if (!crossOriginIsolated) view.log('not cross-origin isolated: coarse timers');

// ---- per camera frame ------------------------------------------------------

function onFrame({captureTime, clock: c}) {
  clock = c;
  if (!faceReady) return;
  perf.frames++;
  // One frame in the worker at a time; a dropped frame is interpolated over
  if (faceBusy) { perf.dropped++; return; }
  faceBusy = true;
  lagged('camera', captureTime);
  // The pose model takes what time is left: never more than half a core
  const pose = poseReady && !poseBusy && captureTime - lastPose >= Math.max(POSE_EVERY_MS, 2 * (perf.poseMs || 0));
  // Pinches are timed between frames: every frame while a hand is in sight
  const hand = handReady && !handBusy && captureTime - lastHand >= (captureTime - handSeenAt < HAND_KEEP_MS ? 0 : HAND_IDLE_MS);
  if (pose) [poseBusy, lastPose] = [true, captureTime];
  if (hand) [handBusy, lastHand] = [true, captureTime];
  // The video is read once: the other workers get clones of that picture
  // (a second read of the video in the same frame held the face worker up)
  createImageBitmap(view.video).then(bitmap => {
    if (pose) poseWorker.postMessage({type: 'frame', t: captureTime, bitmap});
    if (hand) handWorker.postMessage({t: captureTime, bitmap});
    faceWorker.postMessage({type: 'frame', t: captureTime, bitmap}, [bitmap]);
    lagged('post', captureTime);
  });
}

// Gestures are a bonus: without the pose model the page plays on. The
// hand worker starts once this one has loaded: two workers fetching
// MediaPipe's wasm at once abort one of the streamed compilations
function startPose() {
  poseWorker = new Worker(new URL('./pose-worker.js', import.meta.url), {type: 'module'});
  poseWorker.addEventListener('message', ({data}) => {
    if (data.type === 'ready') { poseReady = true; view.log('gestures ready'); }
    if (data.type === 'error') view.log(`no gestures: ${data.message}`);
    if (data.type === 'ready' || data.type === 'error') startHands();
    if (data.type !== 'pose') return;
    poseBusy = false;
    perf.poseMs = data.ms;
    gestures.pose(data.features, data.diff);
    view.hands(data.features?.hands ?? null);
    react(performance.now());
  });
  poseWorker.postMessage({type: 'init'});
}

// Pinches are a bonus too. Each is a tap; a run of them sets the kicks'
// offset (taps.js), which is kept for the next visit
function startHands() {
  handWorker = new Worker(new URL('./hand-worker.js', import.meta.url), {type: 'module'});
  handWorker.addEventListener('message', ({data}) => {
    if (data.type === 'ready') { handReady = true; view.log('pinches ready'); }
    if (data.type === 'error') view.log(`no pinches: ${data.message}`);
    if (data.type !== 'hands') return;
    handBusy = false;
    if (data.seen) handSeenAt = lastHand;
    gestures.fingers(data.spread);
    pinchGapNow = data.gap;
    // Each hand whose fingers go apart: its notes, and its sprites on that hand
    for (const p of data.spreads) {
      const now = performance.now();
      sound?.play(conductor.gesture('spread', now, gestures.target), true);
      view.react('spread', now, p);
    }
    perf.handMs = data.ms;
    perf.handEvery += 0.1 * (Math.min(1000, lastHand - handAt) - perf.handEvery);
    handAt = lastHand;
    // A pinch begins: at once a crash where the hand is on the picture, and a pop with the count it will have
    for (const p of data.touches) {
      const now = performance.now();
      sound?.crash({amp: 0.175, pan: 0.6 * (1 - 2 * p.x)});
      view.pinch(p, calibration.count(now), false, now);
    }
    // A frame or two later it is timed: what it did to the kicks
    for (const p of data.pinches) {
      const {n, of, set} = pipe.pinch(p.t), now = performance.now();
      pinchNote = {until: now + PINCH_NOTE_MS, text: !n ? 'PINCH: WAIT FOR THE KICK' : n < of ? `PINCH ${n} OF ${of}`
        : set ? `PINCH ${n}: THE KICK IS ON YOUR PULSE (${signed(calibration.offset)} MS)` : `PINCH ${n}: TOO UNEVEN, KEEP TO YOUR PULSE`};
      view.wait(pinchNote.text);
      if (!set) continue;
      stored.set(calibration.offset.toFixed(1));
      view.log(`pinch sync: kicks ${signed(calibration.offset)} ms from the beat`);
      // It set the kicks: a larger burst; the first time in a run, three notes too
      view.pinch(p, n, true, now);
      if (n === of) sound?.play(conductor.flash(now, gestures.target), true);
    }
  });
  handWorker.postMessage({type: 'init'});
}

faceWorker.addEventListener('message', ({data}) => {
  if (data.type !== 'sample') return;
  faceBusy = false;
  perf.faceMs = data.ms;
  lagged('face', data.t);
  const now = performance.now();
  // Mouth: the pad's filter, on every frame, and its outline on the picture
  mouth.mar = data.mar ?? NaN;
  mouth.open = ramp(data.mar ?? 0, MOUTH_FROM, MOUTH_TO);
  sound?.mouth(mouth.open);
  view.face(data.points ?? null, data.frame, mouth.open, now);
  if (data.map && !document.hidden) view.map(data.map);
  gestures.face(data.faceHeight ?? null);
  // Blinks: a bell and a tear as soon as an eye starts to close
  for (const e of blinks.push(data.t, data.eyes ?? null)) {
    if (e.type !== 'close') continue;
    blinkCount[e.eyes]++;
    sound?.bell(conductor.bell(e.eyes));
    view.react('tear', now, e.eyes);
  }
  const eyes = blinks.eyes;
  gestures.brow(data.brows ?? null, eyes.left.closed || eyes.right.closed);
  react(now);
});

// A gesture begins: its notes and its sprites, as its worker's answer
// arrives, not a display frame later
function react(now) {
  for (const name of gestures.take()) {
    // A hand's own: 'near0', 'raised1'
    const hand = /\d$/.test(name) ? Number(name.at(-1)) : undefined, kind = name.replace(/\d$/, '');
    sound?.play(kind === 'brow' ? conductor.flash(now, gestures.target) : conductor.gesture(kind, now, gestures.target), true);
    view.react(kind === 'brow' ? 'browUp' : kind, now, hand);
  }
}

// ---- per camera frame: ME-rPPG's output ------------------------------------

modelWorker.addEventListener('message', ({data}) => {
  if (data.type !== 'rppg') return;
  if (data.error && !perf.modelErrors++) view.log(`me-rppg: ${data.error}`);
  if (Number.isFinite(data.ms)) perf.modelMs = data.ms;
  if (pipe.sample(data.t, Number.isFinite(data.rppg) ? data.rppg : null, performance.now())) {
    view.log('face lost or frames dropped: the 10 s window and ME-rPPG start over, the beat filter coasts');
  }
});

// ---- per display frame: ticks, kicks, drawing ------------------------------

// The music's step: kicks and what hangs from them, gestures, timbre. Per
// display frame in sight; out of sight on the worker's ticks (capture.js),
// so the page plays on in a background tab
function play(now) {
  const g = gestures.step(now);
  for (const tick of pipe.advance(now)) {
    // How sure the beat is: the filter's next-beat sd, less without a good window
    const c = filter.state(now), good = pipe.last?.gate.good && c.status === 'tracking';
    sure += 0.35 * ((good ? 1 : 0.35) * (1 - 0.7 * ramp(c.sigmaPhaseMs, 25, 90)) - sure);
    const events = conductor.beat(tick, sure, g);
    if (sound?.play(events)) perf.late++;
    if (events.some(e => e.release)) view.react('still', now);
  }
  if (sound && now - lastTimbre >= TIMBRE_MS) {
    lastTimbre = now;
    sound.timbre(conductor.timbre(g));
  }
}

function loop() {
  requestAnimationFrame(loop);
  if (document.hidden) return;
  const now = performance.now();
  play(now);
  view.draw(now);
  const readout = now - lastReadout >= READOUT_MS;
  if (readout) {
    lastReadout = now;
    view.wait(now < pinchNote.until ? pinchNote.text : waiting());
  }
  // Behind the question mark
  if (!view.infoOpen) return;
  view.timeline(now, marks);
  if (readout) view.readout(rows(now));
}

const f1 = v => Number.isFinite(v) ? v.toFixed(1) : '-';
const f0 = v => Number.isFinite(v) ? Math.round(v).toString() : '-';
const signed = v => Number.isFinite(v) ? (v >= 0 ? '+' : '') + Math.round(v) : '-';

// From START to the first kick: how long until the first 10 s window is
// full (it starts over when the face is lost); a full window that fails the
// gate has no time to give, only what helps
function waiting() {
  if (!started || pipe.solid) return null;
  const s = Math.ceil((LENGTH - win.t.length) / FS);
  return s > 0 ? `DETECTING HEARTBEAT ${s} S` : 'DETECTING HEARTBEAT: SIT STILL AND FACE A LIGHT';
}

function status() {
  const last = pipe.last;
  if (!started) return 'PRESS START (CAMERA AND SOUND)';
  if (!pipe.face) return 'NO FACE';
  if (!win.full) return `WARMING UP: ${Math.ceil((LENGTH - win.t.length) / FS)} S`;
  if (!last) return 'FIRST WINDOW';
  if (!last.gate.good) return `${last.gate.hint}${pipe.solid ? '' : ' (NO KICK YET)'}`;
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
    ['PINCH SYNC', `KICKS ${signed(calibration.offset)} MS FROM THE BEAT   ${calibration.run.length} PINCHES IN THIS RUN   THUMB TO INDEX ${pinchGapNow === null ? 'NO HAND' : `${pinchGapNow.toFixed(2)} PALMS`}`],
    ['TIMING', `FACE ${f1(perf.faceMs)} MS/FRAME   MODEL ${f1(perf.modelMs)} MS/FRAME   POSE ${f1(perf.poseMs)} MS   HAND ${f1(perf.handMs)} MS, EVERY ${f0(perf.handEvery)} MS   FRAMES DROPPED ${perf.dropped}/${perf.frames}   CAPTURE TO FACE ${f0(perf.lag.face)} MS   KICKS LATE ${perf.late}`],
    ['BLINKS', `${blinkCount.both} BLINKS   ${blinkCount.left} LEFT WINKS   ${blinkCount.right} RIGHT WINKS   EYES OPEN: LEFT ${f0(100 * blinks.state().left.n)} %   RIGHT ${f0(100 * blinks.state().right.n)} %`],
    ['BROWS', `${g.brow > 0.15 ? 'RAISED' : g.brow < -0.15 ? 'FROWN' : 'AT REST'}   ${signed(g.brow * 100)}   ${gestures.flashes} RAISES`],
    ['MOUTH', `FILTER ${f0(mouth.open * 100)} % OPEN`],
    ['HARMONY', h ? `${h.name}   IN ${h.key}   ${conductor.beatsPerChord(g)} BEATS PER CHORD` : '-'],
    ['BODY', `HANDS NEAR HEAD ${pct(g.near)}   RAISED ${pct(g.raised)}   FINGERS APART ${pct(g.spread)}   LEAN ${signed(g.lean * 100)}   MOTION ${pct(g.motion)}`],
    ['TENSION', `${pct(conductor.tension)}   HEART ${conductor.trend > 0.15 ? 'QUICKENING' : conductor.trend < -0.15 ? 'SLOWING' : 'STEADY'}   ${conductor.releases} RELEASES`],
    ['CAMERA', `EXPOSURE ${exposure}   FRAME TIMES: ${clock.toUpperCase()}`],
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

// One click: the pad comes in as soon as the sound engine runs; the bells,
// the mouth and the gestures as their models are ready; the kick on the
// first window that passes the gate (pipeline.js)
async function start() {
  view.startButton.disabled = true;
  // Inside the click, for autoplay; once, however often the camera is retried
  audio ??= createSound().then(s => {
    sound = s;
    sound.play(conductor.open(performance.now() + 50));
    view.log('sound on: the pad now, each sound as its model is ready, the kick on the first good window');
  }, e => view.log(`sound off: ${e.message}`));
  let track;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {width: 640, height: 480, frameRate: 30, facingMode: 'user'}, audio: false});
    view.video.srcObject = stream;
    await view.video.play();
    track = stream.getVideoTracks()[0];
    const s = track.getSettings();
    camera = {label: track.label, width: s.width, height: s.height, frameRate: s.frameRate};
    view.log(`camera ${s.width}x${s.height} at ${s.frameRate} fps`);
  } catch (e) {
    view.log(`camera: ${e.message}`);
    view.startButton.textContent = `NO CAMERA (${e.message}). TRY AGAIN`;
    view.startButton.disabled = false;
    return;
  }
  started = true;
  view.startButton.hidden = true;
  document.body.classList.add('live');
  frameClock(view.video, onFrame);
  view.tapButton.disabled = view.resetTapsButton.disabled = view.saveButton.disabled = false;
  await new Promise(ok => setTimeout(ok, SETTLE_MS));
  exposure = await lockExposure(track);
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
view.resetSyncButton.addEventListener('click', () => {
  calibration.offset = 0;
  calibration.run = [];
  stored.set(null);
});
// The whole session as JSON, for node test/replay.mjs
view.saveButton.addEventListener('click', () => {
  const session = pipe.session({userAgent: navigator.userAgent, camera, exposure, clock, perf, offset: offsetAtStart,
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

// A browser may suspend the sound of a hidden tab: back in sight, it resumes
document.addEventListener('visibilitychange', () => { if (!document.hidden) sound?.on(true); });
hiddenTicks(play);

window.cardiacbeats = {view, pipe, filter, fusion, taps, calibration, win, perf, marks, blinks, mouth, gestures, conductor,
  get sound() { return sound; }};   // for the console and tests
requestAnimationFrame(loop);
