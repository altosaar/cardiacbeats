// The sound engine in Chrome, recorded sample by sample as it leaves the
// engine. Each sound alone (onset, spectrum, envelope), the heartbeat against
// its stamp from 60 to 90 BPM, the mouth's filter, sixteen hits a second, the
// bed alone, and a 20 s performance with a pulse, played on the page through
// __inject. Four pages at once. Loudness needs ffmpeg.
//
// Usage: node heartjuice/pulsekit/test/sound.mjs [--out <dir for the WAVs>] [--only alone,heartbeat,crowds,performance] [--headed]

import {writeFile, mkdtemp, mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {trace} from './traces.js';
import {VOICE} from '../src/mapping.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SR = 48000, CEILING = 10 ** (-3 / 20);
const i = process.argv.indexOf('--out');
const out = i < 0 ? await mkdtemp(join(tmpdir(), 'pulsekit-')) : process.argv[i + 1];
await mkdir(out, {recursive: true});
const server = await serve(ROOT);
const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required']});
const DRUMS = ['tom', 'snare', 'hat', 'openhat', 'clap', 'rim'];
const errors = [];
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

// The page, started, with a tape on the engine's output
async function open() {
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  await page.goto(`http://localhost:${server.address().port}/heartjuice/pulsekit/?input=pointer&heart=0`);
  await page.click('#start');
  await page.waitForFunction(() => window.pulsekit.started, null, {timeout: 60000});
  await page.evaluate(async () => {
    const {sound} = window.pulsekit;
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
const power = (s, a, b) => 10 * Math.log10(s.reduce((m, [f, d]) => f >= a && f < b ? m + 10 ** (d / 10) : m, 1e-20));
// The part over a frequency, against the whole, in dB
const share = (s, hz) => power(s, hz, 20000) - power(s, 0, 20000);
const centroid = s => { let a = 0, b = 0; for (const [f, d] of s) { const p = 10 ** (d / 10); a += f * p; b += p; } return a / b; };

// Three pages at once, for time
async function alone() {
// ---- each sound alone ---------------------------------------------------------
const page = await open();
const metrics = await page.evaluate(() => window.pulsekit.sound.load());
check('every SynthDef loads', metrics.loadedSynthDefs === undefined || metrics.loadedSynthDefs >= 19, `${metrics.loadedSynthDefs ?? 'no errors from loadSynthDefs'}`);
// Soft to hard, several times: when each was sent and what came of it
for (const drum of DRUMS) {
  const sent = await page.evaluate(async drum => {
    rewind();
    await wait(200);
    const {sound} = window.pulsekit, at = [];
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
  check(`${drum}: sounds within ${10} ms of the send`, med(on) < (10) && Math.max(...on) < 10,
    `median ${med(on).toFixed(1)}, ${Math.min(...on).toFixed(1)} to ${Math.max(...on).toFixed(1)} ms`);
  check(`${drum}: a hard hit is louder, no two alike`, hits[1].peak > hits[2].peak + 4 && same >= 6, `${(hits[1].peak - hits[2].peak).toFixed(1)} dB`);
  // Where each voice ends and its synth goes: no step in the wave. The largest second difference, a click's mark, against the hit's own
  const bend = (x, y) => { let m = 0; for (let j = x; j < y; j++) m = Math.max(m, Math.abs(t.l[j + 1] - 2 * t.l[j] + t.l[j - 1])); return m; };
  const click = Math.max(...hits.map(h => bend(h.at + Math.round((VOICE[drum].life - 0.015) * SR), h.at + Math.round((VOICE[drum].life + 0.03) * SR)) / bend(h.at, h.at + 2400)));
  check(`${drum}: no click at its end`, db(click) < -30, `${db(click).toFixed(0)} dB of the attack`);
}

// The room: near nothing before the first beat, then 0.6 s, longer in half-time
const rooms = await page.evaluate(async () => {
  const {sound} = window.pulsekit, out = [];
  for (const [amp, long] of [[0.1, 0], [0.9, 0], [0.9, 1]]) {
    sound.sonic.send('/n_set', 201, 'amp', amp, 'long', long);
    await wait(1800);
    rewind();
    await wait(60);
    const at = sound.context.currentTime;
    sound.hit({drum: 'snare', v: 1}, 0.5, {pocket: false, note: null});
    await wait(1300);
    out.push({at, rec: recording()});
  }
  return out;
});
{
  const tail = rooms.map(({at, rec}) => { const t = tape(rec), a = Math.round(at * SR) - t.from, r = (x, y) => levels(slice(t, a + Math.round(x * SR), a + Math.round(y * SR))).rms; return db(r(0.35, 0.6) / r(0, 0.1)); });
  check('the room is dry before the first beat, there after it, and long in half-time', tail[0] < tail[1] - 12 && tail[2] > tail[1] + 6, `0.35 to 0.6 s after a snare: ${tail.map(v => v.toFixed(0)).join(', ')} dB of it`);
}

// The open hat, choked
const choke = await page.evaluate(async () => {
  rewind();
  await wait(100);
  const {sound} = window.pulsekit;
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
// ---- the heartbeat: where it lands, and what it is made of ---------------------
async function heartbeat() {
const page = await open();
// 60 BPM, then 90: beats given outright, the bed silent; when each should leave the engine
const run = await page.evaluate(async () => {
  const {sound, band} = window.pulsekit, heart = sound.heart, bed = sound.bed, want = [], steps = new Map();
  sound.heart = b => { const c = sound.toContext(b.t), late = heart(b); want.push({at: c, late, first: b.first}); return late; };
  sound.bed = () => {};
  const beats = [];
  for (let i = 0, t = performance.now() + 900; i < 21; i++) { const bpm = i < 8 ? 60 : 90; beats.push({t, bpm}); t += 60000 / bpm; }
  const given = beats.map(b => ({...b}));
  rewind();
  window.__heart({beats});
  while (performance.now() < given.at(-1).t + 600) { for (const s of band.grid) if (s.sent) steps.set(s.n, s.t); await wait(15); }
  Object.assign(sound, {heart, bed});
  return {want, given, steps: [...steps], rec: recording()};
});
{
  const t = tape(run.rec), path = await wav('heart-60-90', t);
  // The onset: the first sample over 6 % of this beat's peak
  const err = run.want.slice(1).map(w => {
    const a = Math.round(w.at * SR) - t.from;
    let peak = 0, k = a - 1440;
    for (let j = a - 480; j < a + 4800; j++) peak = Math.max(peak, Math.abs(t.l[j] ?? 0));
    while (k < a + 4800 && Math.abs(t.l[k] ?? 0) < 0.06 * peak) k++;
    return 1000 * (k - a) / SR;
  });
  const worst = Math.max(...err.map(Math.abs));
  check('60 then 90 BPM: a kick on every beat, within 5 ms of its stamp in the recording', run.want.length === 21 && worst < 5 && run.want.every(w => w.late <= 0), `${run.want.length} beats, ${Math.min(...err).toFixed(1)} to ${Math.max(...err).toFixed(1)} ms   ${path}`);
  const off = run.steps.filter(([n]) => run.given[(n >> 2) + 1]).map(([n, at]) => { const k = n >> 2, a = run.given[k].t, b = run.given[k + 1].t; return Math.abs(at - (a + (n % 4) * (b - a) / 4)); });
  check('the steps divide every interval in four, the one at the change too', off.length >= 76 && Math.max(...off) < 30, `${off.length} steps, at most ${Math.max(...off).toFixed(1)} ms off`);
}
// One beat each: sure, unsure, at three rates
const one = await page.evaluate(async () => {
  const {sound} = window.pulsekit, at = [];
  rewind();
  for (const b of [{bpm: 60, sure: 1}, {bpm: 60, sure: 0.2}, {bpm: 120, sure: 1}]) {
    const t = performance.now() + 400;     // more than a Bluetooth output's latency
    at.push(sound.toContext(t));
    sound.heart({t, ...b});
    await wait(1300);
  }
  return {at, rec: recording()};
});
{
  const t = tape(one.rec), from = one.at.map(a => Math.round(a * SR) - t.from), path = await wav('heart', slice(t, from[0] - 480, t.n));
  const peak = (a, b) => levels(slice(t, a, b)).peak, sp = from.map(a => spectrum(t.l.slice(a, a + 12000))), top = sp.map(s => Math.max(...s.map(p => p[1])));
  const above = bandPeak(sp[0], 200, 20000) - top[0];
  console.log(`     heart    peak ${db(peak(from[0], from[0] + 9600)).toFixed(1)} dB, strongest ${sp[0].find(p => p[1] === top[0])[0].toFixed(0)} Hz, centroid ${centroid(sp[0]).toFixed(0)} Hz sure and ${centroid(sp[1]).toFixed(0)} Hz unsure   ${path}`);
  check('the heartbeat has energy above 200 Hz within 12 dB of its peak', above > -12, `${above.toFixed(1)} dB`);
  const dub = i => db(peak(from[i] + Math.round((i === 2 ? 0.145 : 0.295) * SR), from[i] + Math.round((i === 2 ? 0.3 : 0.45) * SR)) / peak(from[i], from[i] + 7200));
  check('its second thump is there at 0.3 of the beat, well under the first', dub(0) < -5 && dub(0) > -18, `${dub(0).toFixed(1)} dB`);
  check('an unsure beat is quieter and rounder', db(peak(from[1], from[1] + 9600) / peak(from[0], from[0] + 9600)) < -3 && share(sp[1], 600) < share(sp[0], 600) - 6, `over 600 Hz: ${share(sp[0], 600).toFixed(0)} dB of it, unsure ${share(sp[1], 600).toFixed(0)} dB; its level ${db(peak(from[1], from[1] + 9600) / peak(from[0], from[0] + 9600)).toFixed(1)} dB`);
  const bend = (x, y) => { let m = 0; for (let j = x; j < y; j++) m = Math.max(m, Math.abs(t.l[j + 1] - 2 * t.l[j] + t.l[j - 1])); return m; };
  check('no click where a heartbeat ends', db(bend(from[0] + 0.44 * SR, from[0] + 0.7 * SR) / bend(from[0], from[0] + 2400)) < -30, `${db(bend(from[0] + 0.44 * SR, from[0] + 0.7 * SR) / bend(from[0], from[0] + 2400)).toFixed(0)} dB of the attack`);
}
// The mouth over the bed and the heart's tail; the texture while the heart is read
const wah = await page.evaluate(async () => {
  const {sound} = window.pulsekit, out = {}, face = sound.face, listen = sound.listen;
  // The page's own drawn face is at rest and says so on every frame: not now
  sound.face = sound.listen = () => {};
  const bass = () => sound.bed([{t: performance.now() + 60, kind: 'bass', level: 1, midi: 33, fifth: 0, dur: 0.9}]);
  for (const mouth of [0, 1]) {
    face({yaw: 0, mouth});
    await wait(700);
    rewind(); bass(); await wait(900);
    out[mouth] = recording();
  }
  face({yaw: 0, mouth: 0});
  await wait(500);
  rewind();
  for (let i = 0; i <= 60; i++) { listen(i / 60); await wait(60); }
  out.listen = recording();
  listen(null);
  await wait(900);
  rewind(); await wait(300);
  out.after = recording();
  return out;
});
{
  const shut = tape(wah[0]), wide = tape(wah[1]), c = [shut, wide].map(t => power(spectrum(t.l), 250, 6000)), listen = tape(wah.listen), path = await wav('listen', listen), l = loudness(path);
  await wav('wah-shut', shut); await wav('wah-open', wide);
  check('an open mouth uncovers the bass', c[1] > c[0] + 9, `${(c[1] - c[0]).toFixed(1)} dB more between 250 Hz and 6 kHz, level ${db(levels(wide).rms / levels(shut).rms).toFixed(1)} dB`);
  const third = listen.n / 3 | 0, rise = [0, 2].map(k => { const s = spectrum(listen.l.slice(k * third, (k + 1) * third)); return s.filter(p => p[0] > 60 && p[0] < 600).reduce((a, b) => b[1] > a[1] ? b : a)[0]; });
  check('the listening texture is quiet, rises, and lets go', l.lufs < -30 && l.lufs > -52 && rise[1] > 1.15 * rise[0] && levels(tape(wah.after)).peak < 2e-3, `${l.lufs} LUFS, ${rise.map(v => v.toFixed(0)).join(' → ')} Hz`);
}
await page.close();
}
async function crowds() {
// ---- sixteen hits a second for 5 s ----------------------------------------------
const page = await open();
const busy = await page.evaluate(async drums => {
  rewind();
  const {sound} = window.pulsekit, t0 = performance.now();
  let most = 0;
  for (let k = 0; k < 80; k++) {
    await wait(Math.max(0, t0 + k * 62.5 - performance.now()));
    if (k % 11 === 0) sound.heart({t: performance.now() + 100, bpm: 90, sure: 1});
    sound.hit({drum: drums[k % 6], v: 1, wide: k % 4 / 3}, k % 5 / 4, {pocket: k % 2 === 0, note: k % 4 === 0 ? 81 : null});
    most = Math.max(most, sound.voices);
  }
  await wait(1200);
  return {most, rec: recording(), load: sound.load()};
}, DRUMS);
{
  const t = tape(busy.rec), v = levels(t), path = await wav('busy', t), l = loudness(path);
  check('sixteen hits a second over the heart stay under the ceiling', v.peak <= CEILING + 1e-4 && !v.bad && l.tp < -1, `sample peak ${db(v.peak).toFixed(2)} dBFS, true peak ${l.tp} dBTP, ${l.lufs} LUFS`);
  check('at most 20 voices', busy.most <= 20, `${busy.most}`);
}
// Twenty at once
const pile = await page.evaluate(async drums => {
  rewind();
  await wait(100);
  for (let k = 0; k < 26; k++) window.pulsekit.sound.hit({drum: drums[k % 6], v: 1}, 0.5, {pocket: false, note: null});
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
  // The band on a heart at 72 whose kicks are not sent
  const {sound} = window.pulsekit, heart = sound.heart, beats = [];
  sound.heart = () => -1;
  sound.long(0);
  for (let i = 0, t = performance.now() + 600; i < 16; i++, t += 60000 / 72) beats.push({t, bpm: 72});
  window.__heart({beats});
  await wait(3800);
  rewind();
  await wait(8000);
  sound.heart = heart;
  return recording();
});
{
  const t = tape(bedOnly), path = await wav('bed', t), l = loudness(path);
  check('the bed alone is under −30 LUFS, and there', l.lufs < -30 && l.lufs > -42, `${l.lufs} LUFS`);
}

await page.close();
}
async function performance20() {
// ---- a performance: 20 s at the page, through __inject -----------------------------
// A heart that goes from 66 to 84 BPM, a beat in its time with a few loose hits,
// every movement with its companions and noise, at 30 frames a second
const pulse = [];
for (let i = 0, t = 1000; t < 21500; i++) { const bpm = 66 + 18 * Math.min(1, Math.max(0, (t - 7000) / 8000)); pulse.push({t, bpm}); t += 60000 / bpm; }
const beat = [], LAG = 70;        // the movement starts this much before its sound
const when = step => { const k = step >> 2; return pulse[k + 1] ? pulse[k].t + (step % 4 + step % 1) / 4 * (pulse[k + 1].t - pulse[k].t) : null; };
for (let bar = 0; 16 * bar + 14 < 4 * (pulse.length - 1); bar++) {
  const at = (step, drum, loose = 0) => beat.push({drum, at: when(16 * bar + step) + loose - (drum === 'hat' ? LAG : LAG + 10), speed: 1 + 0.4 * ((bar + step) % 3) / 2});
  at(4, 'snare'); at(12, bar % 2 ? 'clap' : 'snare');
  for (const s of [2, 6, 10]) at(s, 'hat');
  if (bar % 2) { at(7, 'tom'); at(9, 'rim', 60); } else at(14, bar === 2 ? 'openhat' : 'hat');
}
const frames = trace(beat, {ms: 21000, noise: 0.02});
const page = await open();
const show = await page.evaluate(async ({frames, pulse}) => {
  const {count, perf} = window.pulsekit;
  for (const k in count) count[k] = 0;
  perf.sendMax = 0;
  rewind();
  // The trace's clock starts at 1000 and so does its heart's
  const t0 = performance.now() - frames[0].t + 500, cost = [];
  window.__heart({beats: pulse.map(b => ({t: t0 + 1000 + b.t, bpm: b.bpm}))});
  let streak = 0;
  for (const f of frames) {
    await wait(Math.max(0, t0 + f.t - performance.now()));
    const u = (f.t - 1000) / 21000, jaw = Math.max(f.sample.scores.jawOpen, u > 0.45 && u < 0.7 ? 0.32 * Math.min(1, (u - 0.45) * 12) * Math.min(1, (0.7 - u) * 12) : 0), a = performance.now();
    window.__inject({...f.sample, scores: {...f.sample.scores, jawOpen: jaw}, yaw: 11 * Math.sin(u * 12)}, t0 + f.t);
    cost.push(performance.now() - a);
    streak += window.pulsekit.band.streak ? 1 : 0;
  }
  await wait(300);
  return {rec: recording(), count: {...count}, perf: {...perf}, cost: Math.max(...cost), streak: streak / frames.length, simulated: window.pulsekit.state.simulated, load: window.pulsekit.sound.load()};
}, {frames, pulse});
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
  check('no note of the bed was late', show.perf.bedLate === 0, `${show.perf.bedLate} late`);
  check('no heartbeat was late, and most on-beat movements were in the pocket', !show.perf.late && show.count.beats >= pulse.length - 2 && show.count.pocket > 0.6 * beat.length, `${show.count.beats} beats, ${show.count.pocket} of ${beat.length} in the pocket`);
  check('the audio engine keeps up', show.load.audioHealthPct === undefined || show.load.audioHealthPct >= 95, `${show.load.audioHealthPct} %`);
}
}
const only = process.argv.indexOf('--only'), parts = {alone, heartbeat, crowds, performance: performance20};
await Promise.all(Object.entries(parts).filter(([k]) => only < 0 || process.argv[only + 1].split(',').includes(k)).map(([, f]) => f()));
await browser.close();
server.close();
check('no page or engine errors', !errors.length, errors.slice(0, 5).join('; '));
process.exit(failed ? 1 : 0);
