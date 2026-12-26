// The page itself in Chrome, several at once: the drawn face with a simulated
// pulse (?input=pointer), played with keys, mouse and __inject, through the
// four states of the heart; a recorded face through the fake camera; and the
// camera picker. Screenshots at the key moments.
//
// Usage: node heartjuice/pulsekit/test/page.mjs [--shots <dir>] [--video <y4m>] [--bpm 72] [--seconds 106] [--only pointer|states|camera|picker]
// A longer --seconds on a still person's video measures false triggers.

import {access, mkdir, writeFile} from 'node:fs/promises';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = arg('shots', null), seconds = Number(arg('seconds', 106)), only = arg('only', null), bpm = Number(arg('bpm', arg('video', null) ? NaN : 72));
const video = resolve(arg('video', join(ROOT, 'test', 'fixtures', 'video', 'strong.y4m')));
if (shots) await mkdir(shots, {recursive: true});
const server = await serve(ROOT), url = `http://localhost:${server.address().port}/heartjuice/pulsekit/`;
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

async function open(args, path, name, before = null) {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required', ...args]});
  const page = await browser.newPage({viewport: {width: 1280, height: 800}}), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // MediaPipe logs its XNNPACK delegate as an error
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('XNNPACK')) errors.push(m.text()); });
  if (before) await page.addInitScript(before);
  await page.goto(url + path);
  const shot = what => shots ? page.screenshot({path: join(shots, `${name}-${what}.png`)}) : null;
  await shot('start');
  await page.click('#start');
  await page.waitForFunction(() => window.pulsekit.started, null, {timeout: 30000})
    .catch(async e => { throw new Error(`START did not start: ${await page.textContent('#error')} ${errors.join('; ')} ${e.message}`); });
  // Every heartbeat as it is sent
  await page.evaluate(() => {
    const {sound} = window.pulsekit, heart = sound.heart;
    window.kicks = [];
    sound.heart = b => { const late = heart(b); window.kicks.push({t: b.t, bpm: b.bpm, measured: b.measured, sure: b.sure, first: b.first, late, now: performance.now()}); return late; };
  });
  return {browser, page, errors, shot};
}
const state = page => page.evaluate(() => ({count: {...window.pulsekit.count}, hits: window.pulsekit.view.hits, streak: window.pulsekit.band.streak, mode: window.pulsekit.state.mode}));
const mode = (page, m, timeout = 30000) => page.waitForFunction(m => window.pulsekit.state.mode === m, m, {timeout});
const FAKE = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];

