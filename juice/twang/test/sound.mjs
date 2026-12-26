// The sound engine in Chrome, recorded sample by sample as it leaves the
// engine: does every sound start when it is sent, turn into the next
// without a gap, end without a click, and is a performance level and
// clean? Loudness needs ffmpeg.
//
// Usage: node juice/twang/test/sound.mjs [--part sounds|joins|play|busy|rest] [--seconds 20] [--out <dir for the WAVs>] [--headed]
//
// SPDX-License-Identifier: GPL-3.0-only

import {writeFile, mkdtemp, mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const seconds = Number(arg('seconds', 20));
const out = arg('out', null) ?? await mkdtemp(join(tmpdir(), 'twang-'));
await mkdir(out, {recursive: true});
const server = await serve(ROOT);
const browser = await chromium.launch({headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required']});
const errors = [];

// One page per part. Those that only record what is played run side by side; the ones that measure time or load, alone
async function lab(run, arg) {
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  await page.goto(`http://localhost:${server.address().port}/juice/twang/README.md`);
  await page.evaluate(async () => {
    const {createSound, SYNTHS} = await import('/juice/twang/src/sound.js');
    const [{Mapping}, {Game}, script] = await Promise.all(['src/mapping.js', 'src/game.js', 'test/script.js'].map(f => import(`/juice/twang/${f}`)));
    const sound = window.sound = await createSound();
    Object.assign(window, {Mapping, Game, script, SYNTHS});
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
    window.pcm = (l, r) => {
      const inter = new Int16Array(2 * l.length);
      for (let i = 0; i < l.length; i++) { inter[2 * i] = 32767 * Math.max(-1, Math.min(1, l[i])); inter[2 * i + 1] = 32767 * Math.max(-1, Math.min(1, r[i])); }
      const bytes = new Uint8Array(inter.buffer);
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    };
    window.sleep = ms => new Promise(ok => setTimeout(ok, ms));
    window.sr = sound.context.sampleRate;
    // The context's time now, in samples. currentTime moves in steps of an audio buffer.
    // It can stand still while this thread is busy, so its offset from performance.now() is what is read, and
    // the time now taken from that
    const offsets = [];
    const watch = () => { offsets.push(sound.context.currentTime - performance.now() / 1000); if (offsets.length > 400) offsets.shift(); };
    setInterval(watch, 4);
    window.stamp = () => ([...offsets].sort((a, b) => a - b)[offsets.length >> 1] + performance.now() / 1000) * sr;
    await sleep(800);
  });
  const result = await page.evaluate(run, arg);
  await page.close();
  return result;
}

// Each sound on its own: onset, peak, length, spectrum, end
const soundsAlone = () => lab(async () => {
  const {sound} = window, events = {
    tw_catch: {type: 'catch', hand: 0, x: 0.9}, tw_snap: {type: 'launch', hand: 9, spark: 9, pull: 4, speed: 0, x: 0.9, charged: false},
    tw_bounce: {type: 'bounce', spark: 1, n: 1, speed: 0.8, x: 0.9}, tw_chime: {type: 'chime', spark: 1, index: 0, count: 1, speed: 0.8, x: 0.9},
    chime5: {type: 'chime', spark: 1, index: 4, count: 5, speed: 0.8, x: 0.9}, tw_burst: {type: 'burst', spark: 1, hits: 2, bounces: 6, x: 0.9},
    tw_plip: {type: 'drop', hand: 9, x: 0.9}, tw_sigh: {type: 'sigh', hand: 9, pull: 2, x: 0.9}};
  const m = new Mapping({random: script.random()}), sent = [];
  // Only the struck sound of the event; the run and the chord by themselves
  const list = Object.entries(events).map(([name, e]) => [name, m.packets(e, 0).filter(p => p[0] === '/s_new' && !['tw_band', 'tw_fly'].includes(p[1]))]);
  list.push(['tw_run', [['/s_new', 'tw_run', 9001, 0, 100, 'n', 5, 'amp', 0.35]]], ['tw_chord', [['/s_new', 'tw_chord', 9002, 0, 100, 'amp', 0.3]]]);
  for (const [name, packets] of list) {
    sent.push([name, stamp()]);
    sound.send(packets);
    await sleep(name === 'tw_chord' ? 7500 : name.includes('chime') ? 4000 : 1800);
  }
  const [from, l, r] = recording(), report = [];
  sent.forEach(([name, at], k) => {
    const a = Math.round(at) - from, b = k + 1 < sent.length ? Math.round(sent[k + 1][1]) - from : l.length;
    let peak = 0;
    for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    let i = a;
    while (i < b && Math.abs(l[i]) < 0.03 * peak && Math.abs(r[i]) < 0.03 * peak) i++;
    // A click: a millisecond whose steepest bend stands far out of the 20 ms around it, once the strike is over
    let click = 0;
    if (!['tw_burst', 'tw_run', 'tw_chord'].includes(name)) {
      const w = sr / 1000 | 0, bends = [];
      for (let j = i + 60 * w; j + w < b; j += w) {
        let most = 0;
        for (let q = j; q < j + w; q++) most = Math.max(most, Math.abs(l[q + 1] - 2 * l[q] + l[q - 1]));
        bends.push(most);
      }
      bends.forEach((v, j) => {
        const near = bends.slice(Math.max(0, j - 10), j + 11).sort((x, y) => x - y)[Math.min(bends.length - 1, 10)];
        if (v > 3e-4) click = Math.max(click, v / (near + 1e-5));
      });
    }
    // The loudest 50 ms
    let loud = 0;
    for (let j = i; j < i + 0.4 * sr; j += 240) {
      let s = 0;
      for (let q = j; q < j + 0.05 * sr && q < b; q++) s += l[q] ** 2 + r[q] ** 2;
      loud = Math.max(loud, Math.sqrt(s / 0.1 / sr));
    }
    report.push({name, click, loud, onset: 1000 * (i - a) / sr, peak, pcm: pcm(l.subarray(a, b), r.subarray(a, b))});
  });
  return {report, loaded: SYNTHS.length};
});

// Shots: the send of the release against the snap in the recording, and the join of creak and snap. The reverb
// and the whoosh are silent here, so that only the band and the snap are heard
const shotsAlone = () => lab(async () => {
  const {sound} = window, m = new Mapping({random: script.random()}), shots = [];
  sound.sonic.send('/n_set', 200, 'amp', 0);
  for (let k = 0; k < 16; k++) {
    let game = new Game(script.ASPECT), t0 = performance.now(), poses = script.shot({y: 0.3, dy: 1.5 + (k % 5) * 0.5, pullMs: 400, fps: 60, tail: 1});
    let at = 0;
    for (const p of poses) {
      while (performance.now() - t0 < p.t) await new Promise(ok => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0); });
      const packets = game.frame(p.t, script.frame([p])).flatMap(e => m.packets(e, performance.now())).filter(q => k % 2 || q[1] !== 'tw_snap');
      if (packets.some(q => q.includes('gate') && q.includes(0.015))) {
        for (const q of packets) if (q[1] === 'tw_fly') q[q.indexOf('amp') + 1] = 0;
        at = stamp();
      }
      sound.send(packets);
    }
    // Even shots leave the snap out: what is heard after the release is the band's end alone
    shots.push({at, snap: !!(k % 2)});
    await sleep(700);
  }
  const [from, l, r] = recording(), x = l.map((v, i) => Math.max(Math.abs(v), Math.abs(r[i]))), ms = sr / 1000;
  const level = (a, b) => { let s = 0; for (let i = a | 0; i < (b | 0); i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)); };
  return {pcm: pcm(l, r), shots: shots.map(({at, snap}) => {
    const a = Math.round(at) - from, before = level(a - 30 * ms, a);
    if (!snap) {
      // The last moment above −40 dB of the band before
      let i = a + 120 * ms | 0;
      while (i > a && x[i] < 0.01 * before) i--;
      return {end: (i - a) / ms};
    }
    // The crack: the steepest rise of the level above 2 kHz (first difference), half-millisecond by half-millisecond
    const h = 0.5 * ms, diff = i => { let s = 0; for (let j = 0; j < h; j++) s += (l[i + j] - l[i + j - 1]) ** 2 + (r[i + j] - r[i + j - 1]) ** 2; return Math.sqrt(s / h); };
    let top = 0, base = 0;
    for (let i = a; i < a + 30 * ms; i += h) top = Math.max(top, diff(i | 0));
    let i = a - 2 * ms;
    while (i < a + 30 * ms && diff(i | 0) < 0.3 * top) i += h;
    // Silence: how long the level stays under −50 dBFS around the join
    let gap = 0, quiet = 0;
    for (let j = a - 20 * ms | 0; j < a + 80 * ms; j++) { quiet = x[j] < 0.00316 ? quiet + 1 : 0; gap = Math.max(gap, quiet); }
    return {onset: (i - a) / ms, gap: gap / ms, before};
  })};
});

