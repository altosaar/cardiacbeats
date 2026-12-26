// The page in Chrome.
//   pointer  the mouse and injected hands on a simulated pulse: every state
//            of the heart, the shots, the climb, the room
//   camera   the synthetic face at 72 a minute (test/fixtures/video/strong.y4m)
//            through the real models: lights, first beat, ring, a heartshot
//   picker   two cameras: choosing one switches, and is remembered
//   phone    no camera at all, upright
// With --person <y4m>, only this: a recording as the camera, and how the
// pulse reading and the hands fare in it.
//
// Usage: node heartjuice/heartsling/test/page.mjs [--part pointer|camera|picker|phone] [--shots <dir>] [--headed]
//        node heartjuice/heartsling/test/page.mjs --person <y4m> [--seconds 40]
//
// SPDX-License-Identifier: GPL-3.0-only

import {access, mkdir} from 'node:fs/promises';
import {join, dirname, resolve, basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = arg('shots'), person = arg('person'), only = arg('part');
if (shots) await mkdir(shots, {recursive: true});
const server = await serve(ROOT), url = `http://localhost:${server.address().port}/heartjuice/heartsling/`;
const headless = !process.argv.includes('--headed'), quiet = '--autoplay-policy=no-user-gesture-required';
const FAKE = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
const errors = [], checks = [];
const check = (name, ok, detail = '') => checks.push([name, !!ok, detail]);

async function open(browser, query = '', options = {}) {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, ...options});
  page.on('pageerror', e => errors.push(String(e)));
  // MediaPipe logs its XNNPACK delegate as an error
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('XNNPACK')) errors.push(m.text()); });
  await page.goto(url + query);
  return page;
}
const snap = (page, name) => shots && page.screenshot({path: join(shots, `${name}.png`)});
const state = page => page.evaluate(() => window.heartsling.view.pulse.state);
const say = page => page.evaluate(() => document.getElementById('say').textContent);
const lightsOf = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#lights li')].map(l => [l.textContent, l.dataset.state])));

// In the page: a hand that pinches, pulls, and lets go `off` ms from a beat (null: at once). Returns the launch
const SHOOT = `window.shoot = async (off, {x = 1.35, y = 0.35, dx = 0.1, dy = 0.24, wait = 500, view = null} = {}) => {
  const {frame} = await import('/heartjuice/heartsling/test/script.js'), {game, heart} = window.heartsling, sleep = ms => new Promise(ok => setTimeout(ok, ms));
  const put = (gap, k, t = performance.now()) => window.__inject({t, ...frame([{x: x + dx * k, y: y + dy * k, gap, palm: 0.13}], game.aspect)});
  put(0.8, 0); await sleep(30); put(0.12, 0);
  for (let i = 1; i <= 20; i++) { await sleep(16); put(0.12, i / 20); }
  const from = performance.now();
  while (performance.now() - from < wait) { await sleep(16); put(0.12, 1); }
  let at = performance.now();
  if (off !== null) {
    // A beat is foreseen better the nearer it is: the aim moves with it, as a player's does with the ring
    const aim = () => { const p = heart.phase(performance.now()); let t = p.prev + off; while (t < performance.now() + 5) t += p.next - p.prev; return t; };
    await sleep(60);
    for (at = aim(); at - performance.now() > 60; at = aim()) { await sleep(8); put(0.12, 1); }
    while (performance.now() < at - 5) await sleep(2);
  }
  // Two frames 10 ms apart around that moment: the gap crosses 0.4 half way
  put(0.2, 1, at - 5);
  const e = put(0.6, 1, at + 5).find(e => e.type === 'launch');
  return e && {shot: e.shot, off: e.off, climb: e.climb, ended: e.ended};
};`;

