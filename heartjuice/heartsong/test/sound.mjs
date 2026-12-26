// The sound in headless Chrome, recorded as it leaves the engine.
//   alone     each gesture's sound: how soon it is heard
//   beats     the heartbeat against the time stamped on it
//   bluetooth  the output's latency grows by 168 ms, then to 300 ms, while the heart beats
//   slow, quick   a held "ah" at 60 and at 90 BPM: swell, vibrato, echo
//   none      the same without a pulse: nothing moves
//   change    60 to 90 BPM under a held note
//   moods     the drone at rest, calm and quick
//   vowels    the vowels' formants; every rung's level
//   gain      the voice's gain block by block, with a pulse
//   show      20 s played through window.__inject on the page, with a pulse
//   crowd     twenty of the busiest gestures within a quarter second
// Independent pages, four at a time; about a minute, most of it real time.
//
// Usage: node heartjuice/heartsong/test/sound.mjs [--only alone,beats,...] [--out <folder for the WAVs>] [--headed]

import {mkdir, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {ROOT, SR, arg, openPage, TAPE, unpack, cut, writeWav, loudness, db, peakOf, rms, meanOf, spectrum, peaks, report} from './audio.mjs';

const OUT = arg('out', null) ?? await mkdtemp(join(tmpdir(), 'heartsong-'));
await mkdir(OUT, {recursive: true});
const server = await serve(ROOT), base = `http://localhost:${server.address().port}/heartjuice/heartsong/`;
const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required']});
const checks = [], add = (...c) => checks.push(c);
const only = arg('only', 'alone,beats,bluetooth,slow,quick,none,change,moods,vowels,gain,show,crowd').split(',');
const f1 = v => v.toFixed(1), f2 = v => v.toFixed(2);

// A quiet page of the same origin, with the engine and the tape running
async function lab(run, argument) {
  const {page, errors} = await openPage(browser, `${base}README.md`);
  await page.evaluate(`window.tape = ${TAPE}`);
  await page.evaluate(async () => {
    const [{createSound}, {Singer}, {puppet}, {SINGERS, NODE, GROUP}, {Heart, Simulated}] = await Promise.all(['sound', 'gestures', 'puppet', 'mapping', 'heart'].map(m => import(`/heartjuice/heartsong/src/${m}.js`)));
    const sound = window.sound = await createSound();
    await window.tape(sound);
    Object.assign(window, {Singer, puppet, SINGERS, NODE, GROUP});
    window.wait = ms => new Promise(ok => setTimeout(ok, ms));
    // A simulated heart: call what it returns often; window.heartbeats are [context time, period]
    window.heartbeats = [];
    window.beating = options => {
      const heart = window.pulse = new Heart(new Simulated(options));
      return () => { for (const b of heart.step(performance.now(), sound.latencyMs).beats) { window.heartbeats.push([sound.toContext(b.t), b.period, sound.beat(b), performance.now(), b.t]); } };
    };
    await window.wait(800);
  });
  const result = await page.evaluate(run, argument);
  const tape = unpack(await page.evaluate(() => window.recorded()));
  await page.close();
  return {...result, tape, errors};
}

// ---- measures --------------------------------------------------------------

// Level (dB) in windows of 10 ms, [context time of the middle, dB]
function levels({from, l, r}, ms = 10) {
  const n = Math.round(ms * SR / 1000), out = [];
  for (let i = 0; i + n <= l.length; i += n) {
    let s = 0;
    for (let k = i; k < i + n; k++) s += l[k] ** 2 + r[k] ** 2;
    out.push([(from + i + n / 2) / SR, 10 * Math.log10(s / (2 * n) + 1e-20)]);
  }
  return out;
}
// The mean level by the time since the last beat, 20 ms at a time
function fold(level, beats, period) {
  const n = Math.round(period / 0.02), sum = new Float64Array(n), count = new Float64Array(n);
  for (const [t, v] of level) {
    const b = beats.findLast(x => x <= t);
    if (b === undefined || t - b >= period) continue;
    const i = Math.min(n - 1, Math.floor((t - b) / 0.02));
    sum[i] += v; count[i]++;
  }
  const mean = Array.from(sum, (v, i) => v / count[i]), smooth = mean.map((v, i) => (mean[(i + n - 1) % n] + 2 * v + mean[(i + 1) % n]) / 4);
  const top = Math.max(...smooth), at = smooth.indexOf(top);
  return {swell: top - Math.min(...smooth), at: 20 * at + 10, mean};
}
// How far the level moves, bottom to top, at one rate: its share of the
// voice's own unsteadiness is small over many beats, where a fold's highest
// and lowest point would always differ
function cycle(level, hz) {
  const mean = meanOf(level.map(p => p[1]));
  let c = 0, s = 0;
  for (const [t, v] of level) { c += (v - mean) * Math.cos(2 * Math.PI * hz * t); s += (v - mean) * Math.sin(2 * Math.PI * hz * t); }
  return 4 * Math.hypot(c, s) / level.length;
}
// Only the note's own band and up: the voice without the drone and the thumps
function highpass({from, l, r}, hz) {
  const run = x => {
    let y = x;
    for (let k = 0; k < 4; k++) {
      const a = Math.exp(-2 * Math.PI * hz / SR), z = new Float32Array(y.length);
      for (let i = 1; i < y.length; i++) z[i] = a * (z[i - 1] + y[i] - y[i - 1]);
      y = z;
    }
    return y;
  };
  return {from, l: run(l), r: run(r)};
}
// The strongest rate of the pitch's movement, 2 to 9 Hz, and its depth in cents
function vibrato(seg, hz) {
  // The note brought down to 0 Hz, what lies more than some 40 Hz from it taken off; its phase then turns with the pitch
  const {l} = seg, k = 1 - Math.exp(-2 * Math.PI * 60 / SR), a = Array(5).fill(0), b = Array(5).fill(0), every = 480, cents = [];
  let last = null;
  for (let i = 0; i < l.length; i++) {
    const w = 2 * Math.PI * hz * i / SR;
    a[0] = l[i] * Math.cos(w); b[0] = -l[i] * Math.sin(w);
    for (let j = 1; j < 5; j++) { a[j] += k * (a[j - 1] - a[j]); b[j] += k * (b[j - 1] - b[j]); }
    if (i % every || i < SR / 10) continue;
    const phase = Math.atan2(b[4], a[4]);
    if (last !== null) { const d = Math.atan2(Math.sin(phase - last), Math.cos(phase - last)); cents.push([i / SR, 1200 * Math.log2(1 + d * SR / every / (2 * Math.PI) / hz)]); }
    last = phase;
  }
  const mean = meanOf(cents.map(p => p[1]));
  let best = [0, 0];
  for (let f = 2; f <= 9; f += 0.02) {
    let c = 0, s = 0;
    for (const [t, v] of cents) { c += (v - mean) * Math.cos(2 * Math.PI * f * t); s += (v - mean) * Math.sin(2 * Math.PI * f * t); }
    const a = 2 * Math.hypot(c, s) / cents.length;
    if (a > best[1]) best = [f, a];
  }
  return {hz: best[0], cents: best[1]};
}
const noErrors = (what, {errors}) => add(`${what}: no errors`, !errors.length, [...new Set(errors)].slice(0, 3).join('; '));

// ---- the heartbeat, against its stamp --------------------------------------
async function beatsPart() {
  const got = await lab(async () => {
    const {sound, wait} = window, marks = [];
    for (let i = 0; i < 12; i++) {
      const t = performance.now() + 300 + 7.3 * i;
      sound.sonic.send('/n_set', window.NODE.pulse, 'amount', 0);
      sound.mapper.alive = true;             // without the arrival
      sound.beat({t, n: i, period: 0.8, depth: 1, sure: i % 2 ? 1 : 0.3, mood: 0});
      marks.push(sound.toContext(t));
      await wait(1500);
    }
    return {marks};
  });
  const off = got.marks.map(t => {
    const seg = cut(got.tape, t - 0.05, t + 0.05), floor = Math.max(1e-5, 4 * peakOf(seg.l.slice(0, 0.03 * SR)));
    return 1000 * (seg.l.findIndex(v => Math.abs(v) > Math.max(floor, 0.02 * peakOf(seg.l))) / SR - 0.05);
  });
  const seg = cut(got.tape, got.marks[1] - 0.02, got.marks[1] + 0.8);
  await writeWav(join(OUT, 'heartbeat.wav'), seg);
  const {power, hz} = spectrum(cut(got.tape, got.marks[1], got.marks[1] + 0.25).l, 4096), band = (a, b) => 10 * Math.log10(power.slice(Math.round(a / hz), Math.round(b / hz)).reduce((x, y) => x + y, 0));
  add('the heartbeat is heard within 5 ms of its stamped time', off.every(v => Math.abs(v) <= 5), off.map(f1).join(', ') + ' ms');
  add('and can be heard on small speakers: above 200 Hz not 15 dB under the whole', band(30, 200) - band(200, 2000) < 15, `${f1(band(30, 200) - band(200, 2000))} dB, peak ${f1(db(peakOf(seg.l)))} dBFS`);
  noErrors('the heartbeat', got);
}

// ---- headphones put on in the middle ---------------------------------------
// The browser's report of the output is moved, as it is when the Mac switches
async function bluetoothPart() {
  const got = await lab(async () => {
    const {sound, wait} = window, {context} = sound, real = context.getOutputTimestamp.bind(context), marks = [];
    let extra = 0;
    context.getOutputTimestamp = () => { const s = real(); return {contextTime: s.contextTime - extra, performanceTime: s.performanceTime}; };
    sound.mapper.alive = true;               // without the arrival
    // The thump alone: the drone's own throb would hide where it starts
    const all = sound.mapper.beat.bind(sound.mapper);
    sound.mapper.beat = b => all(b).filter(m => m[1] === 'so_beat');
    const beat = window.beating({bpm: 72}), run = async s => { const t0 = performance.now(); while (performance.now() - t0 < 1000 * s) { beat(); await wait(15); } };
    for (const ms of [0, 168, 300]) { extra = ms / 1000; marks.push([performance.now(), ms]); await run(8); }
    await wait(700);
    return {beats: window.heartbeats, marks};
  });
  for (const [i, [from, ms]] of got.marks.entries()) {
    // The readings come every 250 ms, and two are needed; what was sent before that is late, once
    const until = got.marks[i + 1]?.[0] ?? Infinity, settled = got.beats.filter(b => b[3] > from + 800 && b[3] < until), late = settled.map(b => b[2]);
    const off = settled.map(([t]) => { const seg = cut(got.tape, t - 0.05, t + 0.05), floor = Math.max(1e-5, 4 * peakOf(seg.l.slice(0, 0.03 * SR))); return 1000 * (seg.l.findIndex(v => Math.abs(v) > Math.max(floor, 0.02 * peakOf(seg.l))) / SR - 0.05); });
    const wrong = got.beats.filter(b => b[3] > from && b[3] <= from + 800).length;
    add(`${ms} ms more output latency: beats still go out over 150 ms early`, late.length > 5 && Math.max(...late) < -150, `${f1(-Math.max(...late))} to ${f1(-Math.min(...late))} ms early, ${late.length} beats; ${wrong} sent before the change was known`);
    add(`${ms} ms more output latency: and sound within 5 ms of their stamps`, off.every(v => Math.abs(v) <= 5), off.map(f1).join(', ') + ' ms');
  }
  noErrors('the headphones', got);
}

// ---- a held "ah" with a pulse, at one rate ---------------------------------
async function ratePart(bpm) {
  const got = await lab(async bpm => {
    const {sound, wait, NODE} = window, S = {seen: true, singing: true, choir: false, rung: 4, open: 0.6, vowel: 0, pan: 0, side: 1};
    const beat = window.beating({bpm}), run = async s => { const t0 = performance.now(); while (performance.now() - t0 < 1000 * s) { beat(); await wait(15); } };
    sound.frame({...S, singing: false}, []);
    await run(4);
    sound.frame(S, [{type: 'open', velocity: 0.8}]);
    await run(1.2);
    const from = sound.context.currentTime;
    await run(14);
    const to = sound.context.currentTime;
    sound.frame({...S, singing: false}, []);
    await run(6);
    const still = sound.context.currentTime;
    await run(6);
    const quiet = sound.context.currentTime;
    // An impulse: a short sung note, on a dry stage
    sound.sonic.send('/n_set', NODE.hall, 'amp', 0);
    sound.sonic.send('/n_set', NODE.drone, 'amp', 0);
    const {beat: all} = sound.mapper;
    sound.mapper.beat = function (b) { return all.call(this, b).filter(m => m[1] !== 'so_beat'); };
    await run(1.5);
    const notes = [];
    for (let i = 0; i < 3; i++) {
      notes.push(sound.context.currentTime);
      sound.frame(S, []);
      await run(0.09);
      sound.frame({...S, singing: false}, []);
      await run(4.4);
    }
    return {from, to, still, quiet, notes, beats: window.heartbeats};
  }, bpm);
  const period = 60 / bpm, times = got.beats.map(b => b[0]), sung = cut(got.tape, got.from, got.to);
  await writeWav(join(OUT, `held-${bpm}.wav`), sung);
  const whole = fold(levels(sung), times, period), voice = fold(levels(highpass(sung, 350)), times, period);
  add(`${bpm} BPM: a held "ah" swells by 2 to 4 dB on each beat`, whole.swell >= 2 && whole.swell <= 4, `${f1(whole.swell)} dB; above 350 Hz ${f1(voice.swell)} dB; at the heart's rate alone ${f1(cycle(levels(sung), bpm / 60))} dB`);
  add(`${bpm} BPM: at its height within 60 ms after the beat`, whole.at <= 60, `${whole.at} ms; above 350 Hz ${voice.at} ms`);
  const v = vibrato(sung, 440), want = 4 * bpm / 60;
  add(`${bpm} BPM: the vibrato is ${f1(want)} Hz`, Math.abs(v.hz - want) <= 0.3 && v.cents > 12, `${f2(v.hz)} Hz, ±${f1(v.cents)} cents`);
  // The echo: the note's level against itself later, by its rise
  const lags = got.notes.map(t => {
    const env = levels(highpass(cut(got.tape, t, t + 4.2), 350), 2).map(p => 10 ** (p[1] / 20)), n = 110, a = env.slice(0, n);
    let best = [0, -1];
    for (let lag = Math.round(0.45 * period * 500); lag < 1.5 * period * 500; lag++) {
      let xy = 0, yy = 0;
      for (let i = 0; i < n; i++) { xy += a[i] * env[i + lag]; yy += env[i + lag] ** 2; }
      const c = xy / Math.sqrt(yy + 1e-12);
      if (xy > best[1]) best = [lag, xy];
    }
    const top = k => Math.max(...env.slice(Math.round(k * best[0]), Math.round(k * best[0]) + n));
    return {s: best[0] / 500, dbs: [1, 2, 3, 4].map(k => db(top(k)) - db(top(0)))};
  });
  add(`${bpm} BPM: a short note comes back ${f2(period)} s later`, lags.every(l => Math.abs(l.s - period) <= 0.02), lags.map(l => l.s.toFixed(3)).join(', ') + ' s');
  console.log(`echoes at ${bpm} BPM: ${lags[0].dbs.map(f1).join(', ')} dB against the note`);
  const still = cut(got.tape, got.still, got.quiet), drone = fold(levels(still, 20), times, period);
  await writeWav(join(OUT, `drone-${bpm}.wav`), still);
  add(`${bpm} BPM: the drone throbs, with nobody singing`, drone.swell > 3 && drone.at <= 80, `${f1(drone.swell)} dB with its thump, at ${drone.at} ms; ${loudness(join(OUT, `drone-${bpm}.wav`)).lufs} LUFS`);
  noErrors(`${bpm} BPM`, got);
}

// ---- the same without a pulse ----------------------------------------------
async function nonePart() {
  const got = await lab(async () => {
    const {sound, wait, NODE} = window, S = {seen: true, singing: true, choir: false, rung: 4, open: 0.6, vowel: 0, pan: 0, side: 1};
    sound.frame({...S, singing: false}, []);
    await wait(6000);
    const drone = sound.context.currentTime;
    await wait(5000);
    sound.frame(S, []);
    await wait(1200);
    const from = sound.context.currentTime;
    await wait(38000);
    const to = sound.context.currentTime;
    sound.sonic.send('/n_set', NODE.hall, 'amp', 0);
    sound.sonic.send('/n_set', NODE.drone, 'amp', 0);
    sound.frame({...S, singing: false}, []);
    await wait(600);
    const after = sound.context.currentTime;
    await wait(2500);
    return {drone, from, to, after};
  });
  const sung = cut(got.tape, got.from, got.to);
  const swells = [50, 60, 75, 90].map(bpm => cycle(levels(sung), bpm / 60));
  await writeWav(join(OUT, 'held-none.wav'), sung);
  add('no pulse: no swell over 0.5 dB, looked for at 50, 60, 75 and 90 BPM', Math.max(...swells) <= 0.5, swells.map(f2).join(', ') + ' dB');
  const flat = levels(cut(got.tape, got.drone, got.from - 1.4), 91.7).map(p => p[1]);
  add('no pulse: the drone is flat', Math.max(...flat) - Math.min(...flat) <= 0.5, `${f2(Math.max(...flat) - Math.min(...flat))} dB from end to end`);
  await writeWav(join(OUT, 'drone-none.wav'), cut(got.tape, got.drone, got.from - 1.4));
  const {lufs} = loudness(join(OUT, 'drone-none.wav'));
  add('no pulse: and quiet, under −30 LUFS', lufs < -30, `${lufs} LUFS`);
  add('no pulse: no vibrato', vibrato(sung, 440).cents < 8, `±${f1(vibrato(sung, 440).cents)} cents`);
  const after = db(rms(cut(got.tape, got.after, got.after + 2.4).l));
  add('no pulse: no echo', after < -80, `${f1(after)} dBFS after the note`);
  noErrors('no pulse', got);
}

// ---- 60 to 90 BPM under a held note ----------------------------------------
async function changePart() {
  const got = await lab(async () => {
    const {sound, wait} = window, S = {seen: true, singing: true, choir: false, rung: 4, open: 0.6, vowel: 0, pan: 0, side: 1};
    const beat = window.beating({bpm: 60}), run = async s => { const t0 = performance.now(); while (performance.now() - t0 < 1000 * s) { beat(); await wait(15); } };
    await run(3);
    sound.frame(S, []);
    await run(8);
    window.pulse.source.set({bpm: 90});
    await run(9);
    // Back, and there again: the level is judged over all four changes
    for (const bpm of [60, 90, 60]) { window.pulse.source.set({bpm}); await run(8); }
    return {beats: window.heartbeats};
  });
  // The first beat that is followed by a shorter one
  const i = got.beats.findIndex(b => b[1] < 0.9), at = got.beats[i][0], third = got.beats[i + 3][0], times = got.beats.map(b => b[0]);
  const seg = cut(got.tape, at - 5, at + 6);
  await writeWav(join(OUT, 'change.wav'), seg);
  const after = cut(got.tape, third, third + 4), v = vibrato(after, 440), 
    // Over both stretches at 90 BPM: six beats alone are too few for a steady answer
    again = got.beats.findIndex((b, k) => k > i + 12 && b[1] < 0.9 && got.beats[k - 1][1] >= 0.9) + 3,
    swell = fold([...levels(after), ...levels(cut(got.tape, times[again], times[again] + 4))], times, 2 / 3);
  add('60 to 90 BPM: within three beats the vibrato is 6 Hz', Math.abs(v.hz - 6) <= 0.3, `${f2(v.hz)} Hz`);
  add('60 to 90 BPM: and the swell is there, on the beat', swell.swell >= 2 && swell.at <= 60, `${f1(swell.swell)} dB at ${swell.at} ms`);
  // The level between the swells, over the beats before the change and those after it
  const trough = k => { const T = got.beats[k][1]; return rms(highpass(cut(got.tape, times[k] + 0.6 * T, times[k] + 0.95 * T), 350).l); };
  const mean = (a, b) => db(rms(Array.from({length: b - a}, (_, k) => trough(a + k)))), jumps = [];
  // A change's first beat: its length has begun to move, and had not before
  for (let k = 6; k + 7 < times.length; k++) if (Math.abs(got.beats[k][1] - got.beats[k - 1][1]) > 0.05 && Math.abs(got.beats[k - 1][1] - got.beats[k - 2][1]) < 1e-6) jumps.push([mean(k, k + 3) - mean(k - 5, k), mean(k + 3, k + 8) - mean(k - 5, k)]);
  const [over, later] = [0, 1].map(n => meanOf(jumps.map(p => p[n])));
  add('60 to 90 BPM and back: the level stays, within 1 dB', jumps.length === 4 && Math.abs(over) <= 1 && Math.abs(later) <= 1, `${f1(over)} dB over the first three beats, ${f1(later)} after; one by one ${jumps.map(p => f1(p[0])).join(', ')}`);
  const click = clicks(seg);
  add('60 to 90 BPM: no click', click < 10, `third difference at most ${f1(click)}× its median`);
  noErrors('the change', got);
}
// A click is energy at the top of the spectrum for a millisecond or two, far above its surroundings
function clicks({l}) {
  const hp = l.map((v, i) => i < 3 ? 0 : v - 3 * l[i - 1] + 3 * l[i - 2] - l[i - 3]), w = [];
  for (let i = 96; i + 96 <= hp.length; i += 96) w.push(rms(hp.slice(i, i + 96)));
  let most = 0;
  for (let i = 20; i + 20 < w.length; i += 10) { const near = w.slice(i - 20, i + 20).sort((a, b) => a - b); most = Math.max(most, near.at(-1) / near[20]); }
  return most;
}

// ---- the drone's three moods -----------------------------------------------
async function moodsPart() {
  const got = await lab(async () => {
    const {sound, wait, NODE} = window, marks = {};
    sound.frame({seen: true, singing: false, choir: false, rung: 2, open: 0, vowel: 0, pan: 0, side: 1}, []);
    sound.mapper.alive = true;
    // The depth without the throb: a beat of no size, and the heartbeat's own sound left out
    const beat = mood => sound.at(performance.now() + 60, sound.mapper.beat({t: 0, n: 0, period: 0.8, depth: 0, sure: 1, mood}).filter(m => m[1] !== 'so_beat'));
    beat(0);
    await wait(4500);
    for (const [name, mood] of [['rest', 0], ['calm', -1], ['quick', 1], ['back', 0]]) {
      beat(mood);
      const t = sound.context.currentTime;
      await wait(5200);
      marks[name] = [t, t + 3.6, sound.context.currentTime + 2];
      await wait(2200);
    }
    return {marks};
  });
  const tones = {'C2 65': 65.4, 'E3 163': 163.5, 'G3 196': 196.2, 'A3 218': 218, 'D4 294': 294.3}, table = {};
  for (const [name, [, a, b]] of Object.entries(got.marks)) {
    const seg = cut(got.tape, a, b), {power, hz} = spectrum(seg.l.map((v, i) => v + seg.r[i]), 32768);
    const at = f => 10 * Math.log10(Math.max(...power.slice(Math.round(f / hz) - 2, Math.round(f / hz) + 3)) + 1e-20);
    table[name] = Object.values(tones).map(f => at(f) - at(130.8));
    await writeWav(join(OUT, `drone-${name}.wav`), seg);
    console.log(`drone ${name.padEnd(5)} against C3 (dB): ${Object.keys(tones).map((k, i) => `${k} Hz ${table[name][i].toFixed(0)}`).join(', ')}`);
  }
  const {rest, calm, quick, back} = table;
  add('calm: a low C and an E join the fifth', calm[0] > rest[0] + 15 && calm[1] > rest[1] + 15 && calm[2] > -12);
  add('quick: A and D take the fifth\'s place', quick[2] < -20 && quick[3] > rest[3] + 15 && quick[4] > rest[4] + 15);
  add('and back at rest it is the open fifth again', back.every((v, i) => (v < -20 && rest[i] < -20) || Math.abs(v - rest[i]) < 2));
  let step = 0;
  for (const [t, a] of Object.values(got.marks)) { const l = levels(cut(got.tape, t, a), 91.7).map(p => p[1]); for (let i = 1; i < l.length; i++) step = Math.max(step, Math.abs(l[i] - l[i - 1])); }
  add('one fades into the other: no step over 1 dB from one 92 ms (a whole cycle of the chord) to the next', step <= 1, `${f2(step)} dB`);
  noErrors('the moods', got);
}

// ---- each gesture's sound alone --------------------------------------------
async function alonePart() {
const alone = await lab(async () => {
  const REST = {singing: false, choir: false, rung: 4, open: 0, vowel: 0, vib: 0, pan: 0, side: 1};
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
  marks.push(['bell', sound.context.currentTime, 3]);
  sound.sonic.send(...sound.mapper.reward({...REST}, [{type: 'bell', n: 1}], 0).onBeat[0]);
  await wait(3000);
  await quiet();
  return {marks, metrics: sound.sonic.getMetrics()};
});
{
  const late = {};
  for (const [name, t, s] of alone.marks) {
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
  const S = {singing: true, choir: false, rung: 4, open: 0.5, vowel: 0, pan: 0};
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
  return {marks};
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
  await sound.sonic.loadSynthDefs(['so_probe']);
  sound.sonic.send('/s_new', 'so_probe', 900, 1, GROUP.master, 'bus', 60);
  const beat = window.beating({bpm: 60}), singer = new Singer(), t0 = performance.now(), track = [];
  // Open in 100 ms, then all a jaw can do: wide swings, up to four a second, and throws from one frame to the next
  const jaw = t => t < 1.5 ? 0 : t < 1.6 ? 6 * (t - 1.5) : t < 3 ? 0.6 : t < 8 ? 0.4 + 0.24 * Math.cos((t - 3) * (4 + 4 * (t - 3))) : t < 10 ? (Math.floor(4 * t) % 2 ? 0.6 : 0.18) : 0;
  let opened = null;
  for (let t = 0; t < 11; t = (performance.now() - t0) / 1000) {
    const j = jaw(t), events = singer.push(performance.now(), puppet({jaw: j}));
    if (events.some(e => e.type === 'open')) opened = sound.context.currentTime;
    sound.frame(singer.state, events);
    track.push([sound.context.currentTime, singer.state.open]);
    if (t > 5) window.pulse.source.set({bpm: 90});
    beat();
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
    return Math.max(0, -24 + 24 * open - db(g[1]), db(g[1]) - (-24 + 24 * open) - 3.8);
  }).sort((a, b) => a - b);
  await writeWav(join(OUT, 'gain.wav'), gain.tape);
  add('the gain makes no errors', !gain.errors.length, gain.errors.slice(0, 3).join('; '));
  add('the voice\'s level has no jump over 1 dB between control blocks, over the pulse and its step from 60 to 90 BPM', step > 0 && step <= 1, `${step.toFixed(2)} dB at most, over ${sung.length * 2} blocks`);
  add('and follows the mouth', errors[errors.length >> 1] < 3, `median ${errors[errors.length >> 1].toFixed(1)} dB outside its range with the pulse, 50 ms behind`);
}
}

// ---- the page, played for 20 s ---------------------------------------------
async function showPart() {
  const {page, errors} = await openPage(browser, `${base}?input=pointer&heart=72`);
  await page.evaluate(`window.tape = ${TAPE}`);
  await page.click('#start');
  await page.waitForFunction(() => window.heartsong.sound);
  await page.evaluate(() => { window.__heart({bpm: 72, readS: 0}); return window.tape(window.heartsong.sound); });
  const show = await page.evaluate(async () => {
    const wait = ms => new Promise(ok => setTimeout(ok, ms)), {sound} = window.heartsong, marks = {};
    const run = async (seconds, pose) => {
      const t0 = performance.now();
      for (let t = 0; t < seconds; t = (performance.now() - t0) / 1000) { window.__inject(pose(t)); await wait(33); }
    };
    const at = rung => ({x: 0.88, y: 0.76 - 0.56 * rung / 6});
    await run(3, () => ({hand: at(2)}));
    // Phrases: a mouth that opens to a different width for each note, a hand that climbs and falls, vowels, eyebrows
    const NOTES = [[2, 0.45, 0], [3, 0.55, 0], [4, 0.6, 0.6], [3, 0.4, 0], [2, 0.5, -0.8], [1, 0.35, -0.8], [2, 0.6, 0], [4, 0.65, 0], [5, 0.65, 0.7], [4, 0.5, 0]];
    marks.from = sound.context.currentTime;
    let y = at(2).y;
    await run(10, t => {
      const [rung, wide, v] = NOTES[Math.floor(t) % NOTES.length], u = t % 1;
      y += (at(rung).y - y) * 0.3;
      return {hand: {x: 0.88, y}, jaw: u < 0.8 ? wide * Math.min(1, u / 0.1) : 0, pucker: v < 0 ? 0.18 - 0.42 * v : 0, smile: v > 0 ? 0.12 + 0.43 * v : 0, brow: t > 5 ? 0.7 : 0};
    });
    // And one note held, with the choir, into its bloom
    await run(6.5, t => ({hand: at(3), jaw: 0.5 + 0.1 * Math.sin(t), brow: t < 4 ? 0.7 : 0}));
    await run(3.5, () => ({}));
    marks.to = sound.context.currentTime;
    await run(5, () => ({}));
    marks.rest = sound.context.currentTime;
    await run(6, () => ({}));
    marks.end = sound.context.currentTime;
    return {marks, perf: window.heartsong.perf, blooms: window.heartsong.view.stats.blooms, metrics: sound.sonic.getMetrics()};
  });
  const tape = unpack(await page.evaluate(() => window.recorded()));
  const {marks} = show, played = cut(tape, marks.from, marks.to), rest = cut(tape, marks.rest, marks.end);
  await writeWav(join(OUT, 'performance.wav'), played);
  await writeWav(join(OUT, 'rest.wav'), rest);
  const full = loudness(join(OUT, 'performance.wav')), phone = loudness(join(OUT, 'performance.wav'), 'highpass=f=250:p=2,highpass=f=250:p=2,');
  const still = loudness(join(OUT, 'rest.wav')), small = loudness(join(OUT, 'rest.wav'), 'highpass=f=250:p=2,highpass=f=250:p=2,');
  const top = Math.max(peakOf(played.l), peakOf(played.r)), dc = Math.max(Math.abs(meanOf(played.l)), Math.abs(meanOf(played.r)));
  add('a performance with a pulse: loudness −18 to −14 LUFS', full.lufs >= -18 && full.lufs <= -14, `${full.lufs} LUFS, range ${full.range} LU`);
  add('it bloomed', show.blooms === 1);
  add('no sample over the ceiling, −1.5 dBFS', db(top) <= -1.5 && played.l.every(Number.isFinite), `${f2(db(top))} dBFS`);
  add('true peak under −1 dBFS', full.peak <= -1, `${full.peak} dBTP`);
  add('no DC', dc < 1e-3, dc.toExponential(1));
  add('on small speakers (above 250 Hz) less than 4 LU quieter', full.lufs - phone.lufs < 4, `${phone.lufs} LUFS`);
  add('nobody singing: only the heart and its drone, at least 8 LU under the singing', full.lufs - still.lufs >= 8, `${still.lufs} LUFS; above 250 Hz ${small.lufs}`);
  add('from the face\'s message to the sound\'s, under 2 ms', show.perf.handleMs < 2 && show.perf.handleMaxMs < 5, `${f2(show.perf.handleMs)} ms, at most ${f2(show.perf.handleMaxMs)} ms`);
  add('no beat sent late', show.perf.late === 0 && show.perf.beats > 20, `${show.perf.beats} beats`);
  add('no errors on the page', !errors.length, errors.slice(0, 3).join('; '));
  add('the engine keeps up', show.metrics.audioHealthPct >= 95, `${show.metrics.audioHealthPct} %`);
  await page.close();
}

// ---- a crowd ---------------------------------------------------------------
async function crowdPart() {
const crowd = await lab(async () => {
  const {sound, wait} = window, S = {singing: true, choir: true, rung: 2, open: 1, vowel: 0, side: 1, pan: 0};
  sound.frame(S, [{type: 'open', velocity: 1}, {type: 'choir', on: true}]);
  sound.reward(S, [{type: 'bloom'}], performance.now());
  const beat = window.beating({bpm: 100}), busy = setInterval(beat, 20);
  await wait(2500);
  const from = sound.context.currentTime;
  await wait(1000);
  const hit = sound.context.currentTime;
  for (let i = 0; i < 20; i++) {
    sound.frame({...S, rung: i % 7}, [{type: 'open', velocity: 1}, {type: 'step', from: 0, to: i % 7, sung: true}]);
    sound.reward(S, [{type: 'bell', n: 1 + i % 8}], performance.now());
    await wait(12);
  }
  await wait(1500);
  clearInterval(busy);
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

const parts = {alone: alonePart, beats: beatsPart, bluetooth: bluetoothPart, slow: () => ratePart(60), quick: () => ratePart(90), none: nonePart, change: changePart,
  moods: moodsPart, vowels: vowelsPart, gain: gainPart, show: showPart, crowd: crowdPart};
console.log(`WAVs in ${OUT}`);
await Promise.all([['alone', 'beats'], ['show', 'change'], ['vowels', 'crowd', 'gain'], ['slow'], ['quick'], ['none'], ['moods', 'bluetooth']].map(async line => {
  for (const name of line) if (only.includes(name)) await parts[name]();
}));
await browser.close();
server.close();
process.exit(report(checks) ? 1 : 0);
