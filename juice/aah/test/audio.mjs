// For the browser tests: a page's sound recorded sample by sample as it
// leaves the engine, and the measurements on it.

import {writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const SR = 48000;
export const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};

// Opens a page and collects its errors. MediaPipe logs its XNNPACK delegate as one
export async function openPage(browser, url, options = {}) {
  const page = await browser.newPage(options), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (['error', 'warning'].includes(m.type()) && !/XNNPACK|GPU stall|gl_context|landmark_projection|face_landmarker_graph|inference_feedback/i.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return {page, errors};
}

// In the page: window.tape(sound) starts recording; window.recorded() is
// {from (context frame), l, r} in base64
export const TAPE = async sound => {
  const code = `registerProcessor('tape', class extends AudioWorkletProcessor {
    process([x]) { if (x.length) this.port.postMessage([currentFrame, x[0].slice(), (x[1] ?? x[0]).slice()]); return true; } });`;
  await sound.context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})));
  const tape = new AudioWorkletNode(sound.context, 'tape'), blocks = [];
  tape.port.onmessage = e => blocks.push(e.data);
  sound.sonic.node.connect(tape);
  const b64 = f => { const b = new Uint8Array(f.buffer); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
  window.recorded = () => {
    const from = blocks[0][0], n = blocks.at(-1)[0] - from + 128, l = new Float32Array(n), r = new Float32Array(n);
    for (const [f, a, b] of blocks) { l.set(a, f - from); r.set(b, f - from); }
    return {from, l: b64(l), r: b64(r)};
  };
};
export function unpack({from, l, r}) {
  const f = s => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
  return {from, l: f(l), r: f(r)};
}
// The part between two context times (s)
export const cut = ({from, l, r}, a, b) => {
  const i = Math.max(0, Math.round(a * SR) - from), j = Math.round(b * SR) - from;
  return {from: from + i, l: l.slice(i, j), r: r.slice(i, j)};
};

export async function writeWav(path, {l, r}) {
  const n = l.length, h = Buffer.alloc(44), pcm = Buffer.alloc(8 * n);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(SR, 24); h.writeUInt32LE(8 * SR, 28);
  h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  for (let i = 0; i < n; i++) { pcm.writeFloatLE(l[i], 8 * i); pcm.writeFloatLE(r[i], 8 * i + 4); }
  await writeFile(path, Buffer.concat([h, pcm]));
}

// Integrated loudness, true peak (dBTP) and range, by ffmpeg
export function loudness(path, filter = '') {
  const out = execFileSync('sh', ['-c', `ffmpeg -hide_banner -nostats -i "${path}" -af "${filter}ebur128=peak=true" -f null - 2>&1`]).toString();
  const sum = out.slice(out.lastIndexOf('Summary:')), n = re => Number(re.exec(sum)?.[1]);
  return {lufs: n(/I:\s+(-?[\d.]+|-inf) LUFS/), peak: n(/Peak:\s+(-?[\d.]+|-inf) dBFS/), range: n(/LRA:\s+(-?[\d.]+) LU/)};
}

export const db = x => 20 * Math.log10(Math.max(1e-9, x));
export const peakOf = x => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
export const rms = x => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length));
export const meanOf = x => x.reduce((s, v) => s + v, 0) / x.length;

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j], re[i], im[j], im[i]];
  }
  for (let len = 2; len <= n; len <<= 1) for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
    const a = -2 * Math.PI * k / len, c = Math.cos(a), s = Math.sin(a), p = i + k, q = p + len / 2;
    const x = re[q] * c - im[q] * s, y = re[q] * s + im[q] * c;
    [re[q], im[q], re[p], im[p]] = [re[p] - x, im[p] - y, re[p] + x, im[p] + y];
  }
}
// Mean power spectrum (Hann, half overlap): power[k] at k · hz
export function spectrum(x, size = 4096) {
  const power = new Float64Array(size / 2);
  for (let at = 0; at + size <= x.length; at += size / 2) {
    const re = Float64Array.from({length: size}, (_, i) => x[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))), im = new Float64Array(size);
    fft(re, im);
    for (let k = 0; k < size / 2; k++) power[k] += re[k] ** 2 + im[k] ** 2;
  }
  return {power, hz: SR / size};
}
// Local maxima of a spectrum smoothed over ±width Hz, that stand at least
// 1 dB over the dips to either side; [Hz, dB]
export function peaks({power, hz}, lo, hi, width = 40) {
  const w = Math.max(1, Math.round(width / hz)), y = [];
  for (let k = 0; k < Math.min(power.length, Math.ceil(hi / hz) + w); k++) {
    let s = 0, n = 0;
    for (let i = Math.max(0, k - w); i <= k + w; i++) { const g = 1 + Math.cos(Math.PI * (i - k) / (w + 1)); s += g * (power[i] ?? 0); n += g; }
    y.push(10 * Math.log10(s / n + 1e-20));
  }
  const out = [];
  for (let k = Math.max(1, Math.ceil(lo / hz)); k < Math.min(y.length - 1, hi / hz); k++) {
    if (y[k] < y[k - 1] || y[k] <= y[k + 1]) continue;
    const stands = d => { let low = y[k]; for (let i = k + d; i > 0 && i < y.length; i += d) { if (y[i] > y[k]) return y[k] - low; low = Math.min(low, y[i]); } return y[k] - low; };
    if (Math.min(stands(-1), stands(1)) >= 1) out.push([k * hz, y[k]]);
  }
  return out;
}
export function report(checks) {
  let failed = 0;
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) failed++;
  }
  return failed;
}
