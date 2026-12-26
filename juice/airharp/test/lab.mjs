// What the sound tests share: Chrome with the engine's output recorded
// sample by sample, and measures of what was recorded.

import {writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const SR = 48000;

export async function open(args = []) {
  const server = await serve(ROOT, 0);
  const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required', ...args]});
  return {browser, url: `http://localhost:${server.address().port}`, close: async () => { await browser.close(); server.close(); }};
}

export async function newPage(browser, url, options) {
  const page = await browser.newPage(options), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // MediaPipe logs its XNNPACK delegate and its feedback managers as errors and warnings
  page.on('console', m => {
    if (['error', 'warning'].includes(m.type()) && !/XNNPACK|feedback manager|landmark_projection|GL Driver|OpenGL|willReadFrequently/i.test(m.text())) errors.push(m.text());
  });
  await page.goto(url);
  return {page, errors};
}

// Records everything window.sound plays from now on
export const record = page => page.evaluate(async () => {
  const code = `registerProcessor('tape', class extends AudioWorkletProcessor {
    process([x]) { if (x.length) this.port.postMessage([currentFrame, x[0].slice(), (x[1] ?? x[0]).slice()]); return true; } });`;
  const {context, sonic} = window.sound;
  await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})));
  const tape = new AudioWorkletNode(context, 'tape');
  window.blocks = [];
  tape.port.onmessage = e => window.blocks.push(e.data);
  sonic.node.connect(tape);
  await new Promise(ok => setTimeout(ok, 700));
});

// The recording so far: {from (context frame), l, r}, and an empty tape
export async function take(page) {
  const {from, n, b64} = await page.evaluate(() => {
    const b = window.blocks, from = b[0][0], n = b.at(-1)[0] - from + 128, both = new Float32Array(2 * n);
    for (const [f, l, r] of b) { both.set(l, f - from); both.set(r, n + f - from); }
    window.blocks = [];
    const bytes = new Uint8Array(both.buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {from, n, b64: btoa(s)};
  });
  const buf = Buffer.from(b64, 'base64'), both = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
  return {from, l: both.subarray(0, n), r: both.subarray(n)};
}

export const db = x => 20 * Math.log10(Math.max(x, 1e-9));
export const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += (x[i] ?? 0) ** 2; return Math.sqrt(s / (b - a)); };
export const peak = (x, a = 0, b = x.length) => { let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(x[i] ?? 0)); return m; };

// Power spectrum of n (a power of two) samples from a, Hann window: [bin] of width SR / n
export function spectrum(x, a, n = 16384) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (x[a + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= n; len <<= 1) for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
    const c = Math.cos(-2 * Math.PI * k / len), s = Math.sin(-2 * Math.PI * k / len), p = i + k, q = p + len / 2;
    const xr = re[q] * c - im[q] * s, xi = re[q] * s + im[q] * c;
    [re[q], im[q], re[p], im[p]] = [re[p] - xr, im[p] - xi, re[p] + xr, im[p] + xi];
  }
  return Array.from({length: n / 2}, (_, i) => re[i] ** 2 + im[i] ** 2);
}
export function centroid(p, width) {
  let a = 0, b = 0;
  p.forEach((v, i) => { a += v * i * width; b += v; });
  return a / b;
}
// The strongest frequency within half a semitone or so of hz, by a parabola through the peak
export function pitchNear(p, width, hz, by = 0.04) {
  let k = 0;
  for (let i = Math.floor(hz * (1 - by) / width); i <= hz * (1 + by) / width; i++) if (!k || p[i] > p[k]) k = i;
  const [a, b, c] = [p[k - 1], p[k], p[k + 1]].map(v => Math.log(v + 1e-30));
  return {hz: (k + 0.5 * (a - c) / (a - 2 * b + c)) * width, power: p[k]};
}

// 32-bit float WAV, so nothing is lost before it is measured
export async function wav(path, {l, r}) {
  const data = Buffer.alloc(l.length * 8), h = Buffer.alloc(44);
  l.forEach((v, i) => { data.writeFloatLE(v, 8 * i); data.writeFloatLE(r[i], 8 * i + 4); });
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 8, 28);
  h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  await writeFile(path, Buffer.concat([h, data]));
}
// Integrated loudness (LUFS) and true peak (dBTP) by ffmpeg, or null without it
export function loudness(path) {
  try {
    const out = execFileSync('sh', ['-c', `ffmpeg -hide_banner -nostats -i "${path}" -af ebur128=peak=true -f null - 2>&1`]).toString();
    const end = out.slice(out.lastIndexOf('Summary:'));
    return {lufs: Number(/I:\s+(-?[\d.]+|-inf) LUFS/.exec(end)[1]), peak: Number(/Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(end)[1])};
  } catch { return null; }
}
