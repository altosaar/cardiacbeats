// The page in headless Chrome.
//   pointer   START, then every gesture through window.__inject and the real
//             mouse: each gives a sound command and a drawing
//   camera    the real path: Chrome's fake camera showing a photograph, the
//             face model, a still face that must do nothing
//
// Usage: node juice/aah/test/page.mjs [--shots <folder>] [--still 20] [--video <a resting face.y4m>] [--only pointer|camera] [--headed]
// The camera part needs ffmpeg, and test/fixtures/video/portrait.jpg.

import {mkdir, mkdtemp} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {ROOT, arg, openPage, report} from './audio.mjs';

const TMP = await mkdtemp(join(tmpdir(), 'aah-')), SHOTS = arg('shots', TMP), STILL_S = Number(arg('still', 20));
await mkdir(SHOTS, {recursive: true});
const server = await serve(ROOT), base = `http://localhost:${server.address().port}/juice/aah/`;
const headless = !process.argv.includes('--headed'), checks = [], add = (...c) => checks.push(c);
const viewport = {width: 1280, height: 800};

async function pointerPart() {
  const browser = await chromium.launch({headless, args: ['--autoplay-policy=no-user-gesture-required']});
  const {page, errors} = await openPage(browser, `${base}?input=pointer`, {viewport});
  const shot = name => page.screenshot({path: join(SHOTS, `${name}.png`)});
  await page.waitForTimeout(500);
  await shot('0-start');
  await page.click('#start');
  await page.waitForFunction(() => window.aah.sound && window.aah.live, null, {timeout: 20000});
  // Which messages went out, by name
  await page.evaluate(() => {
    const sonic = window.aah.sound.sonic, send = sonic.send.bind(sonic);
    window.sent = [];
    sonic.send = (...m) => { window.sent.push(m); return send(...m); };
  });
  const names = () => page.evaluate(() => window.sent.splice(0).filter(m => m[0] === '/s_new').map(m => m[1]));
  const stats = () => page.evaluate(() => ({...window.aah.view.stats, sparks: window.aah.view.sparks.length, state: structuredClone(window.aah.singer.state)}));

  // Nothing done for a few seconds: the hint
  await page.mouse.move(640, 531);
  await page.waitForTimeout(5400);
  add('the hint shows to someone who does nothing', await page.evaluate(() => window.aah.view.hint > 0.5));
  await shot('1-hint');
  await names();
  // The real mouse
  const from = await stats();
  await page.mouse.down();
  await page.waitForTimeout(700);
  const sung = await stats();
  add('a press sings', sung.state.singing && (await names()).includes('aa_onset'), `open ${sung.state.open.toFixed(2)}`);
  add('and draws rings, and ends the hint', sung.rings > from.rings && await page.evaluate(() => window.aah.view.hint < 0.05), `${sung.rings - from.rings} rings`);
  await shot('2-ah');
  await page.mouse.move(640, 220, {steps: 12});
  await page.waitForTimeout(150);
  const up = await stats();
  add('the pointer moved up climbs the ladder, to the rung at its height', up.steps > sung.steps && up.state.rung === 5, `rung ${up.state.rung + 1}`);
  add('each step ticks', (await names()).filter(n => n === 'aa_tick').length === up.steps - sung.steps, `${up.steps - sung.steps} steps`);
  await page.keyboard.down('Shift');
  await page.waitForTimeout(500);
  add('shift brings the choir', (await stats()).state.choir && (await names()).filter(n => n === 'aa_breath').length === 2);
  await shot('3-choir');
  await page.waitForTimeout(4200);
  const bloom = await stats(), heard = await names();
  add('a held note blooms and rings', bloom.blooms === 1 && heard.includes('aa_bloom') && heard.includes('aa_bell'), heard.join(' '));
  await shot('4-bloom');
  await page.keyboard.up('Shift');
  await page.mouse.up();
  await page.waitForTimeout(150);
  add('let go, it shuts with an "m"', !(await stats()).state.singing && (await names()).includes('aa_close'));
  await shot('5-close');
  await page.mouse.move(1100, 531);
  await page.mouse.down();
  await page.waitForTimeout(1300);
  add('the right is "ee"', (await stats()).state.vowel > 0.9);
  await shot('6-ee');
  await page.mouse.move(150, 531, {steps: 10});
  await page.waitForTimeout(1500);
  add('the left is "oo"', (await stats()).state.vowel < -0.9);
  await shot('7-oo');
  await page.mouse.up();
  await page.click('#help');
  await page.waitForTimeout(300);
  await shot('8-help');
  const rows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#readout dt')].map(d => [d.textContent, d.nextElementSibling.textContent])));
  for (const [k, v] of Object.entries(rows)) console.log(`  ${k.padEnd(26)} ${v}`);
  await page.click('#help');
  // Injected: the same path
  await names();
  await page.evaluate(async () => { for (let i = 0; i < 12; i++) { window.__inject({jaw: i < 4 ? 0 : 0.5}); await new Promise(ok => setTimeout(ok, 33)); } });
  add('an injected face sings, too', (await names()).includes('aa_onset') && (await stats()).state.singing);
  await page.evaluate(async () => { for (let i = 0; i < 12; i++) { window.__inject(null); await new Promise(ok => setTimeout(ok, 33)); } });
  add('and a lost one is let go, without an "m"', !(await stats()).state.singing && !(await names()).includes('aa_close'));
  const ms = await page.evaluate(() => [window.aah.perf.handleMs, window.aah.perf.handleMaxMs]);
  add('from a face to its sound commands under 2 ms', ms[0] < 2, `${ms[0].toFixed(2)} ms, at most ${ms[1].toFixed(2)} ms`);
  add('no errors with the pointer', !errors.length, errors.slice(0, 3).join('; '));
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.setViewportSize({width: 390, height: 780});
  await page.evaluate(async () => { for (let i = 0; i < 40; i++) { window.__inject({jaw: i < 10 ? 0 : 0.5, pitch: 6}); await new Promise(ok => setTimeout(ok, 33)); } });
  await shot('9-phone');
  await browser.close();
}

