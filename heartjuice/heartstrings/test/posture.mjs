// How the pulse reading holds with a hand in the picture: a recording of a
// face through the page's own face worker, ME-rPPG and heart.js, twice at
// once: as it is, and with a drawn hand playing in an outer third, moving
// over the strings there. Frame by frame at the recording's own times, so
// how busy the computer is does not matter.
//
// A drawn hand changes the picture, not the person: it shows what a hand
// does to finding and cropping the face, not what a raised arm does to the
// head's stillness or to the light on the face.
//
// Usage: node heartjuice/heartstrings/test/posture.mjs <file.y4m> [--seconds 60] [--shot <file.png>]

import {writeFile} from 'node:fs/promises';
import {resolve, basename} from 'node:path';
import {open, newPage} from './lab.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const file = resolve(process.argv[2]), lab = await open();
const {page, errors} = await newPage(lab.browser, `${lab.url}/heartjuice/heartstrings/README.md`);
await page.evaluate(() => { document.body.innerHTML = '<input type="file">'; });
await page.setInputFiles('input', file);
const out = await page.evaluate(async seconds => {
  const {Heart} = await import('/heartjuice/heartstrings/src/heart.js');
  const f = document.querySelector('input').files[0], head = new TextDecoder().decode(await f.slice(0, 200).arrayBuffer()).split('\n')[0];
  const [W, H] = [/W(\d+)/, /H(\d+)/].map(r => Number(r.exec(head)[1])), [, n, d] = /F(\d+):(\d+)/.exec(head), fps = n / d, size = W * H * 1.5 + 6;
  const frames = Math.min(Math.floor((f.size - head.length - 1) / size), Math.round(seconds * fps));
  const chain = async () => {
    const face = new Worker('/heartjuice/heartstrings/src/face-worker.js', {type: 'module'}), model = new Worker('/src/model-worker.js', {type: 'module'}), c = new MessageChannel();
    const heard = (w, type) => new Promise(ok => { const on = ({data}) => { if (data.type === type) { w.removeEventListener('message', on); ok(data); } }; w.addEventListener('message', on); });
    const ready = [heard(face, 'ready'), heard(model, 'ready')];
    model.postMessage({port: c.port2}, [c.port2]);
    face.postMessage({type: 'init', port: c.port1}, [c.port1]);
    await Promise.all(ready);
    const heart = new Heart(), r = {windows: [], beats: [], faces: 0, coasting: 0, first: null};
    let last = null;
    return {r, step: async (t, bitmap) => {
      const got = [heard(face, 'sample'), heard(model, 'rppg')];
      face.postMessage({type: 'frame', t, bitmap}, [bitmap]);
      const [s, m] = await Promise.all(got), now = t + 60;
      if (s.face) r.faces++;
      heart.sample(t, Number.isFinite(m.rppg) ? m.rppg : null, now);
      const w = heart.pipe.last;
      if (w && w !== last) { last = w; r.windows.push({bpm: w.model.bpm, snr: w.model.snrDb, good: w.gate.good}); }
      for (const b of heart.advance(now)) { r.first ??= b.t; r.beats.push({t: b.t, sure: b.sure}); }
      if (heart.state(now).name === 'coasting') r.coasting++;
    }};
  };
  const plain = await chain(), played = await chain();     // one after the other: MediaPipe's wasm
  const canvas = new OffscreenCanvas(W, H), g = canvas.getContext('2d', {willReadFrequently: true});
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let picture = null;
  for (let i = 0; i < frames; i++) {
    const from = head.length + 1 + i * size + 6, t = 1000 + i * 1000 / fps;
    const frame = new VideoFrame(await f.slice(from, from + size - 6).arrayBuffer(), {format: 'I420', codedWidth: W, codedHeight: H, timestamp: Math.round(1000 * t)});
    g.drawImage(frame, 0, 0);
    frame.close();
    const clean = await createImageBitmap(canvas);
    // Over the outer third and back, resting between: a person choosing strings
    const s = t / 1000, go = Math.max(-1, Math.min(1, 1.6 * Math.sin(2 * Math.PI * s / 3.1)));
    g.font = `${Math.round(0.34 * H)}px "Apple Color Emoji"`;
    g.fillText('☝🏼', W * (1 / 6 + 0.11 * go), H * (0.5 + 0.06 * Math.sin(2 * Math.PI * s / 5.3)));
    if (i === 100) picture = await canvas.convertToBlob({type: 'image/png'}).then(b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.readAsDataURL(b); }));
    const hand = await createImageBitmap(canvas);
    await Promise.all([plain.step(t, clean), played.step(t, hand)]);
  }
  return {frames, fps, plain: plain.r, played: played.r, picture};
}, Number(arg('seconds', 60)));
if (arg('shot')) await writeFile(arg('shot'), Buffer.from(out.picture, 'base64'));
await lab.close();

const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
console.log(`${basename(file)}: ${out.frames} frames, ${(out.frames / out.fps).toFixed(0)} s`);
for (const [name, r] of [['as recorded', out.plain], ['with a hand', out.played]]) {
  const w = r.windows, good = w.filter(x => x.good);
  console.log(`  ${name}: face in ${(100 * r.faces / out.frames).toFixed(1)} % of frames; ${good.length} of ${w.length} windows pass; ${mean(w.map(x => x.bpm)).toFixed(1)} BPM, SNR ${mean(w.map(x => x.snr)).toFixed(1)} dB (lowest ${Math.min(...w.map(x => x.snr)).toFixed(1)}); first beat ${r.first ? `${((r.first - 1000) / 1000).toFixed(1)} s` : 'never'}, ${r.beats.length} beats, from memory ${(100 * r.coasting / out.frames).toFixed(0)} % of the time`);
}
const both = out.plain.windows.map((w, i) => Math.abs(w.bpm - out.played.windows[i]?.bpm)).filter(Number.isFinite);
// Each beat against the nearest of the other: signed, in order, where both have beats
const [from, to] = [Math.max(out.plain.first, out.played.first) - 200, Math.min(out.plain.beats.at(-1)?.t, out.played.beats.at(-1)?.t) + 200];
const signed = out.played.beats.filter(b => b.t > from && b.t < to).map(b => out.plain.beats.reduce((m, a) => Math.abs(b.t - a.t) < Math.abs(m) ? b.t - a.t : m, Infinity));
const off = signed.map(Math.abs).sort((a, b) => a - b);
console.log(`  between the two: ${mean(both).toFixed(2)} BPM a window on average, ${Math.max(...both).toFixed(1)} at most; beats ${off[off.length >> 1]?.toFixed(0)} ms apart (median), ${off[Math.floor(0.95 * off.length)]?.toFixed(0)} ms (95 %)`);
  if (process.argv.includes('--all')) console.log(`  in order: ${signed.map(d => d.toFixed(0)).join(' ')}`);
if (errors.length) console.log(`  errors: ${errors.join(' | ')}`);
process.exit(errors.length ? 1 : 0);
