// Tier-1 signal fixtures under Node: the shared checks in tier1.js, plus,
// while heartbeat.js exists, the OpenCV reference: the working tree's rppg
// must reproduce the v0.1.0 goldens exactly (at their stored 7 significant
// digits) without growing the wasm heap.
//
// Usage: node test/tier1.mjs

import {readFile, access} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {loadOpenCv} from './load-opencv.mjs';
import {runTier1, loadSignalFixtures} from './tier1.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'test', 'fixtures', 'signal');

export function loadFixtures() {
  return loadSignalFixtures(async name => JSON.parse(await readFile(join(FIXTURES, `${name}.json`), 'utf8')));
}

// Window of a fixture as the estimators see it
export function windowOf(fixture, end, length) {
  const start = end - length + 1;
  const rescan = new Set(fixture.rescan);
  return {
    t: fixture.t.slice(start, end + 1),
    rgb: fixture.rgb.slice(start, end + 1),
    rescan: fixture.t.slice(start, end + 1).map((_, i) => rescan.has(start + i)),
  };
}

async function referenceOpenCv(fixtures) {
  const cv = await loadOpenCv();
  const {Heartbeat} = await import(pathToFileURL(join(ROOT, 'heartbeat.js')));
  const hb = new Heartbeat('webcam', 'canvas', '', 30, 6, 250);
  hb.overlayMask = new cv.Mat(480, 640, cv.CV_8UC1);
  hb.face = new cv.Rect(220, 120, 200, 240);
  let bpm = null, detrendedG = null;
  hb.addEventListener('bpm', e => { bpm = e.detail.bpm; });
  hb.detrend = function (signal, lambda) {
    Heartbeat.prototype.detrend.call(this, signal, lambda);
    detrendedG = Array.from({length: signal.rows}, (_, i) => signal.data32F[i * 3 + 1]);
  };
  const heapTop = () => { const p = cv._malloc(4 << 20); cv._free(p); return p; };
  const log = console.log;
  const results = [];
  let top0 = null;
  for (const f of fixtures) {
    let mismatches = 0, sameBpm = true;
    for (const w of f.expected.windows) {
      const {t, rgb, rescan} = windowOf(f, w.end, f.expected.window);
      Object.assign(hb, {signal: rgb, timestamps: t, rescan});
      console.log = () => {};
      hb.rppg();
      console.log = log;
      top0 ??= heapTop();
      sameBpm &&= bpm === w.bpm;
      mismatches += detrendedG.filter((v, i) => Number(v.toPrecision(7)) !== w.detrendedG[i]).length;
    }
    results.push({name: `opencv reference ${f.name}`, pass: sameBpm && mismatches === 0,
      value: `${mismatches} detrended samples differ, bpm ${sameBpm ? 'identical' : 'differs'}`});
  }
  const growth = heapTop() - top0;
  results.push({name: 'opencv reference wasm heap flat', pass: growth <= 0, value: `${growth} B over ${fixtures.length * 13} windows`});
  hb.overlayMask.delete();
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fixtures = await loadFixtures();
  const {results, digest} = runTier1(fixtures);
  if (await access(join(ROOT, 'heartbeat.js')).then(() => true, () => false)) results.push(...await referenceOpenCv(fixtures));
  for (const r of results) console.log(`${r.pass ? 'PASS' : r.known ? 'KNOWN' : 'FAIL'}  ${r.name}  (${r.value})${r.known ? `  [known: ${r.known}]` : ''}`);
  const failed = results.filter(r => !r.pass && !r.known).length;
  console.log(`${failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`}; output digest ${digest}`);
  process.exit(failed ? 1 : 0);
}
