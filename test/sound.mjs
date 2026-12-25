// The sound engine in Chrome, recorded sample by sample as it leaves the
// engine: do kicks land on their beats, and is a performance clean, level
// and light enough? Loudness needs ffmpeg.
//
// Usage: node test/sound.mjs [--seconds 40] [--wav out.wav] [--headed]

import {writeFile, mkdtemp} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const seconds = Number(arg('seconds', 40));
const server = await serve(ROOT);
const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required']});

// One page per part, both at once
async function lab(run, arg) {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  await page.goto(`http://localhost:${server.address().port}/test/fixtures/video/README.md`);
  await page.evaluate(async () => {
    const {createSound} = await import('/src/sound.js');
    const sound = window.sound = await createSound();
    const code = `registerProcessor('tape', class extends AudioWorkletProcessor {
      process([x]) { if (x.length) this.port.postMessage([currentFrame, x[0].slice(), (x[1] ?? x[0]).slice()]); return true; } });`;
    await sound.context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})));
    const tape = new AudioWorkletNode(sound.context, 'tape');
    window.blocks = [];
    tape.port.onmessage = e => window.blocks.push(e.data);
    sound.sonic.node.connect(tape);
    // The recording as [start frame, left, right]
    window.recording = () => {
      const b = window.blocks, from = b[0][0], n = b.at(-1)[0] - from + 128;
      const out = [from, new Float32Array(n), new Float32Array(n)];
      for (const [f, l, r] of b) { out[1].set(l, f - from); out[2].set(r, f - from); }
      return out;
    };
    await new Promise(ok => setTimeout(ok, 1500));     // the clocks settle
  });
  const result = await page.evaluate(run, arg);
  await page.close();
  return {...result, errors};
}

// Kicks alone: onset in the recording against the time asked for, both in
// context time (which the page maps from performance.now)
const timing = lab(async () => {
  const {sound} = window, asked = [];
  const t0 = performance.now() + 500;
  for (let i = 0; i < 24; i++) {
    const t = t0 + i * 613.7;
    await new Promise(ok => setTimeout(ok, Math.max(0, t - 400 - performance.now())));
    sound.play([{kind: 'kick', t, bpm: 98, sure: 1}]);
    asked.push(sound.toContext(t));
  }
  await new Promise(ok => setTimeout(ok, 1200));
  const [from, l] = window.recording(), sr = sound.context.sampleRate;
  const errors = asked.map(c => {
    const at = Math.round(c * sr) - from;
    let peak = 0;
    for (let i = at - 1500; i < at + 2500; i++) peak = Math.max(peak, Math.abs(l[i] ?? 0));
    let i = at - 1500;
    while (i < at + 2500 && Math.abs(l[i] ?? 0) < 0.05 * peak) i++;
    return 1000 * (i - at) / sr;
  });
  return {onset: errors};
});

