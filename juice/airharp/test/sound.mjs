// The harp's sound in Chrome, recorded sample by sample as it leaves the
// engine: each gesture's sound alone, against what SPEC.md says of it, then
// 20 s of playing through the page's own path (window.__inject).
//
// Usage: node juice/airharp/test/sound.mjs [--wavs <dir>] [--headed]

import {mkdtemp, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {open, newPage, record, take, wav, loudness, db, rms, peak, spectrum, centroid, pitchNear, SR} from './lab.mjs';
import {STRINGS} from '../src/strings.js';

const at = process.argv.indexOf('--wavs'), dir = at > 0 ? process.argv[at + 1] : await mkdtemp(join(tmpdir(), 'airharp-'));
await mkdir(dir, {recursive: true});
const ms = SR / 1000, N = 16384, checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const lab = await open();

// ---- each sound alone --------------------------------------------------------
{
  const {page, errors} = await newPage(lab.browser, `${lab.url}/juice/airharp/README.md`);
  await page.evaluate(async () => {
    const {createSound} = await import('/juice/airharp/src/sound.js');
    let s = 5;
    window.sound = await createSound({random: () => (s = (s * 16807) % 2147483647) / 2147483647});
  });
  await record(page);
  const loaded = await page.evaluate(async () => {
    const {SYNTHS} = await import('/juice/airharp/src/sound.js'), out = {};
    // The engine answers /fail for a def it has not got, or a node that was not made
    let fails = [];
    window.sound.sonic.on('in', m => { if (m[0] === '/fail') fails.push(m.slice(1).join(' ')); });
    for (const [i, name] of [...SYNTHS, 'ah_none'].entries()) {
      fails = [];
      window.sound.sonic.send('/s_new', name, 9000 + i, 0, 100);
      window.sound.sonic.send('/n_query', 9000 + i);
      await window.sound.sonic.sync();
      await new Promise(ok => setTimeout(ok, 50));
      out[name] = fails.join(', ') || 'plays';
      if (!fails.length) window.sound.sonic.send('/n_free', 9000 + i);
    }
    return out;
  });
  const {ah_none: none, ...defs} = loaded;
  check('every SynthDef loads and plays', none !== 'plays' && Object.values(defs).every(v => v === 'plays'), `${Object.keys(defs).join(' ')}; one that does not exist: ${none}`);
  await page.waitForTimeout(600);

  // Runs code, then records for a time. s: the sample it was sent at; on: the first above -60 dBFS after it
  const sound = async (name, code, seconds, wait = 0) => {
    await page.waitForTimeout(wait);
    await page.evaluate(() => { window.blocks = []; });
    await page.waitForTimeout(60);
    const sent = await page.evaluate(code => {
      const t = window.sound.context.currentTime;
      new Function('sound', code)(window.sound);
      return t;
    }, code);
    await page.waitForTimeout(1000 * seconds);
    const x = await take(page), s = Math.round(sent * SR) - x.from, both = x.l.map((v, i) => (v + x.r[i]) / 2);
    let on = Math.max(0, s);
    while (on < x.l.length && Math.max(Math.abs(x.l[on]), Math.abs(x.r[on])) < 0.001) on++;
    await wav(join(dir, `${name}.wav`), x);
    return {...x, both, s, on, wait: (on - s) / ms};
  };
  const starts = {};
  const quiet = 3200;

  const tuned = [];
  for (let i = 0; i < 8; i++) {
    const x = await sound(`string-${STRINGS[i].name}`, `sound.pluck({string: ${i}, vel: 0.6, y: 0.35})`, 2.6, 1500);
    const hz = 440 * 2 ** ((STRINGS[i].midi - 69) / 12);
    tuned.push(1200 * Math.log2(pitchNear(spectrum(x.both, x.on + 2400, 65536), SR / 65536, hz).hz / hz));
    if (!i) starts.pluck = x.wait;
  }
  check('all eight strings are in tune within 10 cents', tuned.every(c => Math.abs(c) < 10), `${tuned.map(c => c.toFixed(1)).join(' ')} cents`);

  const soft = await sound('A3-soft', 'sound.pluck({string: 1, vel: 0.15, y: 0.35})', 2, quiet), hard = await sound('A3-hard', 'sound.pluck({string: 1, vel: 0.95, y: 0.35})', 2, quiet);
  const level = x => db(rms(x.both, x.on, x.on + 300 * ms)), colour = x => centroid(spectrum(x.both, x.on, N), SR / N);
  check('a hard pluck of A3 is at least 9 dB over a soft one', level(hard) - level(soft) >= 9, `${level(soft).toFixed(1)} and ${level(hard).toFixed(1)} dBFS`);
  check('and its centroid at least an octave higher', Math.log2(colour(hard) / colour(soft)) >= 1, `${colour(soft).toFixed(0)} and ${colour(hard).toFixed(0)} Hz, ${Math.log2(colour(hard) / colour(soft)).toFixed(2)} octaves`);

  const middle = await sound('A3-middle', 'sound.pluck({string: 1, vel: 0.6, y: 0.5})', 2, quiet), end = await sound('A3-end', 'sound.pluck({string: 1, vel: 0.6, y: 0.03})', 2, quiet);
  const partial = (x, k) => db(Math.sqrt(pitchNear(spectrum(x.both, x.on + 480, N), SR / N, 220 * k, 0.03).power));
  const lack = x => partial(x, 2) - (partial(x, 1) + partial(x, 3)) / 2;
  check('plucked in the middle, the second partial is missing; near an end it is not', lack(middle) < -12 && lack(end) > -6, `${lack(middle).toFixed(0)} and ${lack(end).toFixed(0)} dB from its neighbours`);
  check('near an end is thinner', colour(end) > 1.4 * colour(middle), `centroid ${colour(end).toFixed(0)} against ${colour(middle).toFixed(0)} Hz`);

  const snap = await sound('snap', 'sound.pluck({string: 1, vel: 1, y: 0.4, snap: 1})', 2, quiet);
  starts.snap = snap.wait;
  const slapped = x => db(rms(x.both, x.on, x.on + 15 * ms));
  check('letting go of a pull is louder in front than a hard pluck', slapped(snap) > slapped(hard) + 1, `first 15 ms ${slapped(snap).toFixed(1)} against ${slapped(hard).toFixed(1)} dBFS`);

  const near = await sound('hover', 'sound.hover([0, 0, 0, 0, 0, 1, 0, 0])', 1.2, quiet);
  const air = db(rms(near.both, near.on + 300 * ms, near.on + 1000 * ms)), top = db(peak(near.both, near.on + 300 * ms));
  check('the whisper of a near string is felt more than heard', top < -34 && air > -62, `peak ${top.toFixed(0)}, RMS ${air.toFixed(0)} dBFS`);
  await sound('hover-off', 'sound.hover([0, 0, 0, 0, 0, 0, 0, 0])', 0.5);

  const bow = await sound('bow', 'sound.grab({string: 2}); let p = 0; const go = setInterval(() => { sound.pull({string: 2, pull: p += 0.05}); if (p > 1.5) clearInterval(go); }, 33)', 1.4, 2000);
  starts.grab = bow.wait;
  check('a pulled string creaks louder and higher', rms(bow.both, bow.on + 900 * ms, bow.on + 1200 * ms) > 2 * rms(bow.both, bow.on + 100 * ms, bow.on + 300 * ms));
  const off = await sound('bow-off', 'sound.drop({string: 2})', 1.5);
  check('and lets go without a pluck', db(rms(off.both, off.s + 1000 * ms, off.s + 1200 * ms)) < -60, `${db(rms(off.both, off.s + 1000 * ms, off.s + 1200 * ms)).toFixed(0)} dBFS after 1 s`);

  // The damp, alone (for when the thud starts), then on a hard A3
  starts.damp = (await sound('thud', 'sound.damp({strings: [1]})', 0.6, 1500)).wait;
  await sound('ringing', 'sound.pluck({string: 1, vel: 1, y: 0.4})', 0.5, 1500);
  const damped = await sound('damp', 'sound.damp({strings: [1]})', 1);
  const left = Math.max(...[damped.l, damped.r].map(x => peak(x, damped.s + 100 * ms, damped.s + 900 * ms)));
  check('a damped string is under -60 dBFS within 100 ms, thud, room and all', db(left) < -60, `peak ${db(left).toFixed(0)} dBFS from 100 ms on, ${db(peak(damped.both, damped.s, damped.s + 60 * ms)).toFixed(0)} before`);

  const blooms = [];
  for (const l of [0, 1, 2]) {
    const x = await sound(`bloom-${l}`, `sound.bloom({strings: [1, 2, 3, 4, 5, 6, 7], level: ${l}, dir: 1})`, 2.5, 3000);
    if (!l) starts.bloom = x.wait;
    blooms.push(centroid(spectrum(x.both, x.on + 300 * ms, 65536), SR / 65536));
  }
  check('the blooms climb', blooms[0] < blooms[1] && blooms[1] < blooms[2], `centroid ${blooms.map(c => c.toFixed(0)).join(', ')} Hz`);
  check('each gesture is heard within 10 ms of being sent', Object.values(starts).every(w => w >= 0 && w <= 10), Object.entries(starts).map(([k, w]) => `${k} ${w.toFixed(1)}`).join(', ') + ' ms');

  // The room alone: every string struck, then let go at once
  const room = await sound('room', 'for (let i = 0; i < 8; i++) sound.pluck({string: i, vel: 0.9, y: 0.4}); setTimeout(() => sound.sonic.send("/n_set", 100, "gate", 0), 120)', 2.4, 3500);
  const from = room.on + 250 * ms, fall = db(rms(room.both, from, from + 100 * ms)) - db(rms(room.both, from + 1500 * ms, from + 1600 * ms)), t60 = 60 * 1.5 / fall;
  check('the hall rings for about 2.5 s', t60 > 2 && t60 < 3.1, `${t60.toFixed(2)} s`);

  // Note ends: no jump at a re-pluck, a damp, or where a voice frees itself
  const again = await sound('repluck', 'sound.pluck({string: 5, vel: 0.8, y: 0.5}); let n = 0; const go = setInterval(() => { sound.pluck({string: 5, vel: 0.05, y: 0.5}); if (++n > 3) clearInterval(go); }, 250)', 1.5, 3500);
  const jump = (x, a, b) => { let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(x[i + 1] - 2 * x[i] + x[i - 1])); return m; };
  const usual = jump(again.both, again.on + 100 * ms, again.on + 200 * ms), worst = jump(again.both, again.on + 240 * ms, again.on + 1400 * ms);
  check('a soft re-pluck of a loud string does not click', worst < 2 * usual, `sharpest bend ${worst.toFixed(4)}, ${usual.toFixed(4)} while it rang`);
  await page.waitForTimeout(3500);

  // Everything at once: twenty hard plucks, a bloom and a snap in 400 ms
  const busy = await sound('busiest', 'let n = 0; const go = setInterval(() => { sound.pluck({string: n % 8, vel: 1, y: 0.4, snap: n === 9 ? 1 : 0}); if (n === 8) sound.bloom({strings: [0,1,2,3,4,5,6,7], level: 2, dir: 1}); if (++n === 20) clearInterval(go); }, 20)', 2.5);
  const most = db(Math.max(peak(busy.l), peak(busy.r)));
  const steps = Array.from({length: 12}, (_, k) => db(rms(busy.both, busy.on + k * 30 * ms, busy.on + (k + 1) * 30 * ms)));
  check('twenty of the hardest at once neither clip nor pump', most <= -1.5 && Math.max(...steps) - Math.min(...steps) < 8, `peak ${most.toFixed(1)} dBFS, 30 ms levels ${Math.min(...steps).toFixed(0)} to ${Math.max(...steps).toFixed(0)}`);
  check('no page errors, no complaints from the engine', !errors.length, errors.slice(0, 4).join('; '));
  await page.close();
}

