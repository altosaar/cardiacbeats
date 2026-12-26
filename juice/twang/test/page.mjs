// The page in Chrome: START, the hint, a shot by injected hands and one by
// the mouse, the panel, the camera with the hand model (Chrome's own fake
// camera: no hand in it, so nothing may happen), and no camera at all.
//
// With --person <y4m>, only this: a video of a person who sits still, as
// the camera, and how often it triggers anything in --seconds.
//
// Usage: node juice/twang/test/page.mjs [--shots <dir>] [--headed]
//        node juice/twang/test/page.mjs --person test/fixtures/video/pure09-01.y4m [--seconds 50]
//
// SPDX-License-Identifier: GPL-3.0-only

import {mkdir} from 'node:fs/promises';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = arg('shots'), person = arg('person');
if (shots) await mkdir(shots, {recursive: true});
const server = await serve(ROOT), url = `http://localhost:${server.address().port}/juice/twang/`;
const headless = !process.argv.includes('--headed'), quiet = '--autoplay-policy=no-user-gesture-required';
const errors = [], checks = [];

async function open(browser, query = '', options = {}) {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, ...options});
  page.on('pageerror', e => errors.push(String(e)));
  // MediaPipe logs its XNNPACK delegate as an error
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('XNNPACK')) errors.push(m.text()); });
  await page.goto(url + query);
  return page;
}
const snap = (page, name) => shots && page.screenshot({path: join(shots, `${name}.png`)});
// Counts what reaches the engine
const spy = page => page.evaluate(() => {
  const {sonic} = window.twang.sound, names = window.sent = [];
  for (const f of ['send', 'sendOSC']) {
    const real = sonic[f].bind(sonic);
    sonic[f] = (...m) => { names.push(f === 'send' ? String(m[1]) : new TextDecoder().decode(m[0]).match(/tw_[a-z]+/g)?.join() ?? ''); return real(...m); };
  }
});
const lit = page => page.evaluate(() => {
  const c = document.getElementById('picture'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 60) n++;
  return n;
});

async function pointerPart() {
  const browser = await chromium.launch({headless, args: [quiet]}), page = await open(browser, '?input=pointer');
  await snap(page, '0-start');
  await page.click('#start');
  await page.waitForFunction(() => window.twang.sound);
  await spy(page);
  await page.waitForTimeout(3000);
  checks.push(['the hint shows itself', await page.evaluate(() => window.twang.view.hint > 0.9), '']);
  await snap(page, '1-hint');
  const before = await lit(page);

  // The mouse
  await page.mouse.move(640, 420);
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.move(760, 600, {steps: 12});
  await page.waitForTimeout(120);
  await snap(page, '2-pull');
  const pulled = await page.evaluate(() => ({hint: window.twang.view.hint, band: window.twang.game.hands.hands[0]?.band?.pull}));
  await page.mouse.up();
  await page.waitForTimeout(40);
  await snap(page, '3-snap');
  const flew = await page.evaluate(() => ({sent: window.sent.join(), drawn: window.twang.view.drawn}));
  await page.waitForTimeout(150);
  await snap(page, '4-flight');
  checks.push(['the hint goes as one acts', pulled.hint < 0.05, `${pulled.hint.toFixed(3)}`]);
  checks.push(['the mouse pulls a band', Math.abs(pulled.band - 1.2) < 0.15, `${pulled.band?.toFixed(2)} palm widths`]);
  checks.push(['and lets it snap', /tw_catch,tw_band/.test(flew.sent) && /tw_snap,tw_fly/.test(flew.sent), '']);
  await page.waitForTimeout(5200);
  checks.push(['the spark has burst', /tw_burst/.test(await page.evaluate(() => window.sent.join())) && await page.evaluate(() => !window.twang.game.flight.sparks.length), '']);

  // Injected hands: held at full stretch, overcharged, then all let go
  const inject = poses => page.evaluate(async poses => {
    const {frame} = await import('/juice/twang/test/script.js');
    return window.__inject(frame(poses, window.twang.game.aspect)).map(e => e.type);
  }, poses);
  const pose = (gap, x, y) => [{x, y, gap, palm: 0.13}];
  const drawn = await page.evaluate(() => { window.sent.length = 0; return window.twang.view.drawn; });
  await inject(pose(0.8, 0.9, 0.35));
  await inject(pose(0.38, 0.9, 0.35));
  await page.waitForTimeout(60);
  await snap(page, '5-near');
  const caught = await inject(pose(0.12, 0.9, 0.35));
  checks.push(['an injected pinch sounds and draws', caught.includes('catch') && await page.evaluate(d => /tw_catch/.test(window.sent.join()) && window.twang.view.drawn > d, drawn), caught.join()]);
  for (let k = 1; k <= 130; k++) {
    await inject(pose(0.12, 0.9 + 0.12 * Math.min(1, k / 20), 0.35 + 0.46 * Math.min(1, k / 20)));
    if (k === 40) await snap(page, '6-strain');
    await page.waitForTimeout(12);
  }
  await snap(page, '7-overcharged');
  const let_go = await inject(pose(0.7, 1.02, 0.81));
  await page.waitForTimeout(130);
  await snap(page, '8-overcharged-flight');
  checks.push(['an overcharged launch', let_go.includes('launch') && await page.evaluate(() => window.twang.game.flight.last.charged), let_go.join()]);

  // All five by one spark, for the look of it
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const {game, view, mapping, sound} = window.twang, now = performance.now();
    const e = {type: 'chime', spark: 1e6, index: 4, count: 5, fresh: true, five: true, speed: 0.6, x: 1.56, y: 0.42, dir: 1};
    sound.send(mapping.packets(e, now)); view.event(e, now);
  });
  await page.waitForTimeout(280);
  await snap(page, '9-all-five');
  await page.click('#help');
  await page.waitForTimeout(400);
  await snap(page, '10-panel');
  const rows = await page.evaluate(() => document.getElementById('readout').textContent);
  checks.push(['the panel shows the readout', /Gesture to sound command\s*[\d.]+ ms/.test(rows), rows.match(/command(.*?ms, at most [\d.]+)/)?.[1]]);
  checks.push(['something was drawn', before > 2000, `${before} pixels`]);

  // Out of sight and back
  await page.evaluate(() => { window.sent.length = 0; Object.defineProperty(document, 'hidden', {value: true, configurable: true}); document.dispatchEvent(new Event('visibilitychange')); });
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  checks.push(['the sound fades out of sight and comes back', await page.evaluate(() => window.sent.filter(s => s === '201').length === 2), '']);
  await browser.close();
}