// A performance: rest, mouth and blinks, hands, moving, then stillness
const show = lab(async seconds => {
  const {sound} = window;
  const [{Conductor}, {REST}] = await Promise.all([import('/src/conductor.js'), import('/src/gestures.js')]);
  let s = 7;
  const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const conductor = new Conductor({random}), t0 = performance.now() + 500, log = [], load = [];
  let next = t0, g = {...REST}, blink = 1;
  while (performance.now() < t0 + 1000 * seconds) {
    const now = performance.now(), u = (now - t0) / 1000 / seconds;
    g = u < 0.3 ? {...REST} : u < 0.45 ? {...REST, spread: 0.9, raised: 0.6} : u < 0.7 ? {near: 1, raised: 0.7, spread: 0.4, lean: 0, motion: 0.8}
      : u < 0.82 ? {...REST, lean: 1} : {...REST};
    sound.mouth(u > 0.12 && u < 0.3 || u > 0.5 && u < 0.65 ? 0.5 - 0.5 * Math.cos(now / 350) : 0);
    if (next - now < 400) {
      const bpm = 66 + 14 * Math.min(1, Math.max(0, (u - 0.3) * 4)) - 12 * Math.max(0, (u - 0.7) * 3);
      const events = conductor.beat({tPlay: next, bpm}, 1, g);
      sound.play(events);
      for (const e of events) if (e.chord) log.push(`${((e.t - t0) / 1000).toFixed(0)}s ${e.chord.name} (${e.chord.key})${e.release ? ' RELEASE' : ''}`);
      next += 60000 / bpm;
    }
    if (u > blink * 0.09) { blink++; sound.bell(conductor.bell(['both', 'left', 'right'][blink % 3])); }
    sound.timbre(conductor.timbre(g));
    load.push(sound.load());
    await new Promise(ok => setTimeout(ok, 33));
  }
  const [, l, r] = window.recording(), n = l.length;
  const inter = new Int16Array(2 * n);
  let over = 0, bad = 0;
  for (let i = 0; i < n; i++) {
    for (const [k, v] of [[0, l[i]], [1, r[i]]]) {
      if (!Number.isFinite(v)) bad++;
      if (Math.abs(v) >= 0.999) over++;
      inter[2 * i + k] = 32767 * Math.max(-1, Math.min(1, v));
    }
  }
  const bytes = new Uint8Array(inter.buffer);
  let b64 = '';
  for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {pcm: btoa(b64), over, bad, log, metrics: load.at(-1)};
}, seconds);

const [t, p] = await Promise.all([timing, show]);
await browser.close();
server.close();

const wav = arg('wav', join(await mkdtemp(join(tmpdir(), 'cardiacbeats-')), 'show.wav'));
const pcm = Buffer.from(p.pcm, 'base64'), h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28);
h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
await writeFile(wav, Buffer.concat([h, pcm]));
const measure = filter => {
  const out = execFileSync('sh', ['-c', `ffmpeg -hide_banner -nostats -i "${wav}" -af "${filter}loudnorm=print_format=json" -f null - 2>&1`]).toString();
  const j = JSON.parse(out.slice(out.lastIndexOf('{'), out.lastIndexOf('}') + 1));
  return {lufs: Number(j.input_i), peak: Number(j.input_tp), range: Number(j.input_lra)};
};
const full = measure(''), phone = measure('highpass=f=250:p=2,highpass=f=250:p=2,');
const mean = t.onset.reduce((a, b) => a + b, 0) / t.onset.length;
const spread = Math.max(...t.onset.map(e => Math.abs(e - mean)));
console.log(p.log.join('\n'));
console.log('metrics', JSON.stringify(Object.fromEntries(Object.entries(p.metrics).filter(([k, v]) => v && /cpu|late|drop|fail|overrun|glitch|load|health/i.test(k)))));
console.log(wav);
const checks = [
  ['no page errors', !t.errors.length && !p.errors.length, [...t.errors, ...p.errors].slice(0, 4).join('; ')],
  ['kicks sound on the beat, within 3 ms', Math.abs(mean) <= 3, `mean ${mean.toFixed(2)} ms`],
  ['every kick within 3 ms of the others', spread <= 3, `${spread.toFixed(2)} ms`],
  ['no bad or clipped samples', !p.over && !p.bad, `${p.over} clipped, ${p.bad} not finite`],
  ['loudness −16 ± 2 LUFS', Math.abs(full.lufs + 16) <= 2, `${full.lufs} LUFS, range ${full.range} LU`],
  ['true peak ≤ −1 dBTP', full.peak <= -1, `${full.peak} dBTP`],
  // 6.6 LU since the blink's chime became short, dry and 25 % quieter (it was 6.0 with the long bell in the hall)
  ['on a phone (above 250 Hz) less than 7 LU quieter', full.lufs - phone.lufs < 7, `${phone.lufs} LUFS`],
];
let failed = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