async function pointerPart() {
  const browser = await chromium.launch({headless, args: [quiet]}), page = await open(browser, '?input=pointer');
  await page.waitForTimeout(300);
  await snap(page, '00-start');
  await page.evaluate(SHOOT);
  await page.click('#start');
  await page.waitForFunction(() => window.heartsling.sound);
  await page.evaluate(() => {
    const {sound} = window.heartsling;
    window.sent = [];
    for (const f of ['send', 'at']) { const real = sound[f]; sound[f] = (...a) => { for (const p of a.at(-1)) window.sent.push(p[0] === '/s_new' ? p[1] : p.slice(1, 3).join(' ')); return real(...a); }; }
  });
  const sent = name => page.evaluate(n => window.sent.filter(s => s === n).length, name);
  const heart = o => page.evaluate(o => window.__heart(o), o);

  // Before any beat: the toy alone
  await heart({bpm: null, state: 'looking'});
  await page.waitForTimeout(700);
  await snap(page, '01-looking');
  await heart({state: 'reading', fill: 0.55});
  await page.waitForTimeout(700);
  await snap(page, '02-reading');
  const early = await page.evaluate(() => window.shoot(null));
  await page.waitForTimeout(40);
  check('before the first beat the toy plays: a plain shot, no ring, no thump', early?.shot === 0 && early.off === null && await sent('sl_snap') === 1 && await sent('sl_heart') === 0
    && await page.evaluate(() => window.heartsling.heart.phase(performance.now()) === null));
  await page.waitForTimeout(900);
  // The first beat
  await heart({state: null, bpm: 60});
  await page.waitForFunction(() => window.heartsling.heart.landed.call({beats: window.heartsling.heart.beats, shown: 0}, performance.now()).length > 0, null, {polling: 16});
  await page.waitForTimeout(120);
  await snap(page, '03-first-beat');
  check('the first beat has its own sound', await sent('sl_first') === 1 && await sent('sl_heart') >= 1);
  await page.waitForTimeout(2600);
  check('the hint shows how to let go on a beat', await page.evaluate(() => window.heartsling.view.hint > 0.8));
  await snap(page, '04-lesson');

  const near = await page.evaluate(() => window.shoot(100));
  await page.waitForTimeout(60);
  await snap(page, '05-near-shot');
  const plain = await page.evaluate(() => window.shoot(300));
  check('100 ms from a beat is near, 300 plain', near?.shot === 1 && plain?.shot === 0, `${near?.off?.toFixed(0)}, ${plain?.off?.toFixed(0)} ms`);
  // A held band just before and on the beat, for the look of ring and thread
  if (shots) for (const [u, name] of [[0.3, '06-ring-open'], [0.8, '07-ring-closing']]) {
    await page.evaluate(async u => {
      const {frame} = await import('/heartjuice/heartsling/test/script.js'), {game, heart} = window.heartsling;
      window.keep = setInterval(() => window.__inject(frame([{x: 1.45, y: window.y ?? 0.35, gap: window.g ?? 0.8, palm: 0.13}], game.aspect)), 16);
      setTimeout(() => { window.g = 0.12; }, 60); setTimeout(() => { window.y = 0.57; }, 120);
      await new Promise(ok => setTimeout(ok, 700));
      while (Math.abs(heart.phase(performance.now()).u - u) > 0.03) await new Promise(ok => setTimeout(ok, 4));
      // Stands still for the picture
      const p = heart.phase(performance.now()), n = performance.now();
      heart.phase = () => p; setTimeout(() => { delete heart.phase; }, 700);
    }, u);
    await snap(page, name);
    await page.evaluate(() => { clearInterval(window.keep); window.g = window.y = undefined; });
    await page.waitForTimeout(1100);
  }
  const climb = [];
  for (let i = 0; i < 4; i++) {
    climb.push(await page.evaluate(d => window.shoot(d, {wait: 60}), [0, 50, -55, 0][i]));
    if (i === 0) { await page.waitForTimeout(45); await snap(page, '08-heartshot'); }
    if (i === 3) { await page.waitForTimeout(260); await snap(page, '09-fourth'); await page.waitForTimeout(500); }
  }
  check('0, +50, −55 and 0 ms: four heartshots, a climb of four', climb.every((c, i) => c?.shot === 2 && c.climb === i + 1), climb.map(c => `${c?.off?.toFixed(0)}`).join(' '));
  check('the fourth splits, the hum beats', await sent('sl_split') >= 1 && await sent('203 t_beat') >= 1);
  await page.evaluate(() => window.shoot(300, {wait: 60}));
  check('a plain shot ends it', await page.evaluate(() => window.heartsling.heart.streak === 0));
  // Light from the screen falls on the face, where the pulse is read: a beat must not flash it. The mean light of
  // the drawing, as a share of a white screen, over four seconds with a band held, and with the chimes glowing
  await page.waitForFunction(() => !window.heartsling.game.flight.sparks.length, null, {timeout: 9000});
  await page.waitForTimeout(2500);
  const light = await page.evaluate(async () => {
    const {frame} = await import('/heartjuice/heartsling/test/script.js'), {game, heart, view} = window.heartsling, small = new OffscreenCanvas(64, 36), ctx = small.getContext('2d', {willReadFrequently: true});
    const row = heart.streak, out = [];
    heart.streak = 4;
    const from = performance.now(), canvas = document.getElementById('picture');
    for (const gap of [0.8, 0.12]) { window.__inject(frame([{x: 1.45, y: 0.35, gap, palm: 0.13}], game.aspect)); }
    while (performance.now() - from < 5000) {
      window.__inject(frame([{x: 1.45, y: 0.55, gap: 0.12, palm: 0.13}], game.aspect));
      await new Promise(requestAnimationFrame);
      ctx.clearRect(0, 0, 64, 36); ctx.drawImage(canvas, 0, 0, 64, 36);
      const d = ctx.getImageData(0, 0, 64, 36).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) * d[i + 3] / 255;
      if (performance.now() - from > 1000) out.push(s / 2304 / 255);
    }
    heart.streak = row; window.__inject({});
    out.sort((a, b) => a - b);
    return {low: out[out.length * 0.02 | 0], high: out[out.length * 0.98 | 0]};
  });
  check('a beat hardly changes the light of the screen: under 1.5 % of white', light.high - light.low < 0.015, `${(100 * light.low).toFixed(2)} to ${(100 * light.high).toFixed(2)} %`);
  // The room, calm and quick: 34 s of beats at once, then as they come
  for (const [bpm, name] of [[60, '10-calm'], [78, '11-quick']]) {
    await page.evaluate(bpm => {
      const {heart, game} = window.heartsling;
      window.__heart(null);
      let t = performance.now() - 70000;
      for (; t < performance.now() - 36000; t += 60000 / 69) game.beat({t, bpm: 69, sure: 0.9, good: true}, t);
      for (; t < performance.now(); t += 60000 / bpm) game.beat({t, bpm, sure: 0.9, good: true}, t);
      heart.shown = heart.n;
      const keep = heart.reset; heart.reset = () => {}; window.__heart({bpm}); heart.reset = keep;
    }, bpm);
    await page.waitForTimeout(2500);
    await snap(page, name);
    const level = await page.evaluate(() => window.heartsling.heart.settle);
    check(`${bpm} against a rest of 69: the room at ${bpm < 69 ? -2 : 2}`, level === (bpm < 69 ? -2 : 2), `${level}`);
  }
  await heart({state: 'coasting', fill: 0.4});
  await page.waitForTimeout(1500);
  await snap(page, '12-from-memory');
  const memory = await page.evaluate(() => window.shoot(0));
  check('from memory a heartshot still counts', memory?.shot === 2 && await state(page) === 'coasting');
  await heart({state: null, bpm: 72});
  await page.click('#help');
  await page.waitForTimeout(400);
  await snap(page, '13-panel');
  check('the panel shows the readout', /Gesture to sound command\s*[\d.]+ ms/.test(await page.evaluate(() => document.getElementById('readout').textContent)));
  await page.click('#help');

  // The mouse itself
  await page.evaluate(() => { window.sent.length = 0; });
  const p2 = await open(browser, '?input=pointer&heart=72');
  await p2.click('#start');
  await p2.waitForFunction(() => window.heartsling.sound);
  await p2.waitForTimeout(700);
  await p2.mouse.move(900, 300); await p2.waitForTimeout(80); await p2.mouse.down(); await p2.waitForTimeout(60);
  await p2.mouse.move(980, 480, {steps: 10}); await p2.waitForTimeout(100);
  const pull = await p2.evaluate(() => window.heartsling.game.held[0]?.band.pull);
  await p2.mouse.up(); await p2.waitForTimeout(40);
  check('the mouse pulls and lets go, as far as ever', pull > 0.9 && pull < 1.3 && await p2.evaluate(() => window.heartsling.perf.launches) === 1, `${pull?.toFixed(2)} palm widths`);
  check('a simulated pulse says so', await p2.evaluate(() => window.heartsling.view.pulse.simulated));
  // Out of sight and back
  const amps = await p2.evaluate(() => {
    const {sonic} = window.heartsling.sound, real = sonic.send.bind(sonic), out = [];
    sonic.send = (...m) => { if (m[1] === 201) out.push(m[3]); return real(...m); };
    Object.defineProperty(document, 'hidden', {value: true, configurable: true}); document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden; document.dispatchEvent(new Event('visibilitychange'));
    return out;
  });
  check('the sound fades out of sight and comes back', amps.join() === '0,1', amps.join());
  await browser.close();
}