async function cameraPart() {
  // A photograph with a little noise and drift, as a still person before a camera
  const video = arg('video', join(TMP, 'still.y4m'));
  if (!arg('video', null)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-i', join(ROOT, 'test/fixtures/video/portrait.jpg'), '-t', '5', '-r', '30', '-vf',
    "scale=660:500:force_original_aspect_ratio=increase,crop=640:480:x='(iw-ow)/2+4*sin(2*PI*t/5)':y='(ih-oh)/2+3*sin(4*PI*t/5)',noise=alls=6:allf=t,format=yuv420p", video]);
  const browser = await chromium.launch({headless, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${video}`, '--autoplay-policy=no-user-gesture-required']});
  const {page, errors} = await openPage(browser, base, {viewport});
  await page.click('#start');
  await page.waitForFunction(() => window.aah.sound && window.aah.live && window.aah.singer.state.seen, null, {timeout: 40000});
  const found = await page.evaluate(async seconds => {
    const {singer} = window.aah, seen = [], push = singer.push.bind(singer);
    singer.push = (...a) => { const e = push(...a); seen.push(...e.map(x => x.type)); return e; };
    let jaw = 0, brow = 0, vowel = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < seconds * 1000) {
      const s = singer.state;
      jaw = Math.max(jaw, s.jaw); brow = Math.max(brow, s.brow); vowel = Math.max(vowel, Math.abs(s.vowel));
      await new Promise(ok => setTimeout(ok, 50));
    }
    return {seen, jaw, brow, vowel, perf: window.aah.perf, rest: singer.rest, mouth: window.aah.view.mouth(), box: window.aah.view.box()};
  }, STILL_S);
  await page.screenshot({path: join(SHOTS, 'camera.png')});
  console.log('camera', JSON.stringify(found));
  add('the camera\'s face is found and drawn', !!found.mouth && !!found.box, `${found.perf.faceMs.toFixed(1)} ms a frame, ${found.perf.fps.toFixed(0)} a second, ${found.perf.sinceCaptureMs.toFixed(0)} ms from capture to command`);
  add(`a still face does nothing for ${STILL_S} s`, !found.seen.length, found.seen.join(' ') || 'no events');
  add('no errors with the camera', !errors.length, errors.slice(0, 3).join('; '));
  await browser.close();
}

const only = arg('only', null);
await Promise.all([only !== 'camera' && pointerPart(), only !== 'pointer' && cameraPart()]);
server.close();
console.log(`screenshots in ${SHOTS}`);
process.exit(report(checks) ? 1 : 0);
