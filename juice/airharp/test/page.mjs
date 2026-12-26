// The page in Chrome on a fake camera (the repository's test video of a
// face; Chrome's own test picture without it), with the real hand model
// running: START, the hint, and injected hands answered in sound and picture.
//
// Usage: node juice/airharp/test/page.mjs [--video file.y4m] [--still 10] [--shots <dir>] [--gpu] [--headed]
// --gpu: Chrome draws with the real graphics card (macOS), and the hand model runs on it

import {access, mkdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {open, newPage, ROOT} from './lab.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = arg('shots', null), stillS = Number(arg('still', 10));
if (shots) await mkdir(shots, {recursive: true});
const video = resolve(arg('video', join(ROOT, 'test/fixtures/video/strong.y4m'))), there = await access(video).then(() => true, () => false);
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

const lab = await open([...process.argv.includes('--gpu') ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [],
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...there ? [`--use-file-for-fake-video-capture=${video}`] : []]);
const {page, errors} = await newPage(lab.browser, `${lab.url}/juice/airharp/`, {viewport: {width: 1280, height: 720}});
const shot = async name => { if (shots) await page.screenshot({path: join(shots, `${name}.png`)}); };
const state = () => page.evaluate(() => ({...window.airharp.state(), counts: {...window.airharp.counts}, perf: {...window.airharp.perf}, hint: window.airharp.view.hintFrom !== null}));

await page.waitForTimeout(1900);
await shot('1-intro');
check('the hint plays behind START', (await state()).hint);
await page.click('#start');
await page.waitForFunction(() => window.airharp.state().started && window.airharp.state().ready && window.airharp.perf.frames > 5, null, {timeout: 30000});
check('START: camera, hand model and sound run', await page.evaluate(() => window.airharp.state().camera && window.sound.context.state === 'running' && crossOriginIsolated));
await page.waitForTimeout(3500);
await shot('2-hint');
check('the hint shows within five seconds of nothing', (await state()).hint);
await page.waitForTimeout(1000 * stillS);
const calm = await state();
check('a person who does not play triggers nothing', !Object.values(calm.counts).some(Boolean), `${calm.perf.frames} frames; hand model ${calm.perf.modelMs.toFixed(1)} ms a frame on the ${calm.delegate}, ${calm.perf.fps.toFixed(0)} a second, capture to page ${calm.perf.lagMs.toFixed(0)} ms`);

// From here the hands are ours: the camera's own frames would come between
await page.evaluate(async () => {
  const {handAt, message} = await import('/juice/airharp/src/pointer.js');
  window.airharp.hold(true);
  const sent = window.sent = [], send = window.sound.sonic.send.bind(window.sound.sonic);
  window.sound.sonic.send = (...m) => { sent.push(m); send(...m); };
  const aspect = innerWidth / innerHeight, light = window.light = () => {
    const c = document.getElementById('strings'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) n += d[i];
    return n / 1e6;
  };
  // Hands at [x, y, pose] each, from one set to the next over n frames. They stay where they
  // got to, a frame every 33 ms, until window.now is null
  const path = [];
  window.now = null;
  setInterval(() => {
    if (path.length) window.now = path.shift();
    if (window.now) window.__inject(message(performance.now(), aspect, window.now.map(([x, y, pose]) => handAt(x, y, aspect, {pose, palm: 0.22}))));
  }, 33);
  window.go = async (from, to, n) => {
    for (let k = 1; k <= n; k++) path.push(from.map(([x, y, pose], i) => [x + (to[i][0] - x) * k / n, y + (to[i][1] - y) * k / n, pose]));
    while (path.length) await new Promise(ok => setTimeout(ok, 5));
  };
});
const go = (from, to, n) => page.evaluate(([a, b, n]) => window.go(a, b, n), [from, to, n]);
const x = i => 0.08 + 0.12 * i;

await go([[x(3) - 0.035, 0.45, 'point']], [[x(3) - 0.022, 0.45, 'point']], 12);
await shot('3-near');
const before = await page.evaluate(() => { window.sent.length = 0; return window.light(); });
await go([[x(3) - 0.022, 0.45, 'point']], [[x(3) + 0.05, 0.45, 'point']], 2);
await page.waitForTimeout(50);
const after = await page.evaluate(() => ({light: window.light(), sent: window.sent.map(m => m.slice(0, 2).join(' '))}));
await shot('4-pluck');
check('an injected pluck makes a sound command', after.sent.filter(m => m === '/s_new ah_string').length === 1, after.sent.join(', '));
check('and a drawing', after.light > 1.05 * before, `${before.toFixed(1)} to ${after.light.toFixed(1)}`);
check('and the hint is gone', !(await state()).hint);
await page.evaluate(() => { window.now = null; });
await page.waitForTimeout(150);
await go([[0.03, 0.5, 'open']], [[0.03, 0.5, 'open']], 6);
await go([[0.03, 0.5, 'open']], [[0.93, 0.45, 'open']], 11);
await shot('5-sweep');
await page.waitForTimeout(450);
await shot('6-bloom');
await go([[0.93, 0.45, 'open']], [[x(4), 0.45, 'open']], 14);
await go([[x(4), 0.45, 'open']], [[x(4), 0.45, 'open']], 11);
await shot('7-damp');
await page.evaluate(() => { window.now = null; });
await page.waitForTimeout(150);
await go([[x(2), 0.4, 'point']], [[x(2), 0.4, 'point']], 5);
await go([[x(2), 0.4, 'pinch']], [[x(2) + 0.1, 0.45, 'pinch']], 14);
await shot('8-pull');
await go([[x(2) + 0.1, 0.45, 'point']], [[x(2) + 0.1, 0.45, 'point']], 1);
await page.waitForTimeout(45);
await shot('9-snap');
const done = await state();
check('sweep, damp, pull and snap are all answered', done.counts.bloom === 1 && done.counts.damp >= 1 && done.counts.grab === 1, JSON.stringify(done.counts));
check('the page adds under 2 ms', done.perf.commandMs < 2, `${done.perf.commandMs.toFixed(2)} ms, worst ${done.perf.worstMs.toFixed(2)}; drawing ${done.perf.drawMs.toFixed(1)} ms`);
await page.click('#help');
await page.waitForTimeout(400);
await shot('10-help');
check('the ? panel opens with its readout', await page.evaluate(() => document.querySelectorAll('#readout dd').length > 8));
await page.click('#help');
// The hands vanish while a string is held: let go, silently
await page.evaluate(() => { window.now = null; });
await page.waitForTimeout(150);
await go([[x(5), 0.4, 'point']], [[x(5), 0.4, 'point']], 5);
await go([[x(5), 0.4, 'pinch']], [[x(5) + 0.05, 0.4, 'pinch']], 6);
const plucks = (await state()).counts.pluck;
await page.evaluate(() => { window.now = null; });
await page.waitForTimeout(900);
const gone = await state();
check('a hand lost while holding a string lets go without a pluck', gone.counts.drop === 1 && gone.counts.pluck === plucks);
await page.keyboard.press('3');
check('the keys pluck', (await state()).counts.pluck === plucks + 1);
check('no page errors', !errors.length, errors.slice(0, 4).join('; '));
await lab.close();
process.exit(checks.every(Boolean) ? 0 : 1);