const withCamera = file => chromium.launch({headless, args: [quiet, ...FAKE, `--use-file-for-fake-video-capture=${resolve(file)}`]});
const ready = page => page.waitForFunction(() => window.heartsling.sound && ['face', 'hand', 'pulse'].every(m => window.heartsling.log.includes(`${m} model ready`)), null, {timeout: 60000});

async function cameraPart() {
  const file = join(ROOT, 'test/fixtures/video/strong.y4m');
  await access(file).catch(() => { throw new Error(`${file} missing: node test/make-y4m.mjs`); });
  const browser = await withCamera(file), page = await open(browser);
  await page.evaluate(SHOOT);
  await page.click('#start');
  await page.waitForTimeout(150);
  await snap(page, '20-loading');
  await ready(page);
  await page.waitForTimeout(2500);
  const reading = await state(page), first = await lightsOf(page), ring = await page.evaluate(() => window.heartsling.heart.phase(performance.now()));
  check('no hand up: the hands’ light says it is looking', first.HANDS === 'looking', first.HANDS);
  check('reading: the face is seen, the pulse light fills, no ring yet', reading === 'reading' && first.FACE === 'on' && first.PULSE === 'reading' && ring === null, JSON.stringify(first));
  const toy = await page.evaluate(() => window.shoot(null, {wait: 60}));
  check('the toy plays meanwhile', toy?.shot === 0 && toy.off === null);
  check('with a hand it says found', (await lightsOf(page)).HANDS === 'on');
  await snap(page, '21-reading');
  await page.waitForFunction(() => window.heartsling.heart.n > 0, null, {timeout: 30000});
  await page.waitForTimeout(500);
  await snap(page, '22-first-beat');
  // The times beats land and the ring closes, over 14 s
  const seen = await page.evaluate(async () => {
    const {heart, perf} = window.heartsling, closes = [], from = performance.now(), dropped = perf.dropped, frames = perf.frames;
    let last = null;
    while (performance.now() - from < 14000) {
      const p = heart.phase(performance.now());
      if (last && p && p.prev !== last.prev) closes.push({t: p.prev, u: last.u});
      last = p;
      await new Promise(ok => setTimeout(ok, 4));
    }
    return {closes, bpm: 60000 * (closes.length - 1) / (closes.at(-1).t - closes[0].t), late: perf.late, lead: perf.lead, beats: perf.beats, dropped: perf.dropped - dropped, frames: perf.frames - frames, perf};
  });
  check('it beats, and its light says so', await state(page) === 'beating' && (await lightsOf(page)).PULSE === 'beating');
  check('the ring closes at 72 ± 3 a minute', Math.abs(seen.bpm - 72) <= 3 && seen.closes.every(c => c.u > 0.93), `${seen.bpm.toFixed(1)} over ${seen.closes.length} beats`);
  check('no beat is sent late', seen.late === 0, `the nearest ${seen.lead.toFixed(0)} ms ahead, of ${seen.beats}`);
  check('the face gets its frames', seen.dropped <= 0.03 * seen.frames, `${seen.dropped} of ${seen.frames} dropped; face ${seen.perf.faceMs.toFixed(1)}, pulse ${seen.perf.modelMs.toFixed(1)}, hands ${seen.perf.handMs.toFixed(1)} ms`);
  const shot = await page.evaluate(() => window.shoot(0));
  await page.waitForTimeout(50);
  await snap(page, '23-heartshot');
  check('a release on a predicted beat is a heartshot', shot?.shot === 2, `${shot?.off?.toFixed(0)} ms`);
  await browser.close();
}

