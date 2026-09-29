// Demo page: the engine, the metrics panel and the Tone.js adapter.
//
// URL flags: detector=auto|blaze|haar, worker=0 (detect on the main
// thread), method=green|pos|chrom, compat=1 (v0.1.0 estimator),
// clock=raw|hold|ema|kalman, trackdelay=<ms> (else the last value set on
// this browser), unreliable=0 (the clock ignores unreliable beats),
// blink=0|ear|shape (blinks play a closed hi-hat; on by default, from the
// eye aspect ratio), selftest=1 (run the self-test on load), record=1
// (whole-run percentiles).

import {HeartRateEngine, DEFAULT_FLAGS} from './cardiacbeats.js';
import {Panel} from './panel.js';
import {TRACK_DELAY_KEY, TRACK_DELAY_RANGE} from './panel-clock.js';
import {connectTone, connectBlinks} from './tone-adapter.js';

const params = new URLSearchParams(location.search);
// Track Delay: the URL, else this browser's last setting (a convenience)
let stored = null;
try { stored = localStorage.getItem(TRACK_DELAY_KEY); } catch {}
const delay = Number(params.get('trackdelay') ?? stored ?? 0);
const flags = {
  detector: params.get('detector') || DEFAULT_FLAGS.detector,
  worker: params.get('worker') !== '0',
  method: params.get('method') || DEFAULT_FLAGS.method,
  compat: params.get('compat') === '1',
  clock: params.get('clock') || DEFAULT_FLAGS.clock,
  trackDelayMs: Number.isFinite(delay) ? Math.max(TRACK_DELAY_RANGE[0], Math.min(TRACK_DELAY_RANGE[1], Math.round(delay))) : 0,
  unreliable: params.get('unreliable') !== '0',
  blink: {0: false, shape: 'shape'}[params.get('blink')] ?? DEFAULT_FLAGS.blink,
};
const budgets = await (await fetch(matchMedia('(pointer: coarse)').matches ? 'budgets/phone.json' : 'budgets/desktop.json')).json();
const video = document.getElementById('webcam');
const hr = new HeartRateEngine({video, keepAll: params.has('record'), ...flags});
window.hr = hr;

// The TRUE row of the phase strip, when the harness serves a synthetic face
const truth = () => window.__fixture?.truth.beatTimes(performance.now() + 5000);
const panel = new Panel(document.getElementById('panel'), hr, {video, budgets, flags, defaults: DEFAULT_FLAGS, truth,
  onStart: start, onSelfTest: selfTest});
window.panel = panel;
hr.addEventListener('log', e => panel.log(e.detail.message));
commitHash().then(hash => { if (hash) panel.setHash(hash); });
if (!crossOriginIsolated) panel.log('not cross-origin isolated: timers are coarse');

// Short commit hash, when the server exposes .git (test/serve.mjs does)
async function commitHash() {
  try {
    const head = (await (await fetch('.git/HEAD')).text()).trim();
    const hash = head.startsWith('ref: ') ? (await (await fetch(`.git/${head.slice(5)}`)).text()).trim() : head;
    return /^[0-9a-f]{40}$/.test(hash) ? hash.slice(0, 7) : null;
  } catch {
    return null;
  }
}

// START: one user gesture opens the camera and starts the audio
async function start() {
  panel.startButton.disabled = true;
  const audio = window.Tone ? Tone.start() : Promise.reject(new Error('Tone.js not loaded'));
  try {
    await hr.start(await navigator.mediaDevices.getUserMedia({
      video: {width: 640, height: 480, frameRate: 30, facingMode: 'user'}, audio: false}));
    panel.log('camera started');
  } catch (e) {
    panel.log(`camera: ${e.message}`);
    panel.startButton.disabled = false;
    return;
  }
  try {
    await audio;
    connectTone(hr, Tone);
    panel.log(`audio on: a kick on each ${hr.flags.clock === 'raw' ? 'predicted beat' : 'tick'}`);
    if (hr.flags.blink) {
      connectBlinks(hr, Tone);
      panel.log('blinks on: a closed hi-hat on each blink, pitched by side for a wink');
    }
  } catch (e) {
    panel.log(`audio off: ${e.message}`);
  }
}

// SELFTEST: tier 1 and 12 s of the synthetic face, one line per test
async function selfTest() {
  panel.selfTestButton.disabled = true;
  panel.log('self-test running (12 s)');
  const {results, metrics} = await hr.selfTest({budgets});
  window.selfTestResult = {results, metrics};
  for (const r of results) panel.log(`${r.pass ? 'PASS' : r.known ? 'KNOWN' : 'FAIL'} ${r.name} (${r.value})`);
  const failed = results.filter(r => !r.pass && !r.known).length;
  panel.log(`self-test: ${results.length - failed} of ${results.length} passed`);
  panel.offer('JSON', JSON.stringify({userAgent: navigator.userAgent, flags, results, metrics}, null, 2));
  panel.selfTestButton.disabled = false;
}

if (params.get('selftest') === '1') selfTest();