async function pointer() {
  const {browser, page, errors, shot} = await open([], '?input=pointer', 'pointer');
  check('START works: the button is gone, the engine runs', await page.evaluate(() => document.getElementById('intro').hidden && window.pulsekit.sound.context.state === 'running'));
  await page.mouse.move(640, 300);
  await page.waitForTimeout(1500);
  await shot('reading-hint');
  // While the heart is read, the face's drums play and nothing else does
  for (const [key, drum] of Object.entries({j: 'snare', h: 'hat', k: 'clap', l: 'rim', g: 'openhat', f: 'tom'})) {
    const before = await state(page);
    await page.keyboard.down(key);
    await page.waitForTimeout(45);
    await shot(`hit-${drum}`);
    const after = await state(page);
    await page.waitForTimeout(60);
    await page.keyboard.up(key);
    check(`key ${key}: one ${drum}, drawn`, after.count[drum] === before.count[drum] + 1 && after.hits > before.hits
      && Object.keys(before.count).every(k => k === drum || ['pocket', 'streaks', 'beats'].includes(k) || after.count[k] === before.count[k]));
    await page.waitForTimeout(120);
  }
  const early = await page.evaluate(() => ({mode: window.pulsekit.state.mode, kicks: window.kicks.length, playing: window.pulsekit.band.playing, bar: window.pulsekit.view.shown}));
  check('before the first window: no kick, no bed, no bar', early.mode === 'reading' && !early.kicks && !early.playing && early.bar === 0, JSON.stringify(early));
  await page.waitForFunction(() => window.pulsekit.view.beats.some(b => b.landed), null, {timeout: 20000});
  await page.waitForTimeout(150);
  await shot('first-beat');
  await page.waitForTimeout(3000);
  // On the page's own grid, until the streak
  const streak = await page.evaluate(async () => {
    const {band} = window.pulsekit, key = (type, k) => document.dispatchEvent(new KeyboardEvent(type, {key: k}));
    let had = false;
    for (let i = 0; i < 9; i++) {
      const now = performance.now(), next = band.grid.find(s => s.n % 2 === 0 && s.t > now + 60) ?? {t: band.beatT + band.period};
      await new Promise(ok => setTimeout(ok, next.t - performance.now()));
      key('keydown', 'jhk'[i % 3]);
      had ||= band.streak;
      await new Promise(ok => setTimeout(ok, 60));
      if (i < 8) key('keyup', 'jhk'[i % 3]);
    }
    return had;
  });
  await shot('streak');
  check('keys in time with the pulse start the streak', streak);
  // The mouse turns the head; the space bar opens the mouth
  await page.mouse.move(1200, 300);
  await page.keyboard.down(' ');
  await page.waitForTimeout(700);
  const head = await page.evaluate(() => ({yaw: window.pulsekit.kit.yaw, mouth: window.pulsekit.kit.mouth, toms: window.pulsekit.count.tom}));
  await shot('turned-wah');
  await page.keyboard.up(' ');
  await page.mouse.move(640, 300);
  check('the mouse turns the head, a slowly opened mouth is a wah and no tom', head.yaw > 0.5 && head.mouth > 0.8 && head.toms === 1, JSON.stringify(head));
  await page.waitForTimeout(500);
  const at = await page.evaluate(() => { const v = window.pulsekit.view, b = v.canvas.getBoundingClientRect(); return {x: b.left + v.at.snare.x, y: b.top + v.at.snare.y}; });
  const before = await state(page);
  await page.mouse.click(at.x, at.y);
  check('a press on the brows\' pad is a snare', (await state(page)).count.snare === before.count.snare + 1);
  // Injected: the same path as the camera's, judged on the camera's clock
  const injected = await page.evaluate(async () => {
    const {count, sound, view, band} = window.pulsekit, sent = [], send = sound.sonic.send.bind(sound.sonic), got = [], hit = band.hit.bind(band);
    sound.sonic.send = (...m) => { sent.push(m[1]); return send(...m); };
    band.hit = t => { const r = hit(t); got.push(r); return r; };
    const wait = ms => new Promise(ok => setTimeout(ok, ms)), frame = (b, t) => window.__inject({scores: {browInnerUp: b, browOuterUpLeft: b, browOuterUpRight: b}}, t);
    const out = {snares: 0, drawn: 0, sent: 0};
    for (const off of [0, 70]) {
      for (let i = 0; i < 14; i++) { frame(0, performance.now()); await wait(33); }
      // A sixteenth of the heart 40 ms ago: the camera saw it then
      let s;
      while (!(s = band.grid.find(g => g.sent && Math.abs(performance.now() - g.t - off - 40) < 9))) await wait(4);
      const was = count.snare, drawn = view.hits;
      frame(0.3, s.t + off - 33); frame(0.95, s.t + off);
      out.snares += count.snare - was; out.drawn += view.hits - drawn;
      await wait(120);
    }
    out.sent = sent.filter(n => n === 'pk_snare').length;
    return {...out, got: got.map(g => [g.pocket, Math.round(g.offMs)])};
  });
  check('injected raises of the brows: one sound command and one drawing each', injected.snares === 2 && injected.sent === 2 && injected.drawn === 2, JSON.stringify(injected));
  check('on a sixteenth of the heart: in the pocket; 70 ms off: not', injected.got[0]?.[0] === true && injected.got[1]?.[0] === false, JSON.stringify(injected.got));
  await page.click('#help');
  await page.waitForTimeout(1300);
  await shot('help');
  const text = await page.textContent('#readout');
  check('the readout is there, and says the pulse is simulated', text.includes('GESTURE TO SOUND COMMAND') && text.includes('SIMULATED PULSE'));
  check('no errors on the drawn face', !errors.length, errors.slice(0, 4).join('; '));
  await browser.close();
}