// A performance through the page itself: hands injected as the camera would bring them
async function perform(mode, seconds) {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  await page.goto(`http://localhost:${server.address().port}/juice/twang/?input=pointer`);
  await page.click('#start');
  await page.waitForFunction(() => window.twang.sound);
  const result = await page.evaluate(async ({mode, seconds}) => {
    const {sound, game, mapping} = window.twang, script = await import('/juice/twang/test/script.js');
    window.twang.mapping.random = script.random();
    const code = `registerProcessor('tape', class extends AudioWorkletProcessor {
      process([x]) { if (x.length) this.port.postMessage([currentFrame, x[0].slice(), (x[1] ?? x[0]).slice()]); return true; } });`;
    await sound.context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})));
    // The greeting of START has died away
    await new Promise(ok => setTimeout(ok, mode === 'rest' ? 6000 : 1500));
    const tape = new AudioWorkletNode(sound.context, 'tape'), blocks = [];
    tape.port.onmessage = e => blocks.push(e.data);
    sound.sonic.node.connect(tape);
    const r = script.random(11), tracks = [[], []], counts = {};
    const ends = [];
    // An ordinary player: a shot every two seconds or so, of every strength. Busy: two hands without a pause
    if (mode === 'play') {
      for (let t = 300; t < 1000 * seconds - 1500;) {
        const strong = r(), poses = script.shot({t0: t, x: 0.35 + 1.1 * r(), y: 0.35 + 0.15 * r(), dx: 2 * (r() - 0.5), dy: 0.4 + 2.6 * strong + (strong > 0.8 ? 0.8 : 0), pullMs: 450 + 500 * r(), holdMs: strong > 0.8 ? 1800 : 250 * r(), palm: 0.13});
        tracks[0].push(...poses);
        t = poses.at(-1).t + 500 + 900 * r();
      }
    } else if (mode === 'busy') {
      tracks.forEach((track, k) => {
        for (let t = 200 + 230 * k; t < 1000 * seconds - 700;) {
          const poses = script.shot({t0: t, x: 0.5 + 0.8 * k, y: 0.4, dx: 2 * (r() - 0.5), dy: 3.6, pullMs: 170, palm: 0.13, tail: 3});
          track.push(...poses);
          t = poses.at(-1).t + 60;
        }
      });
    }
    const t0 = performance.now(), at = [0, 0], real = game.step.bind(game);
    let most = 0;
    game.step = dt => { const e = real(dt); for (const x of e) counts[x.type] = (counts[x.type] ?? 0) + 1; most = Math.max(most, game.flight.sparks.length); return e; };
    while (performance.now() - t0 < 1000 * seconds) {
      const now = performance.now() - t0;
      const poses = tracks.map((track, k) => { while (at[k] + 1 < track.length && track[at[k] + 1].t <= now) { at[k]++; } return track[at[k]]; }).filter(p => p && p.t <= now);
      for (const e of window.__inject(script.frame(poses, game.aspect)
        )) counts[e.type] = (counts[e.type] ?? 0) + 1;
      await new Promise(ok => setTimeout(ok, 1000 / 60));
    }
    const from = blocks[0][0], n = blocks.at(-1)[0] - from + 128, l = new Float32Array(n), rr = new Float32Array(n);
    for (const [f, a, b] of blocks) { l.set(a, f - from); rr.set(b, f - from); }
    let peak = 0, dc = 0, bad = 0;
    for (let i = 0; i < n; i++) { peak = Math.max(peak, Math.abs(l[i]), Math.abs(rr[i])); dc += l[i] + rr[i]; if (!Number.isFinite(l[i] + rr[i])) bad++; }
    const inter = new Int16Array(2 * n);
    for (let i = 0; i < n; i++) { inter[2 * i] = 32767 * l[i]; inter[2 * i + 1] = 32767 * rr[i]; }
    const bytes = new Uint8Array(inter.buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {pcm: btoa(s), peak, dc: dc / 2 / n, bad, counts, most, voices: mapping.ringing.length, metrics: sound.load(),
      send: window.twang.perf.sendMs, sendMax: window.twang.perf.sendMaxMs};
  }, {mode, seconds});
  await page.close();
  return result;
}
const part = arg('part', null), only = (name, run) => !part || part === name ? run() : null;
const [single, play, rest] = await Promise.all([only('sounds', soundsAlone), only('play', () => perform('play', seconds)), only('rest', () => perform('rest', 5))]);
const joins = await only('joins', shotsAlone), busy = await only('busy', () => perform('busy', 12));
await browser.close();
server.close();