// ---- playing, through the page ------------------------------------------------
{
  const {page, errors} = await newPage(lab.browser, `${lab.url}/juice/airharp/?input=pointer`, {viewport: {width: 1280, height: 720}});
  await page.click('#start');
  await page.waitForFunction(() => window.airharp.state().started);
  await record(page);
  await page.evaluate(() => { window.blocks = []; });
  const counts = await page.evaluate(async () => {
    const {handAt, message} = await import('/juice/airharp/src/pointer.js');
    const aspect = 1280 / 720, sx = i => 0.08 + 0.12 * i, pw = 0.2 / aspect, t0 = performance.now();
    // The hand's path: [seconds, x, y, pose], gone between legs marked null
    const legs = [];
    let t = 0;
    const to = (dt, x, y, pose = 'point') => legs.push([t += dt, x, y, pose]);
    to(0.2, sx(2) - pw, 0.5);
    // A tune, gently, then harder
    for (const [i, dt] of [[2, 0.3], [4, 0.45], [5, 0.4], [6, 0.35], [5, 0.4], [4, 0.4], [3, 0.4], [1, 0.4], [3, 0.3], [4, 0.3], [5, 0.25], [7, 0.3]]) {
      const from = legs.at(-1)[1], over = Math.sign(sx(i) - from) || 1;
      to(dt, sx(i) + over * 0.5 * pw, 0.35 + 0.05 * (i % 4));
    }
    to(0.5, 0.97, 0.5);
    // Sweeps, back and forth
    for (const x of [0.03, 0.97, 0.03]) { to(0.45, x, 0.5); to(0.45, x, 0.45); }
    to(1.2, 0.03, 0.5);
    // A pinch, a pull, a snap
    to(0.5, sx(1) - 0.05 * pw, 0.4); to(0.15, sx(1), 0.4, 'pinch'); to(0.9, sx(1) + 0.9 * pw, 0.42, 'pinch'); to(0.12, sx(1) + 0.9 * pw, 0.42);
    to(0.7, sx(2) - 0.4 * pw, 0.5);
    // Quick playing, both ways
    for (let k = 0; k < 14; k++) to(0.17, sx(3 + k % 4) + (k % 2 ? 0.5 : -0.5) * pw, 0.3 + 0.03 * k);
    to(0.5, 0.97, 0.5); to(0.4, 0.03, 0.4); to(0.6, 0.03, 0.5);
    to(0.6, sx(3) + 0.1, 0.3); to(0.3, sx(3), 0.4, 'open'); to(0.9, sx(3), 0.4, 'open');
    const end = Math.max(20, t);
    window.scriptEnds = t;
    await new Promise(done => {
      const go = setInterval(() => {
        const now = performance.now(), u = (now - t0) / 1000;
        if (u >= end) { clearInterval(go); done(); return; }
        const k = legs.findIndex(l => l[0] > u);
        if (k < 1) { if (k < 0) return; window.__inject(message(now, aspect, [handAt(legs[0][1], legs[0][2], aspect, {palm: 0.2})])); return; }
        const [ta, xa, ya] = legs[k - 1], [tb, xb, yb, pose] = legs[k], v = (u - ta) / (tb - ta), e = v * v * (3 - 2 * v);
        window.__inject(message(now, aspect, [handAt(xa + (xb - xa) * e, ya + (yb - ya) * e, aspect, {pose, palm: 0.2})]));
      }, 1000 / 30);
    });
    return {...window.airharp.counts, commandMs: window.airharp.perf.commandMs, worstMs: window.airharp.perf.worstMs, seconds: (performance.now() - t0) / 1000, script: t,
      load: Object.fromEntries(Object.entries(window.sound.load()).filter(([k, v]) => v && /late|drop|fail|glitch|health/i.test(k)))};
  });
  const x = await take(page), file = join(dir, 'performance.wav');
  await wav(file, x);
  console.log(JSON.stringify(counts));
  const top = Math.max(peak(x.l), peak(x.r)), mean = a => a.reduce((s, v) => s + v, 0) / a.length, dc = Math.max(Math.abs(mean(x.l)), Math.abs(mean(x.r)));
  check('the performance used every gesture', ['pluck', 'bloom', 'damp', 'grab'].every(k => counts[k]), `${counts.pluck} plucks, ${counts.bloom} blooms, ${counts.damp} damps, ${counts.grab} pulls`);
  check('no sample over the ceiling, all finite', db(top) <= -1.5 && x.l.every(Number.isFinite) && x.r.every(Number.isFinite), `${db(top).toFixed(2)} dBFS`);
  check('no DC', dc < 1e-3, dc.toExponential(1));
  const heard = loudness(file);
  if (heard) {
    check('loudness -18 to -14 LUFS', heard.lufs >= -18 && heard.lufs <= -14, `${heard.lufs} LUFS`);
    check('true peak under -1 dBFS', heard.peak < -1, `${heard.peak} dBTP`);
  } else check('loudness (RMS, for want of ffmpeg)', db(rms(x.l)) > -26 && db(rms(x.l)) < -12, `${db(rms(x.l)).toFixed(1)} dBFS`);
  check('the page adds under 2 ms', counts.commandMs < 2, `${counts.commandMs.toFixed(2)} ms, worst ${counts.worstMs.toFixed(2)}`);
  check('no page errors', !errors.length, errors.slice(0, 4).join('; '));

  // Nobody acts: silence
  await page.waitForTimeout(6000);
  await page.evaluate(() => { window.blocks = []; });
  await page.waitForTimeout(1500);
  const idle = await take(page);
  check('silence when nobody plays', db(peak(idle.l)) < -80, `${db(peak(idle.l)).toFixed(0)} dBFS`);
  // Out of sight: faded, and back
  const level = async on => {
    await page.evaluate(on => window.sound.on(on), on);
    await page.waitForTimeout(700);
    await page.evaluate(() => { window.blocks = []; window.sound.pluck({string: 3, vel: 0.7, y: 0.5}); });
    await page.waitForTimeout(500);
    return db(peak((await take(page)).l));
  };
  const [hidden, shown] = [await level(false), await level(true)];
  check('faded out of sight, back in sight', hidden < -50 && shown > -30, `${hidden.toFixed(0)} and ${shown.toFixed(0)} dBFS`);
}
await lab.close();
console.log(`WAVs in ${dir}`);
process.exit(checks.every(Boolean) ? 0 : 1);
