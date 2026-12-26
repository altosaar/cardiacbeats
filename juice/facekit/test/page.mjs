// The page itself in Chrome, two at once: the drawn face (?input=pointer),
// played with keys, mouse and __inject; and a recorded face through the
// fake camera, if there is a video. Screenshots at the key moments.
//
// Usage: node juice/facekit/test/page.mjs [--shots <dir>] [--video <y4m>] [--seconds 12] [--only camera|pointer]
// A longer --seconds on a still person's video measures false triggers.

import {access, mkdir, writeFile} from 'node:fs/promises';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = arg('shots', null), seconds = Number(arg('seconds', 12));
const video = resolve(arg('video', join(ROOT, 'test', 'fixtures', 'video', 'strong.y4m')));
if (shots) await mkdir(shots, {recursive: true});
const server = await serve(ROOT), url = `http://localhost:${server.address().port}/juice/facekit/`;
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

async function open(args, path, options = {}) {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', ...args]});
  const page = await browser.newPage({viewport: {width: 1280, height: 800}, ...options}), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // MediaPipe logs its XNNPACK delegate as an error
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('XNNPACK')) errors.push(m.text()); });
  await page.goto(url + path);
  const shot = name => shots ? page.screenshot({path: join(shots, `${name}.png`)}) : null;
  await shot(`${path ? 'pointer' : 'camera'}-start`);
  await page.click('#start');
  await page.waitForFunction(() => window.facekit.started, null, {timeout: 20000})
    .catch(async e => { throw new Error(`START did not start: ${await page.textContent('#note')} ${errors.join('; ')} ${e.message}`); });
  return {browser, page, errors, shot};
}
const state = page => page.evaluate(() => ({count: {...window.facekit.count}, hits: window.facekit.view.hits, streak: window.facekit.groove.streak}));

const only = arg('only', null);
async function pointer() {
  const {browser, page, errors, shot} = await open([], '?input=pointer');
  check('START works: the button is gone, the engine runs', await page.evaluate(() => document.getElementById('intro').hidden && window.facekit.sound.context.state === 'running'));
  await page.mouse.move(640, 400);
  await page.waitForTimeout(2300);
  await shot('hint-mouth');
  await page.waitForTimeout(2300);
  await shot('hint-brows');
  for (const [key, drum] of Object.entries({f: 'kick', j: 'snare', h: 'hat', k: 'clap', l: 'rim', g: 'openhat'})) {
    const before = await state(page);
    await page.keyboard.down(key);
    await page.waitForTimeout(45);
    await shot(`hit-${drum}`);
    const after = await state(page);
    await page.waitForTimeout(60);
    await page.keyboard.up(key);
    check(`key ${key}: one ${drum}, drawn`, after.count[drum] === before.count[drum] + 1 && after.hits > before.hits
      && Object.keys(before.count).every(k => k === drum || k === 'pocket' || k === 'streaks' || after.count[k] === before.count[k]));
    await page.waitForTimeout(180);
  }
  // On the page's own grid, until the streak
  const streak = await page.evaluate(async () => {
    const {groove, sound, face} = window.facekit, key = (type, k) => document.dispatchEvent(new KeyboardEvent(type, {key: k}));
    for (let i = 0; i < 8; i++) {
      const now = sound.time(), step = 60 / 96 / 2, next = groove.t0 + Math.ceil((now + 0.1 - groove.t0) / step) * step;
      await new Promise(ok => setTimeout(ok, 1000 * (next - sound.time())));
      key('keydown', 'fjh'[i % 3]);
      await new Promise(ok => setTimeout(ok, 60));
      if (i < 7) key('keyup', 'fjh'[i % 3]);
    }
    return groove.streak;
  });
  await shot('streak');
  check('keys in time start the streak', streak);
  // The mouse and the wheel
  await page.mouse.move(1180, 400);
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(400);
  const head = await page.evaluate(() => ({yaw: window.facekit.kit.yaw, near: window.facekit.kit.near}));
  check('the mouse turns the head right, the wheel leans in', head.yaw > 0.5 && head.near > 0.5, JSON.stringify(head));
  await shot('turned-near');
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(400);
  // A press on a pad
  const at = await page.evaluate(() => { const v = window.facekit.view, b = v.canvas.getBoundingClientRect(); return {x: b.left + v.at.kick.x, y: b.top + v.at.kick.y}; });
  const before = await state(page);
  await page.mouse.click(at.x, at.y);
  check('a press on the mouth pad is a kick', (await state(page)).count.kick === before.count.kick + 1);
  // Injected: the same path as the camera's
  const injected = await page.evaluate(async () => {
    const {count, sound, view} = window.facekit, sent = [], send = sound.sonic.send.bind(sound.sonic), rest = {scores: {}};
    sound.sonic.send = (...m) => { sent.push(m[1]); return send(...m); };
    for (let i = 0; i < 20; i++) { window.__inject(rest); await new Promise(ok => setTimeout(ok, 33)); }
    const was = count.snare, drawn = view.hits;
    for (const b of [0.2, 0.55, 0.85]) { window.__inject({scores: {browInnerUp: b, browOuterUpLeft: b, browOuterUpRight: b}}); await new Promise(ok => setTimeout(ok, 33)); }
    return {snares: count.snare - was, drawn: view.hits - drawn, sent: sent.filter(n => n === 'fk_snare').length};
  });
  check('an injected raise of the brows: one sound command and one drawing', injected.snares === 1 && injected.sent === 1 && injected.drawn === 1, JSON.stringify(injected));
  await page.click('#help');
  await page.waitForTimeout(300);
  await shot('help');
  check('the readout is there', (await page.textContent('#readout')).includes('GESTURE TO SOUND COMMAND'));
  check('no errors on the drawn face', !errors.length, errors.slice(0, 4).join('; '));
  await browser.close();
}