async function wav(name, b64) {
  const data = Buffer.from(b64, 'base64'), h = Buffer.alloc(44), path = join(out, `${name}.wav`);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28);
  h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  await writeFile(path, Buffer.concat([h, data]));
  return path;
}
function loudness(path, filter = '') {
  const o = execFileSync('sh', ['-c', `ffmpeg -hide_banner -nostats -i "${path}" -af "${filter}ebur128=peak=true" -f null - 2>&1`]).toString();
  const tail = o.slice(o.lastIndexOf('Summary'));
  return {lufs: Number(/I:\s+(-?[\d.]+|-inf)/.exec(tail)[1]), peak: Number(/Peak:\s+(-?[\d.]+)/.exec(tail)?.[1] ?? -Infinity)};
}
const db = v => 20 * Math.log10(v);
const checks = [];
const check = (name, ok, detail = '') => checks.push([name, ok, detail]);
const judge = (name, p, path) => {
  const L = loudness(path);
  console.log(name, JSON.stringify(p.counts), `${L.lufs} LUFS`);
  check(`${name}: true peak under −1 dBFS`, L.peak < -1, `${L.peak} dBFS`);
  check(`${name}: no sample over the ceiling of −1.5 dBFS`, p.peak <= 0.8414, `${db(p.peak).toFixed(2)} dBFS`);
  check(`${name}: no DC, nothing broken`, Math.abs(p.dc) < 1e-3 && !p.bad, p.dc.toExponential(1));
  check(`${name}: gesture to send under 2 ms`, p.send < 2, `${p.send.toFixed(2)} ms, at most ${p.sendMax.toFixed(2)}`);
  return L;
};
console.log(`recordings in ${out}`);
if (single) {
  for (const s of single.report) { await wav(s.name, s.pcm); console.log(`${s.name.padEnd(10)} onset ${s.onset.toFixed(1)} ms, peak ${db(s.peak).toFixed(1)}, 50 ms ${db(s.loud).toFixed(1)} dBFS`); }
  check('every SynthDef loads', single.loaded === 13 && single.report.every(s => s.peak > 0.01), `${single.loaded}`);
  // The run waits for the burst it follows to have spoken
  const now = single.report.filter(s => s.name !== 'tw_run');
  check('every sound starts within 10 ms of its send', now.every(s => s.onset <= 10), `worst ${Math.max(...now.map(s => s.onset)).toFixed(1)} ms`);
  check('no clicks as notes ring out', single.report.every(s => s.click < 6), `steepest ${Math.max(...single.report.map(s => s.click)).toFixed(1)} times its surroundings`);
  check('the snap is the loudest thing', single.report.every(s => s.loud <= single.report.find(q => q.name === 'tw_snap').loud));
}
if (joins) {
  await wav('joins', joins.pcm);
  const snaps = joins.shots.filter(s => s.onset !== undefined), ends = joins.shots.filter(s => s.end !== undefined);
  const worst = (a, k) => Math.max(...a.map(s => s[k])), list = (a, k) => a.map(s => s[k].toFixed(1)).join(' ');
  check('the snap within 5 ms of its send', worst(snaps, 'onset') <= 5, list(snaps, 'onset'));
  check('the band is over within 30 ms of it', worst(ends, 'end') <= 30, list(ends, 'end'));
  check('no silence over 10 ms between them', worst(snaps, 'gap') <= 10, list(snaps, 'gap'));
}
if (play) {
  const L = judge('play', play, await wav('play', play.pcm)), P = loudness(join(out, 'play.wav'), 'highpass=f=250:p=2,highpass=f=250:p=2,');
  check('a performance is at −18 to −14 LUFS', L.lufs >= -18 && L.lufs <= -14, `${L.lufs} LUFS; above 250 Hz ${P.lufs}`);
}
if (busy) {
  const B = judge('busy', busy, await wav('busy', busy.pcm));
  check('six sparks flew at once', busy.most === 6, `${busy.most}; ${B.lufs} LUFS`);
  check('the engine keeps up', busy.metrics.audioHealthPct >= 95, `${busy.metrics.audioHealthPct} %`);
}
if (rest) {
  const R = loudness(await wav('rest', rest.pcm));
  check('nothing sounds when nobody acts', !(R.lufs > -60), `${R.lufs} LUFS`);
}
check('no page errors', !errors.length, [...new Set(errors)].slice(0, 4).join('; '));
let failed = 0;
for (const [name, ok, detail] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; }
process.exit(failed ? 1 : 0);
