// The sound, recorded sample by sample in Chrome and measured, in parts
// that can run side by side:
//   voices   the defs load; a finger's pluck against a heart's; sure, unsure, fast, slow; the knock
//   beats    three strings on a scripted pulse, 60 then 90 BPM: when each beat sounds, and which string
//   perform  silence, a palm, twenty seconds of playing with a pulse, a hidden page
//
// Usage: node heartjuice/heartstrings/test/sound.mjs [--only voices,beats,perform] [--out <dir>]

import {mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {open, newPage, record, take, db, rms, peak, spectrum, centroid, pitchNear, wav, loudness, SR} from './lab.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const only = arg('only', 'voices,beats,perform').split(','), out = arg('out', join(tmpdir(), 'heartstrings'));
await mkdir(out, {recursive: true});
const checks = [];
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const lab = await open(), ms = v => Math.round(v * SR / 1000), N = 16384, W = SR / N;
const HZ = [50, 57, 62, 64, 66, 69, 71, 74].map(m => 440 * 2 ** ((m - 69) / 12));

async function visit() {
  const {page, errors} = await newPage(lab.browser, `${lab.url}/heartjuice/heartstrings/index.html`);
  await page.evaluate(async () => {
    const {createSound} = await import('/heartjuice/heartstrings/src/sound.js');
    // The same chances each time: what is compared differs only in what it is
    window.sound = await createSound({random: () => window.chance ? Math.random() : 0.5});
    window.fails = [];
    window.sound.sonic.on('in', m => { if (Array.isArray(m) && m[0] === '/fail') window.fails.push(m.join(' ')); });
    window.one = o => {
      const t = performance.now() + 300;
      window.sound.beat({t, string: null, double: false, bloom: null, sure: 1, effort: 0, periodMs: 1000, strings: [], first: false, ...o});
      return window.sound.toContext(t);
    };
  });
  await record(page);
  await page.waitForTimeout(500);
  return {page, errors};
}
// What sounds after fn, from its own time (context s) on: mono and stereo
async function hear(page, fn, arg, secs) {
  await page.evaluate(() => { window.blocks = []; });
  await page.waitForTimeout(80);
  const at = await page.evaluate(fn, arg);
  await page.waitForTimeout(1000 * secs + 350);
  const x = await take(page), from = Math.round(at * SR) - x.from;
  return {at: from, l: x.l, r: x.r, m: x.l.map((v, i) => (v + x.r[i]) / 2)};
}
const onset = (x, from, level = 0.02) => { const top = peak(x.m, from, from + ms(60)); let i = from; while (i < x.m.length && Math.abs(x.m[i]) < level * top) i++; return i; };
const band = (p, a, b) => { let s = 0; for (let i = Math.floor(a / W); i < b / W && i < p.length; i++) s += p[i]; return 10 * Math.log10(s + 1e-20); };
// The first ms of a sound, alone, padded with silence: its attack's spectrum
const head = (x, from, long) => { const y = new Float32Array(N); for (let i = 0; i < ms(long); i++) y[i + N / 2 - ms(long / 2)] = (x.m[from + i] ?? 0) * Math.min(1, (ms(long) - i) / ms(2)); return spectrum(y, 0, N); };

const parts = {
  async voices() {
    const {page, errors} = await visit();
    const finger = await hear(page, () => { window.sound.pluck({string: 1, vel: 0.62, y: 0.2, snap: 0}); return window.sound.context.currentTime; }, null, 1.6);
    await wav(join(out, 'finger.wav'), finger);
    await page.waitForTimeout(1200);
    const heart = await hear(page, () => window.one({string: 1}), null, 1.6);
    await wav(join(out, 'heart.wav'), heart);
    const f0 = onset(finger, Math.max(0, finger.at)), h0 = onset(heart, heart.at - ms(20));
    const F = head(finger, f0, 12), H = head(heart, h0, 12), hiss = p => band(p, 5000, 12000) - band(p, 60, 12000), scrape = p => band(p, 2000, 5000) - band(p, 200, 2000);
    check('a finger is heard as a finger: its noise is not in the heart\'s pluck', hiss(F) - hiss(H) > 10 && scrape(F) - scrape(H) > 6, `in the first 12 ms, 5 to 12 kHz: ${hiss(F).toFixed(1)} dB of the finger's whole, ${hiss(H).toFixed(1)} of the heart's; 2 to 5 kHz against 200 to 2000 Hz: ${scrape(F).toFixed(1)} and ${scrape(H).toFixed(1)} dB`);
    const low = x => p => band(p, 60, 130) - band(p, 200, 2000);
    const lowF = low()(spectrum(finger.m, f0, N)), lowH = low()(spectrum(heart.m, h0, N));
    check('and the heart\'s has a low push the finger\'s has not', lowH - lowF > 10, `60 to 130 Hz against 200 to 2000: ${lowH.toFixed(1)} and ${lowF.toFixed(1)} dB`);
    const tune = (x, from) => 1200 * Math.log2(pitchNear(spectrum(x.m, from + ms(250), N * 2), SR / (2 * N), HZ[1]).hz / HZ[1]);
    check('both are the same note', Math.abs(tune(finger, f0)) < 10 && Math.abs(tune(heart, h0)) < 10, `${tune(finger, f0).toFixed(1)} and ${tune(heart, h0).toFixed(1)} cents off A3`);
    const got = {};
    for (const [name, o] of Object.entries({sure: {}, unsure: {sure: 0.15}, fast: {effort: 1}, slow: {effort: -1}})) {
      await page.waitForTimeout(900);
      const x = await hear(page, o => window.one({string: 1, ...o}), o, 1), at = onset(x, x.at - ms(20));
      got[name] = {db: db(rms(x.m, at, at + ms(400))), hz: centroid(spectrum(x.m, at, N), W)};
    }
    const told = Object.entries(got).map(([k, v]) => `${k} ${v.db.toFixed(1)} dB ${v.hz.toFixed(0)} Hz`).join(', ');
    check('a sure heart plucks firmer than an unsure one', got.sure.db - got.unsure.db > 5 && got.sure.hz > 1.3 * got.unsure.hz, told);
    check('and brighter above the resting rate, rounder below', got.fast.hz > 1.15 * got.sure.hz && got.slow.hz < 0.87 * got.sure.hz);
    await page.evaluate(() => { window.chance = true; });
    await page.waitForTimeout(1500);
    const knocks = [];
    for (let k = 0; k < 3; k++) knocks.push(await hear(page, () => window.one({}), null, 0.7));
    await wav(join(out, 'knock.wav'), knocks[0]);
    const K = knocks.map(x => { const at = onset(x, x.at - ms(20)), p = spectrum(x.m, at, N); return {hz: pitchNear(p, W, 73.4, 0.25).hz, up: band(p, 140, 12000) - band(p, 20, 12000), second: db(peak(x.m, at + ms(130), at + ms(210)) / peak(x.m, at, at + ms(100))), side: db(rms(x.l.map((v, i) => v - x.r[i])) / rms(x.m)), form: x.m.slice(at, at + ms(200))}; });
    check('the knock: 60 to 90 Hz, a second softer one after it, mono', K.every(k => k.hz > 60 && k.hz < 90 && k.second < -3 && k.second > -14 && k.side < -20), K.map(k => `${k.hz.toFixed(0)} Hz, second ${k.second.toFixed(1)} dB, side ${k.side.toFixed(0)} dB`).join('; '));
    check('it can be heard on a laptop', K.every(k => k.up > -8), `above 140 Hz: ${K.map(k => k.up.toFixed(1)).join(', ')} dB of the whole`);
    const alike = (a, b) => { let ab = 0, aa = 0, bb = 0; a.forEach((v, i) => { ab += v * b[i]; aa += v * v; bb += b[i] ** 2; }); return ab / Math.sqrt(aa * bb); };
    check('and never twice the same', alike(K[0].form, K[1].form) < 0.995 && alike(K[1].form, K[2].form) < 0.995, `likeness ${alike(K[0].form, K[1].form).toFixed(3)}, ${alike(K[1].form, K[2].form).toFixed(3)}`);
    return {page, errors};
  },

  async beats() {
    const {page, errors} = await visit();
    // One knock alone is the ruler: the later ones are found by their likeness to it
    const alone = await hear(page, () => window.one({string: 0}), null, 0.7), a0 = onset(alone, alone.at - ms(20), 0.03);
    await page.waitForTimeout(2500);
    const run = await page.evaluate(async () => {
      const [{Heart}, {Sequence}, {Player}] = await Promise.all(['heart', 'sequence', 'player'].map(n => import(`/heartjuice/heartstrings/src/${n}.js`)));
      const heart = new Heart(), q = new Sequence(), player = new Player(heart, q), told = [], t0 = performance.now();
      [3, 5, 0].forEach((s, k) => q.pluck(1000 * k, s));
      heart.simulate({bpm: 60}, t0);
      window.blocks = [];
      let fast = false;
      await new Promise(done => {
        const step = () => {
          const now = performance.now();
          if (!fast && now - t0 > 9500) { fast = true; heart.simulate({bpm: 90}, now); }
          for (const b of player.step(now, window.sound.delayMs)) { window.sound.beat({...b, bloom: null}); told.push({t: b.t, string: b.string, bpm: b.bpm, at: window.sound.toContext(b.t)}); }
          if (now - t0 > 18500) done(); else setTimeout(step, 8);
        };
        step();
      });
      return told;
    });
    await page.waitForTimeout(300);
    const x = await take(page), m = x.l.map((v, i) => (v + x.r[i]) / 2);
    await wav(join(out, 'beats.wav'), x);
    // Low-passed (the knock's thump, and the push), 4 to 1
    const thin = (y, from, n) => Float64Array.from({length: n}, (_, i) => { let s = 0; for (let k = -24; k < 24; k++) s += y[from + 4 * i + k] ?? 0; return s / 48; });
    const ruler = thin(alone.m, a0, ms(45) / 4);
    const found = run.slice(0, -1).map(b => {
      const at = Math.round(b.at * SR) - x.from + (a0 - alone.at), y = thin(m, at - ms(9), ms(9 + 9 + 45) / 4);
      let best = -Infinity, by = 0;
      for (let k = 0; k + ruler.length <= y.length; k++) { let ab = 0, bb = 1e-9; ruler.forEach((v, i) => { ab += v * y[k + i]; bb += y[k + i] ** 2; }); if (ab / Math.sqrt(bb) > best) { best = ab / Math.sqrt(bb); by = k; } }
      // Which string is louder after the beat than before it
      const P = spectrum(m, at + ms(30), N), Q = spectrum(m, at - ms(345), N), rise = HZ.map(hz => Math.log(pitchNear(P, W, hz, 0.02).power / pitchNear(Q, W, hz, 0.02).power));
      return {off: 4000 * by / SR - 9 + 1000 * (a0 - alone.at) / SR, string: [0, 3, 5].reduce((a, i) => rise[i] > rise[a] ? i : a, 0)};
    });
    const worst = Math.max(...found.map(f => Math.abs(f.off))), slow = run.filter(b => b.bpm === 60).length;
    check('every beat sounds within 5 ms of its predicted time', worst < 5, `${found.length} beats, worst ${worst.toFixed(1)} ms: ${found.map(f => f.off.toFixed(1)).join(' ')}`);
    check('the strings heard are those chosen, in their order, looping', found.every((f, k) => f.string === [3, 5, 0][k % 3]), found.map(f => f.string).join(' '));
    const g = run.slice(1).map((b, i) => b.t - run[i].t);
    check('60 BPM, then 90 within two beats', slow >= 8 && g.slice(0, slow - 1).every(v => Math.abs(v - 1000) < 1) && g.slice(slow + 1).every(v => Math.abs(v - 666.7) < 1), g.map(v => v.toFixed(0)).join(' '));
    return {page, errors};
  },

  async perform() {
    const {page, errors} = await visit();
    const idle = await hear(page, () => window.sound.context.currentTime, null, 1.5);
    check('nothing played, nothing heard', peak(idle.l) < 1e-4, `${db(peak(idle.l)).toFixed(0)} dBFS`);
    await page.evaluate(() => { window.chance = true; window.blocks = []; });
    await page.evaluate(async () => {
      const [{Heart}, {Sequence}, {Player}] = await Promise.all(['heart', 'sequence', 'player'].map(n => import(`/heartjuice/heartstrings/src/${n}.js`)));
      const {sound} = window, heart = new Heart(), q = new Sequence(), player = new Player(heart, q), t0 = performance.now(), wait = t => new Promise(ok => setTimeout(ok, t0 + 1000 * t - performance.now()));
      const pluck = (i, vel = 0.5) => { sound.pluck({string: i, vel, y: 0.2 + 0.6 * Math.random(), snap: 0}); const c = q.pluck(performance.now(), i); c.took.forEach(sound.take); c.let.forEach(sound.release); };
      heart.simulate({bpm: 72}, t0);
      let over = false;
      const step = () => { for (const b of player.step(performance.now(), sound.delayMs)) sound.beat(b); if (!over) setTimeout(step, 8); };
      step();
      for (const [t, i, v] of [[1.5, 2, 0.5], [2.6, 4, 0.6], [4.1, 1, 0.45], [5.3, 6, 0.7]]) { await wait(t); pluck(i, v); }
      for (let k = 0; k < 4; k++) { await wait(8 + 0.06 * k); pluck([7, 5, 3, 0][k], 0.75); }
      for (const [t, i, v] of [[10.2, 5, 0.5], [11.4, 3, 0.6], [12.9, 0, 0.6]]) { await wait(t); pluck(i, v); }
      await wait(15);
      sound.grab({string: 2}); for (let k = 0; k < 20; k++) { await wait(15 + 0.05 * k); sound.pull({string: 2, pull: k / 14}); }
      sound.pluck({string: 2, vel: 1, y: 0.4, snap: 1});
      await wait(18.5);
      sound.beat({t: performance.now() + 150, string: 4, strings: [1, 2, 4, 6], bloom: 2, sure: 1, effort: 0.5, periodMs: 830});
      await wait(20);
      over = true;
    });
    const x = await take(page), path = join(out, 'performance.wav');
    await wav(path, x);
    const l = loudness(path), top = Math.max(peak(x.l), peak(x.r));
    check('twenty seconds with a pulse: -18 to -14 LUFS, true peak under -1 dBFS', l && l.lufs >= -18 && l.lufs <= -14 && l.peak < -1, l ? `${l.lufs} LUFS, ${l.peak} dBTP, highest sample ${db(top).toFixed(1)} dBFS` : 'no ffmpeg');
    await page.waitForTimeout(2500);        // the bloom is left to ring out
    const palm = await hear(page, () => { [1, 2, 4].forEach(i => window.sound.pluck({string: i, vel: 0.6, y: 0.4, snap: 0})); return new Promise(ok => setTimeout(() => { window.sound.clear(0.4); ok(window.sound.context.currentTime); }, 400)); }, null, 1);
    const tones = spectrum(palm.m, palm.at + ms(250), N), had = spectrum(palm.m, palm.at - ms(341), N), fall = Math.min(...[1, 2, 4].map(i => 10 * Math.log10(pitchNear(had, W, HZ[i]).power / pitchNear(tones, W, HZ[i]).power)));
    check('a palm stops the strings', fall > 35, `each down by ${fall.toFixed(0)} dB or more`);
    // A palm between a beat's sending and its sounding
    const cut = await hear(page, () => { window.one({string: 3, double: true, periodMs: 700}); return new Promise(ok => setTimeout(() => { window.sound.clear(0.4); ok(window.sound.context.currentTime); }, 200)); }, null, 1);
    const E = from => 10 * Math.log10(pitchNear(spectrum(cut.m, cut.at + ms(from), 8192), 2 * W, HZ[3]).power + 1e-9), after = Math.max(E(220), E(480));
    const free = await hear(page, () => { const at = window.sound.context.currentTime; window.one({string: 3}); return at; }, null, 1), F3 = 10 * Math.log10(pitchNear(spectrum(free.m, free.at + ms(420), 8192), 2 * W, HZ[3]).power);
    check('a palm also stops a pluck, and its echo, already on the way', F3 - after > 25, `${(F3 - after).toFixed(0)} dB below one that was not stopped`);
    await page.evaluate(() => window.sound.clear());
    await page.waitForTimeout(500);
    const bed = await hear(page, () => { window.sound.listen(0.9); return window.sound.context.currentTime; }, null, 3.5), bp = join(out, 'listen.wav');
    await wav(bp, {l: bed.l.slice(ms(1500)), r: bed.r.slice(ms(1500))});
    const b = loudness(bp);
    check('the listening tone is there, and quieter than -30 LUFS', b && b.lufs < -30 && b.lufs > -55, `${b?.lufs} LUFS`);
    await page.evaluate(() => window.sound.listen(null));
    const hidden = await hear(page, () => { window.sound.on(false); const at = window.sound.context.currentTime; setTimeout(() => window.one({}), 500); return at; }, null, 1.5);
    check('a page out of sight is silent', peak(hidden.m, hidden.at + ms(700)) < 1e-3, `${db(peak(hidden.m, hidden.at + ms(700))).toFixed(0)} dBFS`);
    await page.evaluate(() => window.sound.on(true));
    const back = await hear(page, () => new Promise(ok => setTimeout(() => ok(window.one({})), 400)), null, 0.6);
    check('and is heard again in sight', peak(back.m) > 0.05);
    return {page, errors};
  },
};
await Promise.all(only.map(async name => {
  const {page, errors} = await parts[name]();
  const fails = await page.evaluate(() => window.fails);
  check(`${name}: the engine and the console complain of nothing`, !fails.length && !errors.length, [...fails, ...errors].join(' | '));
  await page.close();
}));
await lab.close();
console.log(`${checks.filter(Boolean).length} of ${checks.length} passed; recordings in ${out}`);
process.exit(checks.every(Boolean) ? 0 : 1);
