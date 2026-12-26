// Does the beat stay with the heart? The page on strong.y4m (72 a minute)
// for 75 s: every beat's rate, the interval before it, how far ahead it was
// known, and the window it came from.
//
// Usage: node heartjuice/heartsling/test/steady.mjs [--seconds 75] [--video <y4m>] [--bpm 72]
//
// SPDX-License-Identifier: GPL-3.0-only

import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const video = resolve(arg('video', join(ROOT, 'test/fixtures/video/strong.y4m'))), bpm = Number(arg('bpm', 72));
const server = await serve(ROOT), browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`]});
const page = await browser.newPage({viewport: {width: 1280, height: 720}});
await page.goto(`http://localhost:${server.address().port}/heartjuice/heartsling/`);
await page.evaluate(() => {
  const {heart, face} = window.heartsling, commit = heart.commit.bind(heart), update = face.pipe.update.bind(face.pipe);
  window.beats = []; window.windows = [];
  heart.commit = (b, now) => { window.beats.push({...b, now}); return commit(b, now); };
  face.pipe.update = () => { update(); const l = face.pipe.last; window.windows.push({bpm: l.model.bpm, snr: l.model.snrDb, good: l.gate.good}); };
});
await page.click('#start');
await page.waitForTimeout(1000 * Number(arg('seconds', 75)));
const {beats, windows, perf, latency} = await page.evaluate(() => ({beats: window.beats, windows: window.windows, perf: window.heartsling.perf, latency: window.heartsling.sound?.latency?.() ?? null}));
await browser.close();
server.close();
const f = (a, n = 0) => a.map(v => v.toFixed(n)).join(' ');
const rates = beats.map(b => b.bpm), between = beats.slice(1).map((b, i) => 60000 / (b.t - beats[i].t)), off = a => a.filter(v => Math.abs(v - bpm) > 5).length;
console.log(`windows (* failed the gate): ${windows.map(w => w.bpm.toFixed(0) + (w.good ? '' : '*')).join(' ')}`);
console.log(`filter's rate: ${f(rates)}\nfrom beat to beat: ${f(between)}`);
console.log(`first beat ${(beats[0].t - beats[0].now).toFixed(0)} ms ahead; the nearest ${Math.min(...beats.map(b => b.t - b.now)).toFixed(0)}; ${perf.dropped} of ${perf.frames} frames dropped; output latency ${latency?.toFixed(0)} ms`);
console.log(`outside ${bpm} ± 5: ${off(rates)} of ${rates.length} rates (${Math.min(...rates).toFixed(1)} to ${Math.max(...rates).toFixed(1)}), ${off(between)} of ${between.length} intervals (${Math.min(...between).toFixed(1)} to ${Math.max(...between).toFixed(1)})`);
