// How often the hands are looked at, and found: a recording with a hand in
// it (hand-video.mjs) as the camera, watched from outside the page, at the
// hand worker's messages. Run it with nothing else running.
//
// Usage: node heartjuice/heartsling/test/looks.mjs [--only fast|slow|visit]    the test: hands drawn into pure10-01.y4m
//          with a hand in sight 20 looks a second or more, also when the face worker takes 36 ms a frame;
//          with none 15 or more; every shot drawn is caught and flies; the face loses under 2 % of its frames
//        node heartjuice/heartsling/test/looks.mjs <y4m>... [--seconds 20] [--face-ms 40]    only the numbers
//        --face-ms: the face worker answers no sooner than this, as on a slower machine
//
// SPDX-License-Identifier: GPL-3.0-only

import {join, dirname, resolve, basename} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {loadavg, tmpdir} from 'node:os';
import {mkdtemp, rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// In the page, before its own code: every message to and from the hand worker, noted; the face worker's answers, held back
function watch(faceMs) {
  const Real = window.Worker;
  window.looks = [];
  window.Worker = class extends Real {
    constructor(url, options) {
      super(url, options);
      Object.assign(this, {due: [], free: 0});
      this.kind = /hand-worker/.test(url) ? 'hand' : /face-worker/.test(url) ? 'face' : '';
      if (this.kind === 'hand') this.addEventListener('message', ({data}) => { if (data.type === 'hands') window.looks.push({t: data.t, at: performance.now(), n: data.hands.length, ms: data.ms}); });
    }
    // One after another: a frame is begun when the one before is done
    postMessage(data, ...rest) { if (this.kind === 'face' && data?.type === 'frame') this.due.push(this.free = Math.max(this.free, performance.now()) + faceMs); super.postMessage(data, ...rest); }
    set onmessage(f) {
      super.onmessage = this.kind === 'face' && faceMs ? e => {
        const wait = e.data.type === 'sample' ? this.due.shift() - performance.now() : 0;
        if (wait > 1) setTimeout(() => f(e), wait); else f(e);
      } : f;
    }
  };
}

export async function looks(video, {seconds = 20, faceMs = 0, path = 'heartjuice/heartsling'} = {}) {
  const server = await serve(ROOT), browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${resolve(video)}`]});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 720}});
    await page.addInitScript(watch, faceMs);
    await page.goto(`http://localhost:${server.address().port}/${path}/`);
    await page.click('#start');
    await page.waitForFunction(() => window.looks.length > 5, null, {timeout: 40000});
    await page.waitForTimeout(3000);
    const before = await page.evaluate(() => ({...window.heartsling.perf, from: performance.now(), i: window.looks.length}));
    await page.waitForTimeout(1000 * seconds);
    const r = await page.evaluate(i => ({perf: window.heartsling.perf, to: performance.now(), looks: window.looks.slice(i)}), before.i);
    const span = (r.to - before.from) / 1000, l = r.looks, gaps = l.slice(1).map((v, i) => v.at - l[i].at).sort((a, b) => a - b);
    // Looks a second right after a hand was found, and while none is: 1 / the mean time to the next look
    const rate = has => { const d = l.slice(1).flatMap((v, i) => (l[i].n > 0) === has ? [v.at - l[i].at] : []); return d.length > 10 ? 1000 * d.length / d.reduce((a, b) => a + b) : null; };
    return {perSecond: l.length / span, withHand: rate(true), without: rate(false), found: l.filter(v => v.n).length / l.length, longest: gaps.at(-1), handMs: l.reduce((a, v) => a + v.ms, 0) / l.length,
      frames: r.perf.frames - before.frames, dropped: r.perf.dropped - before.dropped, yielded: r.perf.yielded - before.yielded, faceMs: r.perf.faceMs,
      catches: r.perf.catches - before.catches, launches: r.perf.launches - before.launches, seconds: span};
  } finally { await browser.close(); server.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const word = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
  const arg = (name, fallback) => Number(word(name, fallback)), f = (v, n = 1) => v === null || v === undefined ? '–' : v.toFixed(n);
  const line = (name, r) => `${name.padEnd(10)} looks/s ${f(r.perSecond)} (hand found ${f(r.withHand)}, none ${f(r.without)}); hand in ${f(100 * r.found, 0)} % of looks; longest gap ${f(r.longest, 0)} ms; hands ${f(r.handMs)}, face ${f(r.faceMs)} ms; `
    + `face lost ${r.dropped} of ${r.frames}, yielded ${r.yielded}; ${r.catches} catches, ${r.launches} launches in ${f(r.seconds, 0)} s; load ${loadavg()[0].toFixed(0)}`;
  const videos = process.argv.slice(2).filter(a => a.endsWith('.y4m')), path = word('path', 'heartjuice/heartsling');
  for (const video of videos) console.log(line(basename(video, '.y4m'), await looks(video, {seconds: arg('seconds', 20), faceMs: arg('face-ms', 0), path})));
  if (!videos.length) {
    const dir = await mkdtemp(join(tmpdir(), 'heartsling-')), only = word('only');
    let failed = 0;
    const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${detail})`); };
    try {
      for (const [name, place, faceMs] of [['fast', 'outer', 0], ['slow', 'outer', 36], ['visit', 'visit', 0]]) {
        if (only && only !== name) continue;
        const file = join(dir, `${place}.y4m`);
        execFileSync(process.execPath, [join(ROOT, 'heartjuice/heartsling/test/hand-video.mjs'), join(ROOT, 'test/fixtures/video/pure10-01.y4m'), file, '--seconds', '24', '--place', place]);
        let r;
        try { r = await looks(file, {seconds: 14.4, faceMs, path}); } catch (e) { check(`${name}: the hands are looked for`, false, String(e).split('\n')[0]); continue; }
        console.log(line(name, r));
        // In 14.4 s, six shots of 2.4 s; one may be cut by the start or the end
        if (name === 'visit') check('visit: 15 looks a second or more while there is no hand', r.without >= 15, f(r.without));
        else check(`${name}: every shot is caught and flies`, Math.min(r.catches, r.launches) >= 5 && Math.max(r.catches, r.launches) <= 7, `${r.catches} catches, ${r.launches} launches of 6`);
        check(`${name}: 20 looks a second or more with a hand in sight`, r.withHand >= 20, f(r.withHand));
        if (!faceMs) check(`${name}: the face loses under 2 % of its frames`, r.dropped < 0.02 * r.frames, `${r.dropped} of ${r.frames}`);
      }
    } finally { await rm(dir, {recursive: true}); }
    process.exitCode = failed ? 1 : 0;
  }
}
