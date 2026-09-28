// Write v0.1.0 golden outputs into each tier-1 signal fixture.
//
// Runs the unmodified `rppg()` from tag v0.1.0 (read with `git show`) against
// the pinned OpenCV.js 3.4.20 under Node, on 181-sample windows (the v0.1.0
// buffer length) ending every 30 samples. Records the detrended G channel and
// the BPM of each window.
//
// Run once. Re-running needs a ledger entry in spec.md saying why.
//
// Usage: node test/make-golden.mjs

import {readFile, writeFile, readdir, mkdtemp} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'test', 'fixtures', 'signal');
const WINDOW = 181;
const STRIDE = 30;

const cv = createRequire(import.meta.url)(join(ROOT, 'vendor', 'opencv.js@3.4.20', 'opencv.js'));
await new Promise(resolve => { if (cv.Mat) resolve(); else cv.onRuntimeInitialized = resolve; });
globalThis.cv = cv;

const source = execFileSync('git', ['show', 'v0.1.0:heartbeat.js'], {cwd: ROOT});
const tmp = await mkdtemp(join(tmpdir(), 'cardiacbeats-golden-'));
await writeFile(join(tmp, 'heartbeat.js'), source);
const {Heartbeat} = await import(pathToFileURL(join(tmp, 'heartbeat.js')));

// A Heartbeat with just the state rppg() reads, and detrend tapped
function makeEstimator() {
  const hb = new Heartbeat('webcam', 'canvas', '', 30, 6, 250);
  hb.overlayMask = new cv.Mat(480, 640, cv.CV_8UC1);
  hb.face = new cv.Rect(220, 120, 200, 240);
  hb.detrend = function (signal, lambda) {
    Heartbeat.prototype.detrend.call(this, signal, lambda);
    this.detrendedG = Array.from({length: signal.rows}, (_, i) => signal.data32F[i * 3 + 1]);
  };
  return hb;
}

const log = console.log;
for (const file of (await readdir(FIXTURES)).filter(f => f.endsWith('.json')).sort()) {
  const path = join(FIXTURES, file);
  const fixture = JSON.parse(await readFile(path, 'utf8'));
  const rescan = new Set(fixture.rescan);
  const expected = [];
  for (let end = WINDOW - 1; end < fixture.t.length; end += STRIDE) {
    const start = end - WINDOW + 1;
    const hb = makeEstimator();
    hb.signal = fixture.rgb.slice(start, end + 1);
    hb.timestamps = fixture.t.slice(start, end + 1);
    hb.rescan = hb.timestamps.map((_, i) => rescan.has(start + i));
    console.log = () => {};
    hb.rppg();
    console.log = log;
    expected.push({
      end,
      bpm: hb.stats.bpm,
      binBpm: hb.stats.bpmResolution,
      detrendedG: hb.detrendedG.map(v => Number(v.toPrecision(7))),
    });
    hb.overlayMask.delete();
  }
  fixture.expected = {source: 'v0.1.0 rppg, OpenCV.js 3.4.20, float32', window: WINDOW, stride: STRIDE, windows: expected};
  await writeFile(path, JSON.stringify(fixture) + '\n');
  log(`${file}: ${expected.length} windows, bpm ${expected.map(e => e.bpm.toFixed(1)).join(' ')}`);
}
