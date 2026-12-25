// End to end in Chrome: the page on the synthetic face (72 BPM) through the
// fake camera. Needs test/fixtures/video/<variant>.y4m
// (node test/make-y4m.mjs [--variant blink]); the blink variant also
// checks the blinks.
//
// Usage: node test/browser.mjs [--seconds 30] [--variant strong|blink] [--headed] [--mbps 20] [--save session.json] [--shot page.png]

import {access, writeFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const VARIANT = arg('variant', 'strong');
const Y4M = join(ROOT, 'test', 'fixtures', 'video', `${VARIANT}.y4m`);
const TRUE_BPM = 72;
const seconds = Number(arg('seconds', 30));

await access(Y4M).catch(() => { throw new Error(`${Y4M} missing: run node test/make-y4m.mjs --variant ${VARIANT}`); });
const server = await serve(ROOT, 0, Number(arg('mbps', Infinity)));
const browser = await chromium.launch({
  headless: !process.argv.includes('--headed'),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${Y4M}`, '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
// MediaPipe logs its XNNPACK delegate as an error
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('XNNPACK')) errors.push(m.text()); });
await page.goto(`http://localhost:${server.address().port}/`);
await page.click('#start');
// On a slow line (--mbps), the seconds count from when everything has loaded
await page.waitForFunction(() => ['sound (on|off)', 'face landmarker ready', 'me-rppg ready']
  .every(p => new RegExp(p, 'i').test(document.getElementById('log').textContent)), null, {timeout: 120000});
// The readout is only kept up while it is in sight
await page.click('#help');
await page.waitForTimeout(seconds * 1000);

const result = await page.evaluate(async () => {
  const {filter, fusion, perf, marks, mouth, conductor, sound} = window.cardiacbeats;
  const rows = Object.fromEntries([...document.querySelectorAll('#readout dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]));
  // The pulse map's red cells at their most over two beats
  let red = 0;
  for (let k = 0; k < 40; k++, await new Promise(ok => setTimeout(ok, 50))) {
    const map = document.getElementById('map').getContext('2d').getImageData(0, 0, 36, 36).data;
    let n = 0;
    for (let i = 0; i < map.length; i += 4) if (map[i] > map[i + 1] + 8) n++;
    red = Math.max(red, n);
  }
  return {rows, red, startHidden: document.getElementById('start').hidden, log: document.getElementById('log').textContent, filter: filter.state(performance.now()),
    fusion: fusion.stats(), perf, kicks: marks.kicks.length, isolated: crossOriginIsolated,
    mouth: mouth.open, chords: conductor.harmony.recent.length, audio: sound?.load() ?? {}, audioState: sound?.context.state};
});
const shot = arg('shot', null);
if (shot) await page.screenshot({path: shot, fullPage: true});
const save = arg('save', null);
if (save) await writeFile(save, await page.evaluate(() => JSON.stringify(window.cardiacbeats.pipe.session({test: 'browser.mjs'}))));
await browser.close();
server.close();

console.log(result.log);
for (const [k, v] of Object.entries(result.rows)) console.log(`${k.padEnd(12)} ${v}`);
const hr = Number(/([\d.]+) BPM/.exec(result.rows['ME-RPPG'])?.[1]);
const checks = [
  ['the sound started', result.audioState === 'running', result.audioState ?? /sound off.*/i.exec(result.log)?.[0]],
  ['no page errors', errors.length === 0, errors.join('; ')],
  ['cross-origin isolated', result.isolated, ''],
  ['ME-rPPG HR within 3 BPM of 72', Math.abs(hr - TRUE_BPM) <= 3, `${hr}`],
  ['the beat filter has a rate', result.filter.haveRate, JSON.stringify(result.filter)],
  ['ME-rPPG under 20 ms per frame', result.perf.modelMs < 20, `${result.perf.modelMs?.toFixed(1)} ms`],
  ['no ME-rPPG errors', result.perf.modelErrors === 0, `${result.perf.modelErrors}`],
  ['kicks in the last 9 s', result.kicks >= 8, `${result.kicks}`],
  ['no kick played late', result.perf.late === 0, `${result.perf.late}`],
];
// A blink or wink every 3 s from 4 s into the 15 s loop
// The counts, before the eyes' openness
const nBlinks = (result.rows.BLINKS?.split('EYES OPEN')[0].match(/\d+/g) ?? []).map(Number).reduce((a, b) => a + b, 0);
if (VARIANT === 'blink') checks.push(['blinks and winks heard', nBlinks >= Math.floor(seconds / 4), result.rows.BLINKS]);
else checks.push(['no blinks on a face that does not blink', nBlinks === 0, result.rows.BLINKS]);
// The synthetic face's mouth never moves
checks.push(['the mouth filter stays closed', result.mouth < 0.1, result.rows.MOUTH]);
checks.push(['chords follow the beat', result.chords >= 2, `${result.chords}: ${result.rows.HARMONY}`]);
checks.push(['the audio engine keeps up', result.audio.audioHealthPct >= 95 && result.audioState === 'running', `${result.audio.audioHealthPct} %`]);
checks.push(['the pulse map shows a pulse on the face', result.red >= 50, `${result.red} of 1296 cells red`]);
checks.push(['the start button is gone', result.startHidden, '']);
checks.push(['pinches run, under 60 ms a frame', result.perf.handMs < 60, `${result.perf.handMs?.toFixed(1)} ms`]);
checks.push(['gestures run, under 60 ms a pose', result.perf.poseMs < 60, `${result.perf.poseMs?.toFixed(1)} ms`]);
let failed = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