// The heart's states, and a rate that changes
async function states() {
  const {browser, page, errors, shot} = await open([], '?input=pointer&heart=60', 'heart');
  await page.evaluate(() => window.__heart({face: false}));
  await page.waitForTimeout(2600);
  const looking = await page.evaluate(() => ({mode: window.pulsekit.state.mode, note: document.getElementById('note').textContent, face: document.getElementById('l-face').dataset.state}));
  await shot('1-looking');
  check('looking: no face, and the page says so', looking.mode === 'looking' && looking.note === 'Show your face' && looking.face === 'off', JSON.stringify(looking));
  await page.evaluate(() => window.__heart({face: true}));
  await page.waitForTimeout(6000);
  await shot('2-reading');
  check('reading: the pulse light fills', (await state(page)).mode === 'reading' && await page.evaluate(() => document.getElementById('l-pulse').dataset.state === 'filling'));
  await mode(page, 'beating');
  await page.waitForTimeout(4000);
  // Just after a beat
  await page.waitForFunction(() => { const b = window.pulsekit.view.beats.findLast(k => k.t <= performance.now()); return b && performance.now() - b.t < 60; });
  await shot('3-beating');
  await page.waitForFunction(() => { const b = window.pulsekit.view.beats.find(k => k.t > performance.now()); return b && b.t - performance.now() < 190 && b.t - performance.now() > 100; });
  await shot('3-beating-before');
  // The light that the screen throws on the player with each beat, which could feed back into the reading:
  // the picture's mean red, green and blue over eight beats, the pads (and their hint) left out
  const glow = await page.evaluate(async () => {
    const {view} = window.pulsekit, pad = view.pad, c = new OffscreenCanvas(64, 40), x = c.getContext('2d', {willReadFrequently: true}), rows = [];
    view.pad = () => {};
    const end = performance.now() + 8000;
    while (performance.now() < end) {
      await new Promise(ok => requestAnimationFrame(ok));
      x.drawImage(view.canvas, 0, 0, 64, 40);
      const d = x.getImageData(0, 0, 64, 40).data, m = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) m[k] += d[i + k] / 2560;
      rows.push(m);
    }
    view.pad = pad;
    return [0, 1, 2].map(k => { const v = rows.map(r => r[k]).sort((a, b) => a - b); return v[Math.floor(0.98 * v.length)] - v[Math.floor(0.02 * v.length)]; });
  });
  check('a beat changes the screen\'s light by little: under 2 % of white in green, 4 % in red', glow[1] < 5.1 && glow[0] < 10.2, `red ${(glow[0] / 2.55).toFixed(1)}, green ${(glow[1] / 2.55).toFixed(1)}, blue ${(glow[2] / 2.55).toFixed(1)} %`);
  await page.evaluate(() => window.__heart({face: false}));
  await mode(page, 'coasting', 8000);
  await page.waitForTimeout(1500);
  await shot('4-coasting');
  const memory = await page.evaluate(() => window.kicks.at(-1).sure);
  check('coasting: the beats go on, unsure', memory < 0.5, `sure ${memory.toFixed(2)}`);
  await page.evaluate(() => window.__heart({face: true}));
  await page.waitForTimeout(5000);
  await shot('5-coming-back');
  await mode(page, 'beating');
  // The heart speeds up, and the kicks with it
  await page.evaluate(() => window.__heart({bpm: 78}));
  await page.waitForTimeout(20000);
  const r = await page.evaluate(() => ({kicks: window.kicks, bpm: window.pulsekit.state.bpm, true: window.pulsekit.sim.beats}));
  const gaps = r.kicks.slice(1).map((k, i) => k.t - r.kicks[i].t), last = 60000 / (gaps.slice(-5).reduce((a, b) => a + b) / 5);
  check('from 60 to 78 BPM: the kicks follow', Math.abs(last - 78) < 3, `${last.toFixed(1)} BPM`);
  check('no beat missed or doubled through all of it', Math.min(...gaps) > 600 && Math.max(...gaps) < 1300, `${Math.min(...gaps).toFixed(0)} to ${Math.max(...gaps).toFixed(0)} ms`);
  check('kicks are sent ahead, none late', r.kicks.every(k => k.late <= 0), `${Math.min(...r.kicks.map(k => -k.late)).toFixed(0)} ms ahead at least`);
  await shot('6-faster');
  check('no errors through the states', !errors.length, errors.slice(0, 4).join('; '));
  await browser.close();
}