async function camera() {
  if (!await access(video).then(() => true, () => false)) { console.log(`SKIP the camera: no ${video}`); return; }
  const {browser, page, errors, shot} = await open(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`], '');
  await page.waitForFunction(() => window.facekit.view.target, null, {timeout: 60000});
  await page.click('#help');
  await page.evaluate(() => {
    window.track = [];
    const {kit} = window.facekit, push = kit.push.bind(kit);
    kit.push = (t, s) => { const e = push(t, s); window.track.push([t, s && {...s.scores, yaw: s.yaw, h: s.faceHeight, mouth: s.points.mouth, eyes: s.points.eyes, cheeks: s.points.cheeks}, e]); return e; };
  });
  await page.waitForTimeout(1500);
  await shot('camera-panel');
  await page.click('#help');
  await page.waitForTimeout(800);
  await shot('camera');
  await page.waitForTimeout(Math.max(0, 1000 * seconds - 2300));
  const r = await page.evaluate(() => ({count: window.facekit.count, perf: window.facekit.perf, track: window.track,
    rest: Object.fromEntries(Object.entries(window.facekit.kit.ch).map(([k, c]) => [k, c.rest]))}));
  if (shots) await writeFile(join(shots, 'camera-track.json'), JSON.stringify(r.track));
  const min = (r.track.at(-1)[0] - r.track[0][0]) / 60000, faces = r.track.filter(x => x[1]).length;
  const peak = k => Math.max(...r.track.map(x => x[1]?.[k] ?? 0)).toFixed(2);
  console.log(`     ${r.track.length} frames in ${(60 * min).toFixed(0)} s, ${faces} with a face, model ${r.perf.faceMs.toFixed(1)} ms a frame, capture to page ${r.perf.cameraMs.toFixed(0)} ms, ${r.perf.dropped} dropped`);
  console.log(`     hits ${JSON.stringify(r.count)}`);
  console.log(`     rest ${JSON.stringify(r.rest, (k, v) => typeof v === 'number' ? Number(v.toFixed(2)) : v)}`);
  console.log(`     highest: ${['jawOpen', 'browInnerUp', 'eyeBlinkLeft', 'eyeBlinkRight', 'mouthSmileLeft', 'mouthPucker'].map(k => `${k} ${peak(k)}`).join(', ')}`);
  const c = r.count;
  check('the camera: a face, and pads on it', faces > 0.9 * r.track.length);
  check('a face at rest plays no kick, snare, clap, rim or open hat', c.kick + c.snare + c.clap + c.rim + c.openhat === 0, `${c.hat} hats, which are blinks`);
  check('no errors on the camera', !errors.length, errors.slice(0, 4).join('; '));
  await browser.close();
}

await Promise.all([only !== 'camera' && pointer(), only !== 'pointer' && camera()]);
server.close();
process.exit(failed ? 1 : 0);