async function pickerPart() {
  const browser = await chromium.launch({headless, args: [quiet, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=device-count=2']});
  const context = await browser.newContext({viewport: {width: 1280, height: 720}});
  const begin = async page => {
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(url);
    await page.click('#start');
    await page.waitForFunction(() => window.heartsling.camera.list.length && document.querySelector('#stage.live'), null, {timeout: 20000});
    return page.evaluate(() => { const c = window.heartsling.camera; return {id: c.id, label: c.label, list: c.list, track: c.stream.getVideoTracks()[0].label, menu: !document.getElementById('cameras').hidden, value: document.getElementById('cameras').selectedOptions[0]?.textContent}; });
  };
  const page = await context.newPage(), was = await begin(page), other = was.list.find(c => c.id !== was.id);
  check('the menu names both cameras and the one in use', was.menu && was.list.length === 2 && was.value === was.track, was.list.map(c => c.label).join(', '));
  await page.selectOption('#cameras', other.id);
  await page.waitForFunction(id => window.heartsling.camera.id === id && window.heartsling.camera.stream?.active, other.id);
  await page.waitForTimeout(500);
  const now = await page.evaluate(() => ({track: document.getElementById('video').srcObject.getVideoTracks()[0].label, value: document.getElementById('cameras').selectedOptions[0].textContent, playing: !document.getElementById('video').paused}));
  await snap(page, '30-picker');
  check('choosing the other switches the stream', now.track === other.label && now.value === other.label && now.playing, now.track);
  await page.close();
  const again = await begin(await context.newPage());
  check('and it is remembered', again.track === other.label, again.track);
  await browser.close();
}

// A phone held upright without a camera: the finger plays, on a simulated pulse
async function phonePart() {
  const browser = await chromium.launch({headless, args: [quiet]});
  const page = await open(browser, '', {viewport: {width: 390, height: 844}, hasTouch: true});
  await page.click('#start');
  await page.waitForFunction(() => window.heartsling.sound && /plays instead/.test(window.heartsling.log.join()), null, {timeout: 20000});
  await page.waitForTimeout(1500);
  await snap(page, '40-phone');
  const told = await say(page);
  const cdp = await page.context().newCDPSession(page), touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: points.map(([x, y], id) => ({x, y, id}))});
  await touch('touchStart', [120, 450], [280, 450]);
  for (let k = 1; k <= 8; k++) { await touch('touchMove', [120 - 5 * k, 450 + 25 * k], [280 + 5 * k, 450 + 25 * k]); await page.waitForTimeout(16); }
  const bands = await page.evaluate(() => window.heartsling.game.held.length);
  await touch('touchEnd');
  await page.waitForTimeout(60);
  const launches = await page.evaluate(() => window.heartsling.perf.launches);
  check('no camera: it says so; two fingers, two bands, two sparks', bands === 2 && launches === 2 && /Press, drag back/.test(told), `${bands}, ${launches}; "${told}"`);
  await page.waitForFunction(() => window.heartsling.heart.n > 2, null, {timeout: 12000});
  await snap(page, '41-phone-pulse');
  check('then a simulated pulse, named as one', await page.evaluate(() => window.heartsling.view.pulse.simulated && window.heartsling.view.pulse.state === 'beating'));
  await browser.close();
}

async function personPart(seconds) {
  const browser = await withCamera(person), page = await open(browser), name = basename(person, '.y4m');
  await page.click('#start');
  await ready(page);
  const looks = [];
  let shot = false;
  for (let k = 0; k < 2 * seconds; k++) {
    await page.waitForTimeout(500);
    looks.push(await page.evaluate(() => {
      const {face, heart, view, game} = window.heartsling, l = face.pipe.last;
      return {state: view.pulse.state, bpm: l?.model.bpm, snr: l?.model.snrDb, rate: heart.rate, hands: game.hands.hands.length, covered: view.covered, tEnd: l?.tEnd};
    }));
    if (!shot && looks.at(-1).hands && looks.at(-1).state === 'beating') { shot = true; await snap(page, `50-${name}`); }
  }
  const p = await page.evaluate(() => ({...window.heartsling.perf, windows: window.heartsling.face.windows, log: window.heartsling.log.filter(l => /lost/.test(l)).length}));
  const windows = looks.filter((l, i) => l.tEnd && l.tEnd !== looks[i - 1]?.tEnd), med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
  const first = looks.findIndex(l => l.state === 'beating'), after = first < 0 ? [] : looks.slice(first);
  console.log(`${name}: ${p.windows.good} of ${p.windows.all} windows good; rate ${windows.map(w => w.bpm.toFixed(0)).join(' ')}; median SNR ${med(windows.map(w => w.snr))?.toFixed(1)} dB; first beat after ${(first + 1) / 2} s; `
    + `beating ${(100 * after.filter(l => l.state === 'beating').length / (after.length || 1)).toFixed(0)} % of the time since; shown ${med(after.map(l => l.rate))?.toFixed(1)}; hand seen in ${looks.filter(l => l.hands).length} of ${looks.length} looks, over the face in ${looks.filter(l => l.covered).length}; `
    + `${p.catches} catches, ${p.launches} launches (${p.shots.join('/')} plain/near/heart); ${p.dropped} of ${p.frames} frames dropped, ${p.yielded} kept from the hands, ${p.log} restarts; face ${p.faceMs.toFixed(1)}, pulse ${p.modelMs.toFixed(1)}, hands ${p.handMs.toFixed(1)} ms`);
  await browser.close();
}

if (person) await personPart(Number(arg('seconds', 40)));
else await Promise.all(Object.entries({pointer: pointerPart, camera: cameraPart, picker: pickerPart, phone: phonePart}).filter(([k]) => !only || only === k).map(async ([k, run]) => {
  try { await run(); } catch (e) { check(`${k}: ran to its end`, false, String(e).slice(0, 400)); }
}));
server.close();
checks.unshift(['no page errors', !errors.length, [...new Set(errors)].slice(0, 5).join('; ')]);
let failed = 0;
for (const [name, ok, detail] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; }
process.exit(failed ? 1 : 0);