async function camera() {
  if (!await access(video).then(() => true, () => false)) { console.log(`SKIP the camera: no ${video}`); failed++; return; }
  const {browser, page, errors, shot} = await open([...FAKE, `--use-file-for-fake-video-capture=${video}`], '?record', 'camera');
  await page.waitForFunction(() => window.pulsekit.view.target, null, {timeout: 60000});
  await page.evaluate(() => {
    window.track = [];
    window.modes = [];
    const {kit} = window.pulsekit, push = kit.push.bind(kit);
    kit.push = (t, s) => { const e = push(t, s); window.track.push([t, s && {...s.scores, yaw: s.yaw}, e]); return e; };
    setInterval(() => { const m = [window.pulsekit.state.mode, document.getElementById('l-pulse').dataset.state, document.getElementById('l-face').dataset.state].join(); if (window.modes.at(-1)?.[1] !== m) window.modes.push([Math.round(performance.now()), m]); }, 50);
  });
  await page.waitForTimeout(4000);
  await shot('reading');
  await mode(page, 'beating', 40000).catch(() => {});
  await page.waitForTimeout(Math.max(3000, 1000 * seconds - 14000));
  await page.waitForFunction(() => { const b = window.pulsekit.view.beats.findLast(k => k.t <= performance.now()); return !b || performance.now() - b.t < 60; });
  await shot('beating');
  await page.click('#help');
  await page.waitForTimeout(400);
  await shot('panel');
  const r = await page.evaluate(() => ({count: window.pulsekit.count, perf: window.pulsekit.perf, track: window.track, modes: window.modes, kicks: window.kicks, bpm: window.pulsekit.state.bpm,
    simulated: window.pulsekit.state.simulated, light: window.pulsekit.light, load: window.pulsekit.sound.load(), win: window.pulsekit.heart.pipe.last?.model.snrDb, session: window.pulsekit.heart.pipe.session()}));
  if (shots) { await writeFile(join(shots, 'camera-track.json'), JSON.stringify(r.track)); await writeFile(join(shots, 'camera-session.json'), JSON.stringify(r.session)); }
  const span = (r.track.at(-1)[0] - r.track[0][0]) / 1000, faces = r.track.filter(x => x[1]).length, c = r.count;
  console.log(`     ${r.track.length} frames in ${span.toFixed(0)} s, ${faces} with a face; face ${r.perf.faceMs.toFixed(1)} ms, with the crop ${r.perf.workerMs.toFixed(1)}, pulse model ${r.perf.modelMs.toFixed(1)} ms a frame; capture to page ${r.perf.cameraMs.toFixed(0)} ms; ${r.perf.dropped} of ${r.perf.frames} dropped; light ${r.light.toFixed(2)}`);
  console.log(`     states ${r.modes.map(([t, m]) => `${((t - r.modes[0][0]) / 1000).toFixed(1)} s ${m}`).join(' | ')}`);
  console.log(`     ${r.kicks.length} kicks, sure ${r.kicks.at(-1)?.sure.toFixed(2)}, SNR ${r.win?.toFixed(1)} dB, rate ${r.bpm?.toFixed(1)}; hits ${JSON.stringify(c)}`);
  check('the camera: a face, and pads on it', faces > 0.9 * r.track.length);
  check('PULSE goes from filling to beating, FACE is on', r.modes.findIndex(m => m[1] === 'reading,filling,on') >= 0 && r.modes.findIndex(m => m[1] === 'beating,beating,on') > r.modes.findIndex(m => m[1] === 'reading,filling,on') && !r.simulated);
  if (bpm) {
    // The reading holds; the kicks wander about it, more when windows fail. So: how far, over 90 s or more
    const gaps = r.kicks.slice(1).map((k, i) => k.t - r.kicks[i].t), time = gaps.reduce((a, b) => a + b, 0) / 1000, mean = 60 * gaps.length / time;
    const rates = r.kicks.map(k => k.bpm), read = r.kicks.map(k => k.measured), far = a => Math.max(...a.map(v => Math.abs(v - bpm))), share = d => `${(100 * rates.filter(v => Math.abs(v - bpm) <= d).length / rates.length).toFixed(0)} %`;
    const range = a => `${Math.min(...a).toFixed(1)} to ${Math.max(...a).toFixed(1)}`;
    check('the kicks ran for 90 s or more', time >= 90, `${time.toFixed(0)} s, ${rates.length} kicks`);
    check(`the rate read is ${bpm} ± 5 throughout`, far(read) <= 5, range(read));
    check(`the kicks' mean rate is ${bpm} ± 6`, Math.abs(mean - bpm) <= 6, mean.toFixed(1));
    check(`no kick's rate is more than 13 BPM from ${bpm}`, far(rates) <= 13, `${range(rates)}; within 3, 5 and 6 BPM: ${share(3)}, ${share(5)}, ${share(6)}`);
  }
  check('no note of the bed is late', r.perf.bedLate === 0, `${r.perf.bedLate} late`);
  check('kicks are sent ahead, none late', r.kicks.length > 0 && r.kicks.every(k => k.late <= 0), `${r.perf.late} late${r.kicks.map((k, i) => k.late > 0 ? `: beat ${i}, ${k.late.toFixed(0)} ms, committed ${(k.t - k.now).toFixed(0)} ms ahead` : '').join('')}; the first ${(r.kicks[0].t - r.kicks[0].now).toFixed(0)} ms ahead`);
  check('a face at rest plays no snare, clap, rim, tom or open hat', c.tom + c.snare + c.clap + c.rim + c.openhat === 0, `${c.hat} hats, which are blinks; ${c.streaks} streaks`);
  check('no errors on the camera', !errors.length && !r.perf.modelErrors, errors.slice(0, 4).join('; '));
  await browser.close();
}

