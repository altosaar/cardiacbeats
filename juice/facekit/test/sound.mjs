// The sound engine in Chrome, recorded sample by sample as it leaves the
// engine. Each sound alone (onset, spectrum, envelope), sixteen hits a
// second, the bed alone, and a 20 s performance played on the page through
// __inject. Loudness needs ffmpeg.
//
// Usage: node juice/facekit/test/sound.mjs [--out <dir for the WAVs>] [--headed]

import {writeFile, mkdtemp, mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {trace} from './traces.js';
import {STEP_S} from '../src/groove.js';
import {VOICE} from '../src/mapping.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SR = 48000, CEILING = 10 ** (-3 / 20);
const i = process.argv.indexOf('--out');
const out = i < 0 ? await mkdtemp(join(tmpdir(), 'facekit-')) : process.argv[i + 1];
await mkdir(out, {recursive: true});
const server = await serve(ROOT);
const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required']});
const DRUMS = ['kick', 'snare', 'hat', 'openhat', 'clap', 'rim'];
const errors = [];
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

// The page, started, with a tape on the engine's output
async function open() {
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  await page.goto(`http://localhost:${server.address().port}/juice/facekit/?input=pointer`);
  await page.click('#start');
  await page.waitForFunction(() => window.facekit.started, null, {timeout: 60000});
  await page.evaluate(async () => {
    const {sound} = window.facekit;
    sound.sonic.on?.('error', e => console.error(`scsynth: ${e?.message ?? e}`));
    const code = `registerProcessor('tape', class extends AudioWorkletProcessor {
      process([x]) { if (x.length) this.port.postMessage([currentFrame, x[0].slice(), (x[1] ?? x[0]).slice()]); return true; } });`;
    await sound.context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})));
    const tape = new AudioWorkletNode(sound.context, 'tape');
    let blocks = [];
    tape.port.onmessage = e => blocks.push(e.data);
    sound.sonic.node.connect(tape);
    window.wait = ms => new Promise(ok => setTimeout(ok, ms));
    window.rewind = () => { blocks = []; };
    // [first frame, base64 of interleaved float32]
    window.recording = () => {
      const from = blocks[0][0], n = blocks.at(-1)[0] - from + 128, x = new Float32Array(2 * n);
      for (const [f, l, r] of blocks) for (let k = 0; k < 128; k++) { x[2 * (f - from + k)] = l[k]; x[2 * (f - from + k) + 1] = r[k]; }
      const bytes = new Uint8Array(x.buffer);
      let s = '';
      for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
      return {from, b64: btoa(s)};
    };
    await wait(1500);
  });
  return page;
}
function tape({from, b64}) {
  const b = Buffer.from(b64, 'base64'), x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), n = x.length / 2;
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let k = 0; k < n; k++) { l[k] = x[2 * k]; r[k] = x[2 * k + 1]; }
  return {from, l, r, n, x};
}
async function wav(name, {x}) {
  const h = Buffer.alloc(44), pcm = Buffer.from(x.buffer);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 8, 28);
  h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  const path = join(out, `${name}.wav`);
  await writeFile(path, Buffer.concat([h, pcm]));
  return path;
}
const slice = (t, a, b) => ({from: t.from + a, l: t.l.slice(a, b), r: t.r.slice(a, b), n: b - a, x: t.x.slice(2 * a, 2 * b)});
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const db = v => 20 * Math.log10(Math.max(v, 1e-9));
function levels({l, r, n}) {
  let peak = 0, sum = 0, dcL = 0, dcR = 0, bad = 0, jump = 0;
  for (let k = 0; k < n; k++) {
    if (!Number.isFinite(l[k] + r[k])) bad++;
    peak = Math.max(peak, Math.abs(l[k]), Math.abs(r[k]));
    sum += l[k] ** 2 + r[k] ** 2; dcL += l[k]; dcR += r[k];
    if (k) jump = Math.max(jump, Math.abs(l[k] - l[k - 1]));
  }
  return {peak, rms: Math.sqrt(sum / 2 / n), dc: Math.max(Math.abs(dcL), Math.abs(dcR)) / n, bad, jump};
}
function loudness(path, filter = '') {
  const s = execFileSync('sh', ['-c', `ffmpeg -hide_banner -nostats -i "${path}" -af "${filter}ebur128=peak=true" -f null - 2>&1`]).toString();
  const end = s.slice(s.lastIndexOf('Summary:'));
  return {lufs: Number(/I:\s+(-?[\d.]+|-inf)/.exec(end)[1].replace('-inf', '-99')), tp: Number(/Peak:\s+(-?[\d.]+|-inf)/.exec(end)[1].replace('-inf', '-99'))};
}
// Power spectrum of a stretch, averaged over Hann windows, as [Hz, dB]
function spectrum(x, size = 4096) {
  const p = new Float64Array(size / 2);
  for (let at = 0; at < Math.max(1, x.length - size / 2); at += size / 2) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let k = 0; k < size; k++) re[k] = (x[at + k] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * k / size));
    fft(re, im);
    for (let k = 0; k < size / 2; k++) p[k] += re[k] ** 2 + im[k] ** 2;
  }
  return Array.from(p, (v, k) => [k * SR / size, 10 * Math.log10(v + 1e-20)]);
}
function fft(re, im) {
  const n = re.length;
  for (let a = 1, b = 0; a < n; a++) {
    let bit = n >> 1;
    for (; b & bit; bit >>= 1) b ^= bit;
    b ^= bit;
    if (a < b) { [re[a], re[b]] = [re[b], re[a]]; [im[a], im[b]] = [im[b], im[a]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    for (let a = 0; a < n; a += len) {
      for (let k = 0; k < len / 2; k++) {
        const w = -2 * Math.PI * k / len, c = Math.cos(w), s = Math.sin(w), u = a + k, v = u + len / 2;
        const xr = re[v] * c - im[v] * s, xi = re[v] * s + im[v] * c;
        re[v] = re[u] - xr; im[v] = im[u] - xi; re[u] += xr; im[u] += xi;
      }
    }
  }
}
const bandPeak = (s, a, b) => Math.max(...s.filter(([f]) => f >= a && f < b).map(p => p[1]));
const centroid = s => { let a = 0, b = 0; for (const [f, d] of s) { const p = 10 ** (d / 10); a += f * p; b += p; } return a / b; };

// Three pages at once, for time
async function alone() {
// ---- each sound alone ---------------------------------------------------------
const page = await open();
const metrics = await page.evaluate(() => window.facekit.sound.load());
check('every SynthDef loads', metrics.loadedSynthDefs === undefined || metrics.loadedSynthDefs >= 15, `${metrics.loadedSynthDefs ?? 'no errors from loadSynthDefs'}`);
// Soft to hard, several times: when each was sent and what came of it
for (const drum of DRUMS) {
  const sent = await page.evaluate(async drum => {
    rewind();
    await wait(200);
    const {sound} = window.facekit, at = [];
    for (let k = 0; k < 7; k++) {
      // The engine renders in blocks; a send falls anywhere within one
      const t = sound.context.currentTime;
      sound.hit({drum, v: [0.7, 1, 0.2][k % 3]}, 0.5, {pocket: false, note: null});
      at.push(t);
      await wait(760 + Math.random() * 10);
    }
    return {at, rec: recording()};
  }, drum);
  const t = tape(sent.rec), noise = 1e-5;
  const hits = sent.at.map(at => {
    const a = Math.round(at * SR) - t.from;
    let peak = 0, k = a - 64;
    for (let j = a; j < a + 9600; j++) peak = Math.max(peak, Math.abs(t.l[j] ?? 0));
    while (k < a + 4800 && Math.abs(t.l[k] ?? 0) < Math.max(noise, 0.05 * peak)) k++;
    // How long until it stays 40 dB under its peak
    let end = a + 35000;
    while (end > a && Math.abs(t.l[end] ?? 0) < 0.01 * peak) end--;
    let early = 0;
    for (let j = k; j < k + 480; j++) early = Math.max(early, Math.abs(t.l[j]));
    return {onset: 1000 * (k - a) / SR, peak: db(peak), len: 1000 * (end - k) / SR, early: db(early / peak), at: k};
  });
  const path = await wav(drum, slice(t, hits[0].at - 480, Math.min(t.n, hits[2].at + 35000)));
  const med = a => [...a].sort((x, y) => x - y)[a.length >> 1], on = hits.map(h => h.onset);
  const s = spectrum(t.l.slice(hits[0].at, hits[0].at + 14400)), top = Math.max(...s.map(p => p[1])), hz = s.find(p => p[1] === top)[0];
  const same = new Set(hits.map(h => h.peak.toFixed(3))).size;
  console.log(`     ${drum.padEnd(8)} peaks ${hits.slice(0, 3).map(h => h.peak.toFixed(1)).join(' / ')} dB (v 0.7, 1, 0.2)   −40 dB after ${med(hits.map(h => h.len)).toFixed(0)} ms   first 10 ms ${hits[0].early.toFixed(1)} dB of the peak   strongest ${hz.toFixed(0)} Hz, centroid ${centroid(s).toFixed(0)} Hz   ${path}`);
  check(`${drum}: sounds within ${drum === 'kick' ? 5 : 10} ms of the send`, med(on) < (drum === 'kick' ? 5 : 10) && Math.max(...on) < 10,
    `median ${med(on).toFixed(1)}, ${Math.min(...on).toFixed(1)} to ${Math.max(...on).toFixed(1)} ms`);
  check(`${drum}: a hard hit is louder, no two alike`, hits[1].peak > hits[2].peak + 4 && same >= 6, `${(hits[1].peak - hits[2].peak).toFixed(1)} dB`);
  // Where each voice ends and its synth goes: no step in the wave. The largest second difference, a click's mark, against the hit's own
  const bend = (x, y) => { let m = 0; for (let j = x; j < y; j++) m = Math.max(m, Math.abs(t.l[j + 1] - 2 * t.l[j] + t.l[j - 1])); return m; };
  const click = Math.max(...hits.map(h => bend(h.at + Math.round((VOICE[drum].life - 0.015) * SR), h.at + Math.round((VOICE[drum].life + 0.03) * SR)) / bend(h.at, h.at + 2400)));
  check(`${drum}: no click at its end`, db(click) < -30, `${db(click).toFixed(0)} dB of the attack`);
  if (drum === 'kick') {
    const above = bandPeak(s, 200, 20000) - top;
    check('kick: energy above 200 Hz within 12 dB of its peak', above > -12, `${above.toFixed(1)} dB`);
  }
}

// The open hat, choked
const choke = await page.evaluate(async () => {
  rewind();
  await wait(100);
  const {sound} = window.facekit;
  sound.hit({drum: 'openhat', v: 1}, 0.5, {pocket: false, note: null});
  await wait(200);
  const at = sound.context.currentTime;
  sound.choke();
  await wait(500);
  return {at, rec: recording()};
});
{
  const t = tape(choke.rec), a = Math.round(choke.at * SR) - t.from, rms = (x, y) => Math.sqrt(t.l.slice(x, y).reduce((s, v) => s + v * v, 0) / (y - x));
  const drop = db(rms(a + 2400, a + 3360) / rms(a - 960, a));
  check('the open hat is choked within 50 ms', drop < -15, `${drop.toFixed(1)} dB; the rest is the room`);
}

await page.close();
}
async function crowds() {
// ---- sixteen hits a second for 5 s ----------------------------------------------
const page = await open();
const busy = await page.evaluate(async drums => {
  rewind();
  const {sound} = window.facekit, t0 = performance.now();
  let most = 0;
  for (let k = 0; k < 80; k++) {
    await wait(Math.max(0, t0 + k * 62.5 - performance.now()));
    sound.hit({drum: drums[k % 6], v: 1}, k % 5 / 4, {pocket: k % 2 === 0, note: k % 4 === 0 ? 81 : null});
    most = Math.max(most, sound.voices);
  }
  await wait(1200);
  return {most, rec: recording(), load: sound.load()};
}, DRUMS);
{
  const t = tape(busy.rec), v = levels(t), path = await wav('busy', t), l = loudness(path);
  check('sixteen hits a second stay under the ceiling', v.peak <= CEILING + 1e-4 && !v.bad && l.tp < -1, `sample peak ${db(v.peak).toFixed(2)} dBFS, true peak ${l.tp} dBTP, ${l.lufs} LUFS`);
  check('at most 20 voices', busy.most <= 20, `${busy.most}`);
}
// Twenty at once
const pile = await page.evaluate(async drums => {
  rewind();
  await wait(100);
  for (let k = 0; k < 26; k++) window.facekit.sound.hit({drum: drums[k % 6], v: 1}, 0.5, {pocket: false, note: null});
  await wait(1500);
  return recording();
}, DRUMS);
{
  const t = tape(pile), v = levels(t);
  check('26 at once: no sample over the ceiling, and silence after', v.peak <= CEILING + 1e-4 && !v.bad && levels(slice(t, t.n - 9600, t.n)).peak < 1e-3, `${db(v.peak).toFixed(2)} dBFS`);
}

// ---- the bed alone, and its end ---------------------------------------------------
await wait(1000);
const bedOnly = await page.evaluate(async () => {
  // The clock of the page's own groove: one hit unheard, then nobody acts
  const {groove, sound} = window.facekit;
  rewind();
  groove.hit(sound.time());
  await wait(13500);
  return recording();
});
{
  const t = tape(bedOnly), path = await wav('bed', slice(t, 0, 8 * SR)), l = loudness(path);
  check('the bed alone is under −30 LUFS', l.lufs < -30 && l.lufs > -48, `${l.lufs} LUFS`);
  const end = levels(slice(t, 12.7 * SR, t.n));
  check('and is gone after 8 s without a hit and a fade', end.peak < 1e-4, `${db(end.peak).toFixed(0)} dBFS`);
}

await page.close();
}
async function performance20() {
// ---- a performance: 20 s at the page, through __inject -----------------------------
// A beat in the bed's time with a few loose hits; every movement with its
// companions and noise, at 30 frames a second
const beat = [];
const LAG = 70;                   // the movement starts this much before its sound
for (let bar = 0; bar < 8; bar++) {
  const at = (step, drum, loose = 0) => beat.push({drum, at: 1000 + 1000 * (bar * 16 + step) * STEP_S + loose - (drum === 'hat' ? LAG : LAG + 10), speed: 1 + 0.4 * ((bar + step) % 3) / 2});
  at(0, 'kick'); at(4, 'snare'); at(8, 'kick'); at(12, bar % 2 ? 'clap' : 'snare');
  for (const s of [2, 6, 10]) at(s, 'hat');
  if (bar % 2) { at(5, 'kick', 65); at(9, 'rim'); } else at(13.9, bar === 4 ? 'openhat' : 'hat');
}
const frames = trace(beat, {ms: 21000, noise: 0.02});
const page = await open();
const show = await page.evaluate(async frames => {
  const {count, perf} = window.facekit;
  for (const k in count) count[k] = 0;
  perf.sendMax = 0;
  rewind();
  const t0 = performance.now() - frames[0].t + 50, cost = [];
  let streak = 0;
  for (const f of frames) {
    await wait(Math.max(0, t0 + f.t - performance.now()));
    const u = (f.t - 1000) / 21000, a = performance.now();
    window.__inject({...f.sample, yaw: 22 * Math.sin(u * 12), faceHeight: 0.45 + 0.2 * Math.sin(u * 7)}, t0 + f.t);
    cost.push(performance.now() - a);
    streak += window.facekit.groove.streak ? 1 : 0;
  }
  await wait(300);
  return {rec: recording(), count: {...count}, perf: {...perf}, cost: Math.max(...cost), streak: streak / frames.length, load: window.facekit.sound.load()};
}, frames);
await page.close();
{
  const t = tape(show.rec), v = levels(t), path = await wav('show', t), l = loudness(path), phone = loudness(path, 'highpass=f=200:p=2,highpass=f=200:p=2,');
  console.log(`     ${path}`);
  console.log(`     hits ${JSON.stringify(show.count)}, in a streak ${(100 * show.streak).toFixed(0)} % of the time`);
  check('the performance has no sample over the ceiling, none bad', v.peak <= CEILING + 1e-4 && !v.bad, `${db(v.peak).toFixed(2)} dBFS`);
  check('true peak under −1 dBTP', l.tp < -1, `${l.tp} dBTP`);
  check('loudness −18 to −14 LUFS', l.lufs >= -18 && l.lufs <= -14, `${l.lufs} LUFS; above 200 Hz, as a laptop plays it, ${phone.lufs}`);
  check('no DC', v.dc < 1e-3, `${v.dc.toExponential(1)}`);
  const asked = beat.length, got = Object.entries(show.count).filter(([k]) => DRUMS.includes(k)).reduce((s, [, n]) => s + n, 0);
  check('every movement of the performance sounded once', got === asked, `${got} of ${asked}`);
  check('gesture to sound command under 2 ms', show.perf.sendMs < 2, `mean ${show.perf.sendMs.toFixed(2)} ms, most ${show.perf.sendMax.toFixed(2)} ms`);
  check('the audio engine keeps up', show.load.audioHealthPct === undefined || show.load.audioHealthPct >= 95, `${show.load.audioHealthPct} %`);
}
}
await Promise.all([alone(), crowds(), performance20()]);
await browser.close();
server.close();
check('no page or engine errors', !errors.length, errors.slice(0, 5).join('; '));
process.exit(failed ? 1 : 0);
