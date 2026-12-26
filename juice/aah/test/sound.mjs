// The sound in headless Chrome, recorded as it leaves the engine.
//   lab          each sound alone: onset, level, spectrum; the vowels; the
//                voice's gain block by block; the rest after singing
//   performance  20 s played through window.__inject on the page itself
//   crowd        twenty of the busiest gestures within a quarter second
// Independent pages, three at a time; about a minute, most of it real time.
//
// Usage: node juice/aah/test/sound.mjs [--only alone,vowels,gain,show,crowd] [--out <folder for the WAVs>] [--headed]

import {mkdir, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {ROOT, SR, arg, openPage, TAPE, unpack, cut, writeWav, loudness, db, peakOf, rms, meanOf, spectrum, peaks, report} from './audio.mjs';

const OUT = arg('out', null) ?? await mkdtemp(join(tmpdir(), 'aah-'));
await mkdir(OUT, {recursive: true});
const server = await serve(ROOT), base = `http://localhost:${server.address().port}/juice/aah/`;
const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required']});
const checks = [], add = (...c) => checks.push(c);
const only = arg('only', 'alone,vowels,gain,show,crowd').split(',');

// A quiet page of the same origin, with the engine and the tape running
async function lab(run) {
  const {page, errors} = await openPage(browser, `${base}README.md`);
  await page.evaluate(`window.tape = ${TAPE}`);
  await page.evaluate(async () => {
    const [{createSound}, {Singer}, {puppet}, {SINGERS, NODE, GROUP}] = await Promise.all(['sound', 'gestures', 'puppet', 'mapping'].map(m => import(`/juice/aah/src/${m}.js`)));
    const sound = window.sound = await createSound();
    await window.tape(sound);
    Object.assign(window, {Singer, puppet, SINGERS, NODE, GROUP});
    window.wait = ms => new Promise(ok => setTimeout(ok, ms));
    await window.wait(800);
  });
  const result = await page.evaluate(run);
  const tape = unpack(await page.evaluate(() => window.recorded()));
  await page.close();
  return {...result, tape, errors};
}

// ---- each sound alone ------------------------------------------------------
async function alonePart() {
const alone = await lab(async () => {
  const REST = {singing: false, choir: false, rung: 4, open: 0, vowel: 0, vib: 0, pan: 0};
  const {sound, wait} = window, marks = [];
  const play = async (name, state, events, ms) => {
    marks.push([name, sound.context.currentTime, ms / 1000]);
    sound.frame({...REST, ...state}, events);
    await wait(ms);
  };
  const quiet = async () => { sound.frame(REST, []); await wait(2400); };
  await play('step', {}, [{type: 'step', from: 3, to: 4, sung: false}], 1500);
  for (let i = 0; i < 6; i++) {        // the clock ticks in blocks: several readings
    await play('open', {singing: true, open: 0.6}, [{type: 'open', velocity: 1}], 600);
    await play('close', {}, [{type: 'close', lost: false}], 200);
    await quiet();
  }
  await play('choir', {choir: true}, [{type: 'choir', on: true}], 600);
  await quiet();
  await play('bell', {}, [{type: 'bell', n: 1}], 3000);
  await quiet();
  await play('bloom', {}, [{type: 'bloom'}], 5000);
  await play('wilt', {}, [{type: 'wilt'}], 6000);
  return {marks, metrics: sound.sonic.getMetrics()};
});
{
  const late = {};
  for (const [name, t, s] of alone.marks) {
    if (name === 'wilt') continue;
    const seg = cut(alone.tape, t, t + s), before = cut(alone.tape, t - 0.02, t);
    const mono = seg.l.map((v, i) => Math.abs(v) + Math.abs(seg.r[i])), floor = 3 * Math.max(peakOf(before.l), peakOf(before.r)) + 1e-4;
    const first = mono.slice(0, 0.03 * SR), at = mono.findIndex(v => v > Math.max(floor, 0.03 * peakOf(first)));
    (late[name] ??= []).push(1000 * at / SR);
    if (late[name].length === 1) {
      await writeWav(join(OUT, `${name}.wav`), seg);
      const top = peaks(spectrum(seg.l.map((v, i) => v + seg.r[i]), 4096), 60, 9000, 20).sort((a, b) => b[1] - a[1]).slice(0, 4).map(p => Math.round(p[0]));
      console.log(`${name.padEnd(6)} peak ${db(Math.max(peakOf(seg.l), peakOf(seg.r))).toFixed(1)} dBFS, strongest at ${top.join(', ')} Hz, rms by 20 ms: ${Array.from({length: 10}, (_, i) => db(rms(seg.l.slice(i * 960, i * 960 + 960))).toFixed(0)).join(' ')}`);
    }
  }
  const bad = [...new Set(alone.errors)];
  add('every SynthDef loads and plays, no errors', !bad.length, bad.slice(0, 3).join('; '));
  for (const [name, a] of Object.entries(late)) {
    if (name === 'bloom') continue;    // swells for 1.5 s, by design
    add(`"${name}" is heard within 10 ms of being sent`, a.every(v => v >= 0 && v <= 10), a.map(v => v.toFixed(1)).join(', ') + ' ms');
  }
  const [, t] = alone.marks.find(m => m[0] === 'step'), tick = cut(alone.tape, t, t + 0.3);
  const level = db(Math.max(peakOf(tick.l), peakOf(tick.r)));
  add('the tick is at about −30 dBFS', Math.abs(level + 30) <= 3, `${level.toFixed(1)} dBFS`);
}
}

// ---- the vowels on A4, whispered (the formants) and sung; and every rung ---
async function vowelsPart() {
const vowels = await lab(async () => {
  const {sound, wait, NODE, GROUP} = window, marks = [];
  const S = {singing: true, choir: false, rung: 4, open: 0.5, vowel: 0, vib: 0, pan: 0};
  sound.sonic.send('/n_set', NODE.hall, 'amp', 0);
  for (const air of [1, 0]) {
    sound.sonic.send('/n_set', NODE.voices[0], 'air', air);
    for (const [name, vowel] of [['ah', 0], ['ee', 1], ['oo', -1]]) {
      sound.frame({...S, vowel}, []);
      await wait(400);
      marks.push([name, air, 4, sound.context.currentTime]);
      await wait(air ? 5000 : 1500);
    }
  }
  for (const rung of [0, 1, 2, 3, 5, 6]) for (const [name, vowel] of [['ah', 0], ['ee', 1], ['oo', -1]]) {
    sound.frame({...S, vowel, rung}, []);
    await wait(400);
    marks.push([name, 0, rung, sound.context.currentTime]);
    await wait(500);
  }
  // A new note with the head fully tilted: the vibrato fades in
  sound.frame({...S, rung: 4, vib: 1}, []);
  const tilted = sound.context.currentTime;
  await wait(2600);
  return {marks, tilted};
});
{
  const TABLE = {ah: [800, 1150, 2900], ee: [270, 2140, 2950], oo: [325, 700, 2700]};
  const levels = [];
  for (const [name, air, rung, t] of vowels.marks) {
    const seg = cut(vowels.tape, t, t + (air ? 4.8 : rung === 4 ? 1.4 : 0.45));
    if (!air) levels.push([name, rung, db(rms(seg.l))]);
    if (rung !== 4) continue;
    await writeWav(join(OUT, `${name}-${air ? 'whispered' : 'sung'}.wav`), seg);
    // The note is 440 Hz: formants under it are the fundamental's region
    const want = TABLE[name].filter(f => f > 480).slice(0, 2);
    if (air) {
      const got = peaks(spectrum(seg.l, 2048), 520, 6000, 45).slice(0, 2).map(p => p[0]);
      add(`"${name}": its two lowest peaks above the note are the tables', within 15 %`, got.length === 2 && got.every((f, i) => Math.abs(f / want[i] - 1) <= 0.15), `${got.map(Math.round).join(', ')} Hz for ${want.join(', ')}`);
    } else {
      const {power, hz} = spectrum(seg.l, 8192), at = f => 10 * Math.log10(power.slice(Math.round((f - 60) / hz), Math.round((f + 60) / hz)).reduce((a, b) => a + b, 0) + 1e-20);
      const h = Array.from({length: 11}, (_, i) => at(440 * (i + 1)));
      console.log(`${name} sung on A4, harmonics 1–11 (dB): ${h.map(v => (v - Math.max(...h)).toFixed(0)).join(' ')}`);
    }
  }
  // Pitch, from the rising zero crossings of the fundamental, 30 ms at a time
  const {l} = cut(vowels.tape, vowels.tilted, vowels.tilted + 2.5), low = new Float32Array(l.length);
  for (let i = 1, a = 0, b = 0; i < l.length; i++) { a += 0.04 * (l[i] - a); b += 0.04 * (a - b); low[i] = b; }
  const crossings = [];
  for (let i = 1; i < low.length; i++) if (low[i - 1] < 0 && low[i] >= 0) crossings.push((i - low[i] / (low[i] - low[i - 1])) / SR);
  const cents = crossings.slice(13).map((t, i) => [t, 1200 * Math.log2(13 / (t - crossings[i]) / 440)]);
  const depth = (a, b) => { const c = cents.filter(([t]) => t > a && t < b).map(p => p[1]); const m = meanOf(c); return Math.SQRT2 * rms(c.map(v => v - m)); };
  const settled = [1, 1.4, 1.8].map(t => depth(t, t + 0.4)).sort((a, b) => a - b)[1];
  add('the vibrato of a fully tilted head is about 40 cents, once the note has settled', settled > 32 && settled < 48, `±${settled.toFixed(0)} cents`);
  add('the vowels make no errors', !vowels.errors.length, vowels.errors.slice(0, 3).join('; '));
  const v = levels.map(l => l[2]);
  console.log(`sung level by rung: ${['ah', 'ee', 'oo'].map(n => `${n} ${levels.filter(l => l[0] === n).sort((a, b) => a[1] - b[1]).map(l => l[2].toFixed(1)).join(' ')}`).join(' | ')}`);
  add('no vowel or rung is lost: all within 9 dB', Math.max(...v) - Math.min(...v) <= 9, `${(Math.max(...v) - Math.min(...v)).toFixed(1)} dB`);
}
}

// ---- the voice's gain, control block by control block ----------------------
async function gainPart() {
const gain = await lab(async () => {
  const {sound, wait, Singer, puppet, NODE, GROUP} = window;
  await sound.sonic.loadSynthDefs(['aa_probe']);
  sound.sonic.send('/s_new', 'aa_probe', 900, 1, GROUP.master, 'bus', 60);
  const singer = new Singer(), t0 = performance.now(), track = [];
  // Open in 100 ms, then all a jaw can do: wide swings, up to four a second, and throws from one frame to the next
  const jaw = t => t < 1.5 ? 0 : t < 1.6 ? 6 * (t - 1.5) : t < 3 ? 0.6 : t < 8 ? 0.4 + 0.24 * Math.cos((t - 3) * (4 + 4 * (t - 3))) : t < 10 ? (Math.floor(4 * t) % 2 ? 0.6 : 0.18) : 0;
  let opened = null;
  for (let t = 0; t < 11; t = (performance.now() - t0) / 1000) {
    const j = jaw(t), events = singer.push(performance.now(), puppet({jaw: j}));
    if (events.some(e => e.type === 'open')) opened = sound.context.currentTime;
    sound.frame(singer.state, events);
    track.push([sound.context.currentTime, singer.state.open]);
    await wait(33);
  }
  return {opened, end: t0, track};
});
{
  const {from, l} = gain.tape, blocks = [];
  // K2A reaches each block's value at its end: sample there
  for (let i = 127; i < l.length; i += 128) blocks.push([(from + i) / SR, l[i]]);
  const sung = blocks.filter(([t]) => t > gain.opened + 0.045 && t < gain.opened + 8.3);
  let step = 0;
  // SuperCollider's block is 64 samples, two to a block of the worklet
  const all = [];
  for (let i = 63; i < l.length; i += 64) all.push([(from + i) / SR, l[i]]);
  for (let i = 1; i < all.length; i++) if (all[i][0] > gain.opened + 0.045 && all[i][0] < gain.opened + 8.3) step = Math.max(step, Math.abs(db(all[i][1]) - db(all[i - 1][1])));
  // The mouth's level as asked for, in dB, against the gain 45 ms later
  const lag = 0.05, errors = gain.track.filter(([t]) => t > gain.opened + 0.3 && t < gain.opened + 7).map(([t, open]) => {
    const g = sung.find(b => b[0] >= t + lag);
    return Math.abs(db(g[1]) - (-24 + 24 * open));
  }).sort((a, b) => a - b);
  await writeWav(join(OUT, 'gain.wav'), gain.tape);
  add('the gain makes no errors', !gain.errors.length, gain.errors.slice(0, 3).join('; '));
  add('the voice\'s level has no jump over 1 dB between control blocks', step > 0 && step <= 1, `${step.toFixed(2)} dB at most, over ${sung.length * 2} blocks`);
  add('and follows the mouth', errors[errors.length >> 1] < 3, `median ${errors[errors.length >> 1].toFixed(1)} dB from it, 50 ms behind`);
}
}

// ---- the page, played for 20 s ---------------------------------------------
async function showPart() {
const {page, errors} = await openPage(browser, `${base}?input=pointer`);
await page.evaluate(`window.tape = ${TAPE}`);
await page.click('#start');
await page.waitForFunction(() => window.aah.sound);
await page.evaluate(() => window.tape(window.aah.sound));
const show = await page.evaluate(async () => {
  const wait = ms => new Promise(ok => setTimeout(ok, ms)), {sound} = window.aah, marks = {};
  let s = 5;
  const r = () => 2 * ((s = (s * 16807) % 2147483647) / 2147483647) - 1;
  const run = async (seconds, pose) => {
    const t0 = performance.now();
    for (let t = 0; t < seconds; t = (performance.now() - t0) / 1000) { window.__inject({...pose(t), jitter: r()}); await wait(33); }
  };
  await run(1.2, () => ({}));
  // Phrases: a mouth that opens to a different width for each note, a head that climbs and falls, vowels, eyebrows, a tilt
  const NOTES = [[0, 0.45, 0], [4, 0.55, 0], [8, 0.6, 0.6], [4, 0.4, 0], [0, 0.5, -0.8], [-4, 0.35, -0.8], [0, 0.6, 0], [8, 0.65, 0], [12, 0.65, 0.7], [8, 0.5, 0]];
  marks.from = sound.context.currentTime;
  let pitch = 0;
  await run(10, t => {
    const [p, wide, v] = NOTES[Math.floor(t) % NOTES.length], u = t % 1;
    pitch += (p - pitch) * 0.3;
    return {pitch, jaw: u < 0.8 ? wide * Math.min(1, u / 0.1) : 0, pucker: v < 0 ? 0.18 - 0.42 * v : 0, smile: v > 0 ? 0.12 + 0.43 * v : 0, brow: t > 5 ? 0.7 : 0, roll: 8 * Math.sin(t)};
  });
  // And one note held, with the choir, into its bloom
  await run(6.5, t => ({pitch: 4, jaw: 0.5 + 0.1 * Math.sin(t), brow: t < 4 ? 0.7 : 0, roll: 12}));
  await run(3.5, () => ({pitch: 0}));
  marks.to = sound.context.currentTime;
  await run(6.5, () => ({jaw: Math.abs(0.03 * r())}));
  marks.rest = sound.context.currentTime;
  await run(5, () => ({jaw: Math.abs(0.03 * r())}));
  marks.end = sound.context.currentTime;
  return {marks, perf: window.aah.perf, metrics: sound.sonic.getMetrics()};
});
const tape = unpack(await page.evaluate(() => window.recorded()));
{
  const {marks} = show, played = cut(tape, marks.from, marks.to), rest = cut(tape, marks.rest, marks.end);
  await writeWav(join(OUT, 'performance.wav'), played);
  await writeWav(join(OUT, 'rest.wav'), rest);
  const full = loudness(join(OUT, 'performance.wav')), phone = loudness(join(OUT, 'performance.wav'), 'highpass=f=250:p=2,highpass=f=250:p=2,'), still = loudness(join(OUT, 'rest.wav'));
  const top = Math.max(peakOf(played.l), peakOf(played.r)), dc = Math.max(Math.abs(meanOf(played.l)), Math.abs(meanOf(played.r)));
  add('a performance: loudness −18 to −14 LUFS', full.lufs >= -18 && full.lufs <= -14, `${full.lufs} LUFS, range ${full.range} LU`);
  add('no sample over the ceiling, −1.5 dBFS', db(top) <= -1.5 && played.l.every(Number.isFinite), `${db(top).toFixed(2)} dBFS`);
  add('true peak under −1 dBFS', full.peak <= -1, `${full.peak} dBTP`);
  add('no DC', dc < 1e-3, dc.toExponential(1));
  add('on small speakers (above 250 Hz) less than 4 LU quieter', full.lufs - phone.lufs < 4, `${phone.lufs} LUFS`);
  add('the mouth shut for 10 s: only the drone, under −30 LUFS', still.lufs < -30, `${still.lufs} LUFS`);
  add('and the drone is there', rms(rest.l) > 1e-4, `${db(rms(rest.l)).toFixed(1)} dBFS rms`);
  add('from the face\'s message to the sound\'s, under 2 ms', show.perf.handleMs < 2 && show.perf.handleMaxMs < 5, `${show.perf.handleMs.toFixed(2)} ms, at most ${show.perf.handleMaxMs.toFixed(2)} ms`);
  // A click is energy at the top of the spectrum for a millisecond, far above
  // its surroundings: look at the close of every note
  const hp = played.l.map((v, i) => i < 3 ? 0 : v - 3 * played.l[i - 1] + 3 * played.l[i - 2] - played.l[i - 3]);
  let click = 0;
  for (let n = 0; n < 10; n++) {
    // The voice's release, after the "m" has spoken: 100 to 180 ms after the mouth shuts
    const a = Math.round((n + 0.8 + 0.1) * SR), windows = Array.from({length: 40}, (_, i) => rms(hp.slice(a + i * 96, a + i * 96 + 96)));
    const mid = [...windows].sort((x, y) => x - y)[20];
    click = Math.max(click, Math.max(...windows) / mid);
  }
  add('no clicks where notes end', click < 10, `third difference at most ${click.toFixed(1)}× its median`);
}
add('no errors on the page', !errors.length, errors.slice(0, 3).join('; '));
add('the engine keeps up', show.metrics.audioHealthPct >= 95, `${show.metrics.audioHealthPct} %`);
await page.close();
}

// ---- a crowd ---------------------------------------------------------------
async function crowdPart() {
const crowd = await lab(async () => {
  const {sound, wait} = window, S = {singing: true, choir: true, rung: 2, open: 1, vowel: 0, vib: 1, pan: 0};
  sound.frame(S, [{type: 'open', velocity: 1}, {type: 'choir', on: true}, {type: 'bloom'}]);
  await wait(2500);
  const from = sound.context.currentTime;
  await wait(1000);
  const hit = sound.context.currentTime;
  for (let i = 0; i < 20; i++) {
    sound.frame({...S, rung: i % 7}, [{type: 'open', velocity: 1}, {type: 'step', from: 0, to: i % 7, sung: true}, {type: 'bell', n: 1 + i % 8}]);
    await wait(12);
  }
  await wait(1500);
  return {from, hit, to: sound.context.currentTime, metrics: sound.sonic.getMetrics()};
});
{
  const seg = cut(crowd.tape, crowd.from, crowd.to);
  await writeWav(join(OUT, 'crowd.wav'), seg);
  const {peak} = loudness(join(OUT, 'crowd.wav')), level = (a, b) => db(rms(cut(crowd.tape, a, b).l));
  const before = level(crowd.from, crowd.hit), after = level(crowd.hit + 0.4, crowd.hit + 0.8);
  add('twenty openings, steps and bells at once do not clip', peak <= -1, `${peak} dBTP`);
  add('nor pump', Math.abs(after - before) < 5, `${before.toFixed(1)} dB before, ${after.toFixed(1)} after`);
  add('the crowd makes no errors', !crowd.errors.length, crowd.errors.slice(0, 3).join('; '));
}
}

const parts = {alone: alonePart, vowels: vowelsPart, gain: gainPart, show: showPart, crowd: crowdPart};
console.log(`WAVs in ${OUT}`);
await Promise.all([['alone'], ['show', 'gain'], ['vowels', 'crowd']].map(async line => {
  for (const name of line) if (only.includes(name)) await parts[name]();
}));
await browser.close();
server.close();
process.exit(report(checks) ? 1 : 0);