// Two cameras: what enumerateDevices lists is what the menu offers, and a choice switches the stream and is remembered
async function picker() {
  const {browser, page, errors, shot} = await open([...FAKE.slice(0, 1), '--use-fake-device-for-media-stream=device-count=2'], '', 'picker');
  await page.waitForTimeout(500);
  const read = () => page.evaluate(() => { const s = document.getElementById('camera'); return {hidden: s.hidden, options: [...s.options].map(o => [o.value, o.textContent]), value: s.value,
    using: window.pulsekit.camera.track.getSettings().deviceId, live: window.pulsekit.camera.track.readyState, name: window.pulsekit.camera.label}; });
  const a = await read(), other = a.options.find(o => o[0] !== a.using)?.[0];
  check('the picker names the camera in use and lists both', !a.hidden && a.options.length === 2 && a.value === a.using, JSON.stringify(a.options.map(o => o[1])));
  await shot('two');
  const track = await page.evaluateHandle(() => window.pulsekit.camera.track);
  await page.selectOption('#camera', other);
  await page.waitForFunction(id => window.pulsekit.camera.track.getSettings().deviceId === id, other, {timeout: 8000}).catch(() => {});
  const b = await read(), frames = await page.evaluate(() => window.pulsekit.perf.frames);
  await page.waitForTimeout(800);
  check('choosing the other switches the stream, and lets the first go', b.using === other && b.live === 'live' && b.value === other && await track.evaluate(t => t.readyState) === 'ended'
    && await page.evaluate(() => window.pulsekit.perf.frames) >= frames, b.name);
  await page.reload();
  await page.click('#start');
  await page.waitForFunction(() => window.pulsekit.started, null, {timeout: 30000});
  check('and it is remembered', (await read()).name === b.name, `${b.name}: found by its id, or by its name where the browser gives new ids`);
  check('no errors with two cameras', !errors.length, errors.slice(0, 4).join('; '));
  await browser.close();
}

const all = {pointer, states, camera, picker};
for (const r of await Promise.allSettled(Object.entries(all).filter(([k]) => !only || only.split(',').includes(k)).map(([, f]) => f()))) {
  if (r.status === 'rejected') { console.log(`FAIL ${r.reason?.stack ?? r.reason}`); failed++; }
}
server.close();
process.exit(failed ? 1 : 0);
