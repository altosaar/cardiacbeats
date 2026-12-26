// The page in headless Chrome.
//   pointer   START, the lesson while the (simulated) heart is read, its first
//             beat, every gesture with the real mouse, coasting, no heart
//   strong    the real path on the synthetic face of 72 BPM: the lights, the
//             reading, the beats and what they move, a covered camera
//   picker    two fake cameras: choosing one, and finding it again
//   rest      a recorded person at rest: nothing may be triggered (needs
//             test/fixtures/video/pure10-01.y4m, or --video; else left out)
// Three browsers at a time, about a minute.
//
// Usage: node heartjuice/heartsong/test/page.mjs [--only pointer,strong,picker,rest] [--shots <folder>] [--video <a resting person.y4m>] [--headed]
// strong needs test/fixtures/video/strong.y4m (node test/make-y4m.mjs)

import {access, mkdir, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../../../test/serve.mjs';
import {ROOT, SR, arg, openPage, report, TAPE, unpack, cut, rms, db} from './audio.mjs';

const SHOTS = arg('shots', null) ?? await mkdtemp(join(tmpdir(), 'heartsong-'));
await mkdir(SHOTS, {recursive: true});
const server = await serve(ROOT), base = `http://localhost:${server.address().port}/heartjuice/heartsong/`;
const headless = !process.argv.includes('--headed'), checks = [], add = (...c) => checks.push(c);
const viewport = {width: 1280, height: 800}, fixture = n => join(ROOT, 'test/fixtures/video', `${n}.y4m`);
const launch = (args = []) => chromium.launch({headless, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', ...args]});
const light = (page, name) => page.evaluate(n => ({state: document.getElementById(`light-${n}`).dataset.state, text: document.getElementById(`light-${n}`).textContent}), name);
const say = page => page.evaluate(() => document.getElementById('say').textContent);
const phase = page => page.evaluate(() => window.heartsong.heart.status.phase);

async function pointerPart() {
  const browser = await launch(), {page, errors} = await openPage(browser, `${base}?input=pointer`, {viewport});
  const shot = name => page.screenshot({path: join(SHOTS, `pointer-${name}.png`)});
  const at = rung => 800 * (0.76 - 0.56 * rung / 6);
  await page.waitForTimeout(400);
  await shot('0-start');
  await page.click('#start');
  await page.waitForFunction(() => window.heartsong.sound && window.heartsong.live, null, {timeout: 20000});
  await page.evaluate(() => {
    const {sound} = window.heartsong, {sonic} = sound, send = sonic.send.bind(sonic), beat = sound.beat, reward = sound.mapper.reward.bind(sound.mapper);
    window.sent = []; window.beats = [];
    sonic.send = (...m) => { window.sent.push(m); return send(...m); };
    sound.beat = b => { const late = beat(b); window.beats.push({...b, late}); return late; };
    sound.mapper.reward = (...a) => { const r = reward(...a); window.sent.push(...r.onBeat); return r; };
  });
  const names = () => page.evaluate(() => window.sent.splice(0).filter(m => m[0] === '/s_new').map(m => m[1]));
  const stats = () => page.evaluate(() => ({...window.heartsong.view.stats, state: structuredClone(window.heartsong.singer.state), heart: window.heartsong.heart.status}));

  await page.waitForTimeout(2600);
  add('while the heart is read, the mouth is hinted at', await page.evaluate(() => window.heartsong.view.hint > 0.5 && window.heartsong.heart.status.phase === 'reading'), await say(page));
  await shot('1-reading-mouth');
  await page.waitForFunction(() => window.heartsong.view.handHint > 0.9, null, {timeout: 8000});
  add('and then a hand beside the face', await phase(page) === 'reading');
  await page.waitForTimeout(300);
  await shot('2-reading-hand');
  // A try, while it is read, is answered in full
  await page.mouse.move(640, at(2));
  await names();
  await page.mouse.down();
  await page.waitForTimeout(500);
  add('a try is answered while the heart is read', (await stats()).state.singing && (await names()).includes('so_onset') && await phase(page) === 'reading');
  add('and no beat has been played', await page.evaluate(() => window.beats.length === 0));
  await page.mouse.up();
  await page.waitForFunction(() => window.beats.length > 0, null, {timeout: 12000});
  await page.waitForFunction(() => performance.now() > window.beats[0].t + 450);
  await shot('3-first-beat');
  add('the first beat comes, marked as simulated', (await light(page, 'pulse')).text.trim() === 'SIMULATED PULSE 72' && await phase(page) === 'beating');
  await page.waitForTimeout(1200);

  await names();
  await page.mouse.down();
  await page.waitForTimeout(700);
  const sung = await stats();
  add('a press sings', sung.state.singing && (await names()).includes('so_onset'), `open ${sung.state.open.toFixed(2)}`);
  await page.mouse.move(640, at(5), {steps: 12});
  await page.waitForTimeout(150);
  const up = await stats();
  add('the pointer moved up climbs the ladder, to the rung at its height', up.steps > sung.steps && up.state.rung === 5, `rung ${up.state.rung + 1}`);
  add('each step ticks', (await names()).filter(n => n === 'so_tick').length === up.steps - sung.steps, `${up.steps - sung.steps} steps`);
  await page.waitForTimeout(500);
  await shot('4-sing');
  await page.keyboard.down('Shift');
  await page.waitForTimeout(500);
  add('shift brings the choir', (await stats()).state.choir && (await names()).filter(n => n === 'so_breath').length === 2);
  await page.waitForTimeout(5000);
  const bloom = await stats(), heard = await names();
  add('held for four beats, the note blooms, and rings on the next ones', bloom.blooms === 1 && bloom.state.held >= 5 && heard.filter(n => n === 'so_bell').length >= bloom.state.held - 5, `${bloom.state.held} beats: ${heard.join(' ')}`);
  await shot('5-bloom');
  await page.keyboard.up('Shift');
  await page.mouse.up();
  await page.waitForTimeout(700);
  add('let go, it shuts with an "m"', !(await stats()).state.singing && (await names()).includes('so_close'));
  await shot('6-echo');
  // Light on the beat: the whole stage's brightness at the pulse's height and at its foot, while singing
  await page.mouse.down();
  await page.waitForTimeout(1500);
  const glow = await page.evaluate(async () => {
    const {view} = window.heartsong, small = new OffscreenCanvas(64, 40).getContext('2d', {willReadFrequently: true}), high = [], low = [], t0 = performance.now();
    while (performance.now() - t0 < 5000) {
      await new Promise(ok => requestAnimationFrame(ok));
      small.fillStyle = 'rgb(90 80 75)';     // a camera's picture of a room
      small.fillRect(0, 0, 64, 40);
      small.drawImage(view.canvas, 0, 0, 64, 40);
      const d = small.getImageData(0, 0, 64, 40).data, p = view.trace.at(performance.now());
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      (p > 0.7 ? high : p < 0.1 ? low : []).push(s / (d.length / 4));
    }
    const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
    return [mean(high), mean(low)];
  });
  await page.mouse.up();
  add('no flash on the beat: the stage changes by less than 1 % of full brightness', Math.abs(glow[0] - glow[1]) < 0.01, `${(100 * glow[0]).toFixed(1)} % at the pulse's height, ${(100 * glow[1]).toFixed(1)} % at its foot`);
  // The heart, faster by hand
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(2500);
  const quick = await page.evaluate(() => window.beats.at(-1));
  add('the up arrow speeds the heart up', Math.abs(quick.bpm - 90) < 1, `${quick.bpm} BPM`);
  // What a mood looks like: a resting rate said to be known
  for (const [name, rest] of [['quick', 75], ['calm', 105]]) {
    await page.evaluate(rest => { window.heartsong.heart.rest = rest; }, rest);
    await page.waitForTimeout(6500);
    const {heart} = await stats();
    add(`a ${name} heart colours the stage and the drone`, heart.mood === (name === 'quick' ? 1 : -1));
    await shot(`7-${name}`);
  }
  await page.evaluate(() => window.__heart({good: false}));
  await page.waitForTimeout(3000);
  add('coasting: the beats go on, softer, and a line says what helps', await phase(page) === 'coasting' && /hold still/i.test(await say(page)) && await page.evaluate(() => window.beats.at(-1).depth < 0.6 && window.beats.at(-1).t > performance.now() - 700));
  await shot('8-coasting');
  await page.evaluate(() => window.__heart({good: true}));
  await page.click('#help');
  await page.waitForTimeout(300);
  await shot('9-help');
  const rows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#readout dt')].map(d => [d.textContent, d.nextElementSibling.textContent])));
  for (const [k, v] of Object.entries(rows)) console.log(`  ${k.padEnd(26)} ${v}`);
  await page.click('#help');
  // Injected faces and hands: the same path
  await names();
  await page.evaluate(async () => { for (let i = 0; i < 12; i++) { window.__inject({jaw: i < 4 ? 0 : 0.5, hand: {x: 0.1, y: 0.4}}); await new Promise(ok => setTimeout(ok, 33)); } });
  const injected = await stats();
  add('an injected face sings, and an injected hand on the left moves the ladder there', (await names()).includes('so_onset') && injected.state.singing && injected.state.side === -1);
  await page.waitForTimeout(250);
  await shot('10-left');
  await page.evaluate(async () => { for (let i = 0; i < 12; i++) { window.__inject(null); await new Promise(ok => setTimeout(ok, 33)); } });
  add('a lost face is let go, without an "m"', !(await stats()).state.singing && !(await names()).includes('so_close'));
  const late = await page.evaluate(() => window.beats.map(b => b.late)), ms = await page.evaluate(() => [window.heartsong.perf.handleMs, window.heartsong.perf.handleMaxMs]);
  add('every beat is sent ahead of its time', late.every(v => v < 0), `${late.length} beats, ${(-Math.max(...late)).toFixed(0)} to ${(-Math.min(...late)).toFixed(0)} ms ahead`);
  add('from a face to its sound commands under 2 ms', ms[0] < 2, `${ms[0].toFixed(2)} ms, at most ${ms[1].toFixed(2)} ms`);
  add('pointer: no errors', !errors.length, errors.slice(0, 3).join('; '));
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.setViewportSize({width: 390, height: 780});
  await page.evaluate(async () => { for (let i = 0; i < 50; i++) { window.__inject({jaw: i < 10 ? 0 : 0.5, hand: {x: 0.8, y: 0.4}}); await new Promise(ok => setTimeout(ok, 33)); } });
  await shot('11-phone');
  await browser.close();
}

async function strongPart() {
  await access(fixture('strong')).catch(() => { throw new Error('strong.y4m missing: node test/make-y4m.mjs'); });
  const browser = await launch(['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${fixture('strong')}`]);
  const {page, errors} = await openPage(browser, base, {viewport}), shot = name => page.screenshot({path: join(SHOTS, `strong-${name}.png`)});
  await page.evaluate(`window.tape = ${TAPE}`);
  await page.click('#start');
  await page.waitForFunction(() => window.heartsong.sound && window.heartsong.singer.state.seen, null, {timeout: 40000});
  await page.evaluate(() => {
    const {sound} = window.heartsong, beat = sound.beat;
    window.beats = [];
    sound.beat = b => { const late = beat(b); window.beats.push({...b, late, at: sound.toContext(b.t)}); return late; };
    return window.tape(sound);
  });
  await page.waitForTimeout(4000);
  const faceOn = await light(page, 'face'), reading = await light(page, 'pulse');
  add('strong.y4m: the FACE light is on and PULSE is filling', faceOn.state === 'on' && reading.state === 'reading', await say(page));
  add('strong.y4m: the camera is at 70 % or more of its brightness', await page.evaluate(() => Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(document.getElementById('video')).filter)[1]) >= 0.7));
  await shot('1-reading');
  await page.waitForFunction(() => window.beats.length, null, {timeout: 25000});
  await page.waitForTimeout(17000);
  await shot('2-beating');
  const got = await page.evaluate(() => ({beats: window.beats, status: window.heartsong.heart.status, perf: window.heartsong.perf, sung: window.heartsong.view.stats.rings, context: window.heartsong.sound.context.currentTime}));
  const beating = await light(page, 'pulse');
  add('strong.y4m: PULSE beats at 72 ± 3', beating.state === 'beating' && Math.abs(got.status.bpm - 72) <= 3, `${got.status.bpm.toFixed(1)} BPM, next beat ± ${got.status.sigma.toFixed(0)} ms`);
  const gaps = got.beats.slice(1).map((b, i) => b.t - got.beats[i].t).slice(3), mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  add('strong.y4m: the thumps are scheduled at it', Math.abs(60000 / mean - 72) <= 3 && got.beats.every(b => b.late < 0), `${(60000 / mean).toFixed(1)} BPM over ${gaps.length + 4} beats, sent ${(-Math.max(...got.beats.map(b => b.late))).toFixed(0)} ms or more ahead`);
  // And heard: where the level under 200 Hz jumps up, beat by beat
  const tape = unpack(await page.evaluate(() => window.recorded()));
  const off = got.beats.slice(4).filter(b => b.at < got.context - 0.3).map(b => {
    const seg = cut(tape, b.at - 0.05, b.at + 0.06), w = 48, l = Array.from({length: Math.floor(seg.l.length / w)}, (_, i) => Math.max(...seg.l.slice(i * w, i * w + w).map(Math.abs)));
    const floor = Math.max(...l.slice(0, 40)), top = Math.max(...l);
    return 1000 * l.findIndex((v, i) => i > 30 && v > floor + 0.06 * (top - floor)) * w / SR - 50;
  });
  add('strong.y4m: and heard on the predicted beats, within 5 ms', off.length > 8 && off.every(v => Math.abs(v) <= 5), off.map(v => v.toFixed(0)).join(' ') + ' ms');
  const level = (a, b) => { const x = cut(tape, a, b); return db(rms(x.l)); };
  const throb = got.beats.slice(4, -2).map(b => level(b.at, b.at + 0.08) - level(b.at + 0.7, b.at + 0.8)).sort((a, b) => a - b);
  add('strong.y4m: the drone throbs with it', throb[throb.length >> 1] > 3, `${throb[throb.length >> 1].toFixed(1)} dB (median)`);
  console.log('strong', JSON.stringify(got.perf));
  // The hand model at its busiest: the face must still get its frames
  const frames = await page.evaluate(async () => {
    const {perf, heart} = window.heartsong, a = {...perf};
    perf.handsAlways = true;
    await new Promise(ok => setTimeout(ok, 12000));
    perf.handsAlways = false;
    return {frames: perf.frames - a.frames, lost: perf.dropped - a.dropped, hands: perf.hands - a.hands, bpm: heart.status.bpm, ms: perf.handMs};
  });
  add('strong.y4m: a hand always in sight costs the face under 2 % of its frames, and the rate nothing', frames.lost <= 0.02 * frames.frames && Math.abs(frames.bpm - 72) <= 3, `${frames.lost} of ${frames.frames} lost; ${frames.hands} looks for hands at ${frames.ms.toFixed(0)} ms; ${frames.bpm.toFixed(1)} BPM`);
  // The camera covered: the page is told of no face, as the workers would
  await page.evaluate(() => {
    const {source} = window.heartsong.heart, sample = source.sample.bind(source), {singer} = window.heartsong, push = singer.push.bind(singer);
    window.uncover = () => { delete source.sample; delete singer.push; };
    source.sample = (t, r, now) => sample(t, null, now);
    singer.push = t => push(t, null);
  });
  await page.waitForTimeout(4500);
  const covered = await page.evaluate(() => window.beats.at(-1));
  add('strong.y4m: the face hidden, the beats go on from memory', await phase(page) === 'coasting' && covered.depth < 0.7 && (await light(page, 'face')).state === 'off', `depth ${covered.depth.toFixed(2)}; "${await say(page)}"`);
  await shot('3-coasting');
  await page.evaluate(() => window.uncover());
  await page.waitForTimeout(3500);
  await shot('4-coasting-refill');
  await page.waitForFunction(() => window.heartsong.heart.status.phase === 'beating', null, {timeout: 20000}).catch(() => {});
  add('strong.y4m: uncovered, the reading comes back', await phase(page) === 'beating');
  add('strong.y4m: no errors', !errors.length, errors.slice(0, 3).join('; '));
  await browser.close();
}

async function pickerPart() {
  const browser = await launch(['--use-fake-device-for-media-stream=device-count=2']);
  const context = await browser.newContext({viewport, permissions: ['camera']}), go = async () => {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(base);
    await page.click('#start');
    await page.waitForFunction(() => window.heartsong.cameras.names, null, {timeout: 20000});
    return {page, errors};
  };
  const now = page => page.evaluate(() => ({track: document.getElementById('video').srcObject.getVideoTracks()[0].label, live: document.getElementById('video').srcObject.getVideoTracks()[0].readyState,
    picked: document.querySelector('#camera select')?.selectedOptions[0].textContent, all: window.heartsong.cameras.names, playing: !document.getElementById('video').paused}));
  const {page, errors} = await go(), before = await now(page);
  const other = before.all.find(n => n !== before.picked);
  add('two cameras: a menu on the stage names the one in use', before.all.length === 2 && before.picked === before.track, JSON.stringify(before.all));
  await page.evaluate(() => { window.old = document.getElementById('video').srcObject.getVideoTracks()[0]; });
  await page.selectOption('#camera select', {label: other});
  await page.waitForFunction(o => document.getElementById('video').srcObject.getVideoTracks()[0].label === o, other, {timeout: 8000}).catch(() => {});
  const after = await now(page);
  add('choosing the other switches to it at once, and lets the first go', after.track === other && after.picked === other && after.live === 'live' && after.playing && await page.evaluate(() => window.old.readyState === 'ended'), after.track);
  await page.waitForTimeout(4200);
  add('nobody in the picture: the lights say so, and a line says what to do', (await light(page, 'face')).state === 'off' && (await light(page, 'pulse')).state === 'looking' && await say(page) === 'Show your face', await say(page));
  await page.screenshot({path: join(SHOTS, 'picker-looking.png')});
  await page.close();
  const again = await go();
  add('and it is remembered', (await now(again.page)).track === other, (await now(again.page)).track);
  add('picker: no errors', !errors.length && !again.errors.length, [...errors, ...again.errors].slice(0, 3).join('; '));
  await again.page.evaluate(() => localStorage.setItem('heartsong.camera', '{"id":"gone","label":"gone"}'));
  await again.page.close();
  add('a remembered camera that is gone: another one opens', (await now((await go()).page)).live === 'live');
  await browser.close();
}

async function restPart() {
  const video = arg('video', fixture('pure10-01'));
  if (await access(video).then(() => false, () => true)) { console.log(`rest left out: no ${video}`); return; }
  const browser = await launch(['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`]);
  const {page, errors} = await openPage(browser, base, {viewport});
  await page.click('#start');
  await page.waitForFunction(() => window.heartsong.sound && window.heartsong.singer.state.seen, null, {timeout: 40000});
  const seen = await page.evaluate(async () => {
    const {singer, heart} = window.heartsong, events = [], phases = {};
    for (const k of ['push', 'hand']) { const f = singer[k].bind(singer); singer[k] = (...a) => { const e = f(...a); events.push(...e.map(x => x.type)); return e; }; }
    const {sound} = window.heartsong, beat = sound.beat, lates = [];
    sound.beat = b => { const late = beat(b); lates.push(late); return late; };
    const t0 = performance.now();
    while (performance.now() - t0 < 40000) { phases[heart.status.phase] = (phases[heart.status.phase] ?? 0) + 1; await new Promise(ok => setTimeout(ok, 50)); }
    return {events, phases, lates, status: heart.status, perf: window.heartsong.perf, hands: window.heartsong.handReady};
  });
  await page.screenshot({path: join(SHOTS, 'rest-beating.png')});
  console.log('rest', JSON.stringify(seen));
  add('and no beat of theirs is sent late', seen.lates.length > 20 && seen.lates.every(v => v < 0), `${seen.lates.length} beats, ${(-Math.max(...seen.lates)).toFixed(0)} ms or more ahead; the first ${(-seen.lates[0]).toFixed(0)} ms`);
  add('a recorded person at rest triggers nothing for 40 s', !seen.events.length, seen.events.join(' ') || 'no events');
  add('and their pulse is found', seen.status.phase === 'beating' || seen.phases.beating > 0, `${seen.status.bpm?.toFixed(1)} BPM`);
  // Their own mouth is shut: what an open one looks like over a camera's picture
  await page.evaluate(() => { const {singer} = window.heartsong, push = singer.push.bind(singer); singer.push = (t, d) => push(t, d && {...d, scores: {...d.scores, jawOpen: 0.55}}); });
  await page.evaluate(() => { window.heartsong.singer.armed = true; });
  await page.waitForTimeout(2200);
  await page.screenshot({path: join(SHOTS, 'rest-singing.png')});
  add('rest: no errors', !errors.length, errors.slice(0, 3).join('; '));
  await browser.close();
}

const only = arg('only', 'pointer,strong,picker,rest').split(','), parts = {pointer: pointerPart, strong: strongPart, picker: pickerPart, rest: restPart};
await Promise.all([['pointer'], ['strong'], ['picker', 'rest']].map(async line => { for (const name of line) if (only.includes(name)) await parts[name](); }));
server.close();
console.log(`screenshots in ${SHOTS}`);
process.exit(report(checks) ? 1 : 0);
