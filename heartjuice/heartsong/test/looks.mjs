// How often the hand is looked for, and found, and what that costs the face;
// watched from outside the page, at the workers' messages. Run it with
// nothing else running.
//   hand    a drawn hand on an empty grey picture: 20 looks a second or more
//   slow    the same, and the face worker takes 36 ms a frame
//   large   the same at 1280×720, and the face worker takes 25 ms a frame
//   visit   the hand is there for 3 s, gone for 3: 15 or more while it is gone
//   person  a recorded person, no hand (pure10-01.y4m, as it is): 15 or more,
//           no hand found, and the face loses under 2 % of its frames
//   strong  the same on the synthetic face of 72 BPM
// The drawn hand is heartsling's (test/hand-video.mjs); it is not drawn into
// anybody's recording. One page after another, about two minutes.
//
// Usage: node heartjuice/heartsong/test/looks.mjs [--only hand,slow,...] [--seconds 12]
//
// SPDX-License-Identifier: GPL-3.0-only

import {access, mkdtemp, open, rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {loadavg, tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {ROOT, arg, report} from './audio.mjs';

const SECONDS = Number(arg('seconds', 12)), only = arg('only', 'hand,slow,large,visit,person,strong').split(',');
const f = (v, n = 1) => v === null ? '–' : v.toFixed(n), checks = [], add = (...c) => checks.push(c);

// In the page, before its own code: the hand worker's answers noted, the face worker's held back until faceMs after the frame was sent
function watch(faceMs) {
  const Real = window.Worker;
  window.looks = [];
  window.Worker = class extends Real {
    constructor(url, options) {
      super(url, options);
      this.kind = /hand-worker/.test(url) ? 'hand' : /face-worker/.test(url) ? 'face' : '';
      this.sentAt = 0;
      if (this.kind === 'hand') super.addEventListener('message', ({data}) => { if (data.type === 'hand') window.looks.push({at: performance.now(), found: !!data.points, ms: data.ms}); });
    }
    postMessage(data, ...rest) { if (data?.type === 'frame') this.sentAt = performance.now(); super.postMessage(data, ...rest); }
    addEventListener(type, handler, ...rest) {
      super.addEventListener(type, this.kind === 'face' && faceMs ? e => {
        const wait = e.data.type === 'face' ? this.sentAt + faceMs - performance.now() : 0;
        if (wait > 1) setTimeout(() => handler(e), wait); else handler(e);
      } : handler, ...rest);
    }
  };
}

async function looks(video, faceMs) {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`]});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 720}});
    await page.addInitScript(watch, faceMs);
    await page.goto(`http://localhost:${server.address().port}/heartjuice/heartsong/`);
    await page.click('#start');
    await page.waitForFunction(() => window.looks.length > 5, null, {timeout: 40000});
    await page.waitForTimeout(3000);
    const was = await page.evaluate(() => ({perf: {...window.heartsong.perf}, from: performance.now(), i: window.looks.length}));
    await page.waitForTimeout(1000 * SECONDS);
    const is = await page.evaluate(i => ({perf: window.heartsong.perf, to: performance.now(), looks: window.looks.slice(i), light: document.getElementById('light-hand').dataset.state}), was.i);
    const l = is.looks, gaps = l.slice(1).map((v, i) => v.at - l[i].at);
    // Looks a second after one that found a hand, and after one that did not
    const rate = found => { const d = gaps.filter((_, i) => l[i].found === found); return d.length > 5 ? 1000 * d.length / d.reduce((a, b) => a + b) : null; };
    return {withHand: rate(true), without: rate(false), found: l.filter(v => v.found).length / Math.max(1, l.length), all: 1000 * l.length / (is.to - was.from), longest: Math.max(...gaps), handMs: l.reduce((a, v) => a + v.ms, 0) / l.length,
      frames: is.perf.frames - was.perf.frames, lost: is.perf.dropped - was.perf.dropped, yielded: (is.perf.yielded ?? 0) - (was.perf.yielded ?? 0), faceMs: is.perf.faceMs, light: is.light};
  } finally { await browser.close(); }
}

const dir = await mkdtemp(join(tmpdir(), 'heartsong-')), server = await serve(ROOT);
async function drawn(name, place, w, h, seconds) {
  const grey = join(dir, `${name}-grey.y4m`), file = join(dir, `${name}.y4m`), out = await open(grey, 'w');
  await out.write(`YUV4MPEG2 W${w} H${h} F30:1 Ip A1:1 C420jpeg\n`);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Buffer.alloc(w * h, 60), Buffer.alloc(w * h / 2, 128)]);
  for (let i = 0; i < seconds * 30; i++) await out.write(frame);
  await out.close();
  execFileSync(process.execPath, [join(ROOT, 'heartjuice/heartsling/test/hand-video.mjs'), grey, file, '--seconds', String(seconds), '--place', place]);
  await rm(grey);
  return file;
}
const fixture = name => join(ROOT, 'test/fixtures/video', `${name}.y4m`);
const cases = {hand: ['outer', 0], slow: ['outer', 36], large: ['outer', 25, 1280, 720, 4.8], visit: ['visit', 0], person: ['pure10-01', 0], strong: ['strong', 0]};
try {
  for (const name of only) {
    const [what, faceMs, w = 640, h = 480, seconds = 12] = cases[name], person = name === 'person' || name === 'strong';
    if (person && await access(fixture(what)).then(() => false, () => true)) { console.log(`${name} left out: no ${what}.y4m`); continue; }
    const file = person ? fixture(what) : await drawn(name, what, w, h, seconds);
    let r;
    try { r = await looks(file, faceMs); } catch (e) { add(`${name}: the hand is looked for`, false, String(e).split('\n')[0]); continue; }
    if (!person) await rm(file);
    console.log(`${name.padEnd(7)} looks/s ${f(r.all)} (hand found ${f(r.withHand)}, none ${f(r.without)}); found in ${f(100 * r.found, 0)} %; longest gap ${f(r.longest, 0)} ms; hand ${f(r.handMs)}, face ${f(r.faceMs)} ms; face lost ${r.lost} of ${r.frames}, yielded ${r.yielded}; light "${r.light}"; load ${loadavg()[0].toFixed(0)}`);
    if (!person) add(`${name}: 20 looks a second or more with a hand in sight`, r.withHand >= 20, f(r.withHand));
    if (person || name === 'visit') add(`${name}: 15 looks a second or more while there is no hand`, r.without >= 15, f(r.without));
    if (person) add(`${name}: no hand is found where there is none, and the light says "looking"`, r.found === 0 && r.light === 'looking', `${f(100 * r.found, 0)} % of looks; "${r.light}"`);
    if (!faceMs) add(`${name}: the face loses under 2 % of its frames`, r.lost < 0.02 * r.frames, `${r.lost} of ${r.frames}`);
  }
} finally { server.close(); await rm(dir, {recursive: true}); }
process.exit(report(checks) ? 1 : 0);