// The fake camera shows a turning disc and no hand
async function cameraPart() {
  const browser = await chromium.launch({headless, args: [quiet, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const page = await open(browser);
  await page.click('#start');
  await page.waitForFunction(() => /hand model/.test(window.twang.log.join()) && window.twang.sound, null, {timeout: 40000});
  await page.waitForTimeout(12000);
  const p = await page.evaluate(() => ({...window.twang.perf, log: window.twang.log.join('; '), hands: window.twang.game.hands.hands.length, live: document.getElementById('stage').className}));
  await snap(page, '11-camera');
  checks.push(['the camera and the hand model run', p.frames > 100 && /live/.test(p.live), `${p.frames} frames, ${p.modelMs.toFixed(1)} ms each; ${p.log}`]);
  checks.push(['a picture without hands catches nothing', p.catches === 0 && p.launches === 0, '']);
  await browser.close();
}

// A phone held upright without a camera: the finger plays
async function phonePart() {
  const browser = await chromium.launch({headless, args: [quiet]});
  const page = await open(browser, '', {viewport: {width: 390, height: 844}, hasTouch: true});
  await page.click('#start');
  await page.waitForFunction(() => window.twang.sound && /plays instead/.test(window.twang.log.join()), null, {timeout: 20000});
  await page.waitForTimeout(1500);
  await snap(page, '12-phone');
  const cdp = await page.context().newCDPSession(page), touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: points.map(([x, y], id) => ({x, y, id}))});
  await touch('touchStart', [120, 500], [280, 500]);
  for (let k = 1; k <= 8; k++) { await touch('touchMove', [120 - 5 * k, 500 + 25 * k], [280 + 5 * k, 500 + 25 * k]); await page.waitForTimeout(16); }
  const bands = await page.evaluate(() => window.twang.game.hands.hands.filter(h => h.band).length);
  await touch('touchEnd');
  await page.waitForTimeout(60);
  const launches = await page.evaluate(() => window.twang.perf.launches);
  checks.push(['no camera: two fingers, two bands, two sparks', bands === 2 && launches === 2, `${bands}, ${launches}`]);
  await browser.close();
}

async function personPart(seconds) {
  const browser = await chromium.launch({headless, args: [quiet, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${resolve(person)}`]});
  const page = await open(browser);
  await page.click('#start');
  await page.waitForFunction(() => /hand model/.test(window.twang.log.join()) && window.twang.sound, null, {timeout: 40000});
  let hands = 0;
  for (let k = 0; k < seconds; k++) { await page.waitForTimeout(1000); hands += await page.evaluate(() => window.twang.game.hands.hands.length > 0); }
  const p = await page.evaluate(() => window.twang.perf);
  await snap(page, '13-person');
  checks.push(['a still person triggers nothing', p.catches === 0 && p.launches === 0,
    `${p.catches} catches in ${seconds} s, ${p.frames} frames at ${p.fps.toFixed(0)} a second, ${p.modelMs.toFixed(1)} ms each; a hand was seen in ${hands} of ${seconds} looks`]);
  await browser.close();
}

if (person) await personPart(Number(arg('seconds', 50)));
else await Promise.all([pointerPart(), cameraPart(), phonePart()]);
server.close();
checks.unshift(['no page errors', !errors.length, [...new Set(errors)].slice(0, 5).join('; ')]);
let failed = 0;
for (const [name, ok, detail] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; }
process.exit(failed ? 1 : 0);
