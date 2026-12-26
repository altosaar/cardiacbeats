// The page in Chrome, in parts that can run side by side:
//   heart    the fake camera's face (strong.y4m, 72 BPM) through the real models: looking to
//            beating, two strings chosen by injected hands, a hidden face, and back
//   play     every gesture against a simulated pulse, and what the engine is sent
//   cameras  no face in sight; two cameras (the list stubbed): the menu switches and remembers
//   mouse    ?input=pointer, with Chrome's own mouse: chosen, plucked by the simulated pulse, pinched
//   still    a recorded person who sits still (--video), through the real hand model: nothing happens
//   long     strong.y4m for 75 s: some of its windows fail the gate, and the beats must not mind
//
// Usage: node heartjuice/heartstrings/test/page.mjs [--only heart,play,cameras,mouse,still,long] [--video <file.y4m>] [--shots <dir>] [--gpu] [--headed]
// --gpu: Chrome draws with the real graphics card (macOS), and the hand model runs on it

import {access, mkdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {open, newPage, ROOT} from './lab.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = arg('shots', null), only = arg('only', 'heart,play,cameras,mouse').split(',');
if (shots) await mkdir(shots, {recursive: true});
const video = join(ROOT, 'test/fixtures/video/strong.y4m');
const checks = [];
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const gpu = process.argv.includes('--gpu') ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [];
const FAKE = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];

// Opens the page, presses START, and gives the hands and what is sent to the engine
async function visit(args, query = '') {
  const lab = await open([...gpu, ...FAKE, ...args]);
  const {page, errors} = await newPage(lab.browser, `${lab.url}/heartjuice/heartstrings/${query}`, {viewport: {width: 1280, height: 720}});
  const p = {page, errors, lab,
    shot: async name => { if (shots) await page.screenshot({path: join(shots, `${name}.png`)}); },
    state: () => page.evaluate(() => ({...window.heartstrings.state(), counts: {...window.heartstrings.counts}, perf: {...window.heartstrings.perf},
      lights: Object.fromEntries(['face', 'hands', 'pulse'].map(k => [k, document.getElementById(`light-${k}`).dataset.state])),
      note: document.getElementById('note').textContent})),
    until: (fn, arg, timeout = 40000) => page.waitForFunction(fn, arg, {timeout, polling: 50}),
    go: (from, to, n) => page.evaluate(([a, b, n]) => window.go(a, b, n), [from, to, n]),
    away: async () => { await page.evaluate(() => { window.now = null; }); await page.waitForTimeout(150); }};
  p.start = async () => {
    await page.click('#start');
    await p.until(() => window.heartstrings.state().started);
    // The hands are ours from here; every beat is noted, with where its bundle was stamped
    await page.evaluate(async () => {
      const {handAt, message} = await import('/heartjuice/heartstrings/src/pointer.js'), {sound, heartstrings} = window;
      const sent = window.sent = [], beats = window.beats = [], send = sound.sonic.send.bind(sound.sonic), sendOSC = sound.sonic.sendOSC.bind(sound.sonic);
      sound.sonic.send = (...m) => { sent.push(m); send(...m); };
      let stamp = null;
      sound.sonic.sendOSC = b => { const v = new DataView(b.buffer ?? b, b.byteOffset ?? 0); stamp = v.getUint32(8) + v.getUint32(12) / 2 ** 32; sendOSC(b); };
      const beat = sound.beat;
      sound.beat = b => {
        const late = beat({...b, double: false}), out = sound.context.getOutputTimestamp(), engine = stamp - (sound.sonic.clock.now() - sound.context.currentTime);
        if (b.double) beat(b);
        // When it will be heard, by one fresh reading of the clocks, against the predicted beat
        beats.push({...b, late, now: performance.now(), off: (engine + 0.003 - out.contextTime) * 1000 + out.performanceTime - b.t, order: [...heartstrings.sequence.order]});
        return late;
      };
      const aspect = innerWidth / innerHeight, path = [];
      window.now = null;
      setInterval(() => {
        if (path.length) window.now = path.shift();
        if (window.now) { heartstrings.hold(true); window.__inject(message(performance.now(), aspect, window.now.map(([x, y, pose]) => handAt(x, y, aspect, {pose, palm: 0.2})))); }
      }, 33);
      window.go = async (from, to, n) => {
        for (let k = 1; k <= n; k++) path.push(from.map(([x, y, pose], i) => [x + (to[i][0] - x) * k / n, y + (to[i][1] - y) * k / n, pose]));
        while (path.length) await new Promise(ok => setTimeout(ok, 5));
      };
    });
  };
  // A finger through the string at x, once, from the left
  p.through = async (x, y = 0.45) => { await p.go([[x - 0.035, y, 'point']], [[x - 0.03, y, 'point']], 6); await p.go([[x - 0.03, y, 'point']], [[x + 0.035, y, 'point']], 3); await p.away(); };
  return p;
}
const X = [0.05, 0.13, 0.21, 0.29, 0.71, 0.79, 0.87, 0.95];
const bpmOf = beats => 60000 * (beats.length - 1) / (beats.at(-1).t - beats[0].t);
const worst = list => Math.max(...list.map(Math.abs));

const parts = {
  async heart() {
    if (!await access(video).then(() => true, () => false)) throw new Error('No test video: node test/make-y4m.mjs');
    const p = await visit([`--use-file-for-fake-video-capture=${video}`]);
    await p.page.waitForTimeout(1500);
    await p.shot('heart-0-intro');
    await p.start();
    await p.until(() => document.getElementById('light-face').dataset.state === 'on');
    check('FACE comes on', true);
    await p.until(() => window.heartstrings.models.hands === 'ready' && window.heartstrings.models.pulse === 'ready');
    await p.through(X[1]);
    await p.through(X[5]);
    let s = await p.state();
    check('strings are chosen while the heart is read, and there is no beat', s.order.join() === '1,5' && s.counts.beat === 0 && s.name === 'reading' && s.lights.pulse === 'filling', `${s.name}, ${s.order}`);
    await p.go([[X[1] + 0.035, 0.5, 'point']], [[X[1] + 0.035, 0.5, 'point']], 4);
    s = await p.state();
    check('HANDS comes on', s.lights.hands === 'on');
    await p.shot('heart-1-reading');
    await p.away();
    await p.until(() => window.beats.length > 0);
    const [first, before] = await p.page.evaluate(() => [window.beats[0], window.heartstrings.heart.pipe.last.gate.good]);
    check('the first beat follows a good window, with the bloom and the first chosen string', before && first.first && first.bloom === 0 && first.string === 1);
    await p.page.waitForTimeout(Math.max(0, first.t - await p.page.evaluate(() => performance.now()) + 120));
    await p.shot('heart-2-first-beat');
    await p.page.waitForTimeout(15000);
    s = await p.state();
    await p.shot('heart-3-beating');
    const beats = await p.page.evaluate(() => window.beats), later = beats.slice(3);
    check('the sequence plays at 72 ± 3 BPM', Math.abs(bpmOf(later) - 72) <= 3, `${bpmOf(later).toFixed(1)} BPM over ${later.length} beats`);
    check('the two strings take turns', beats.every((b, k) => b.string === [1, 5][k % 2]));
    check('beats are stamped within 5 ms of the prediction, none late', worst(beats.map(b => b.off)) < 5 && beats.every(b => b.late < 0), `worst ${worst(beats.map(b => b.off)).toFixed(1)} ms, sent ${Math.min(...beats.map(b => -b.late)).toFixed(0)} ms ahead or more`);
    console.log(`     rate at each beat: ${beats.map(b => b.bpm.toFixed(0)).join(' ')}`);
    check('PULSE is beating', s.lights.pulse === 'beating' && !s.simulated, `SNR ${await p.page.evaluate(() => window.heartstrings.heart.pipe.last.model.snrDb.toFixed(1))} dB, sure ${s.sure.toFixed(2)}`);
    console.log(`     ${s.perf.fps.toFixed(0)} frames a second; face ${s.perf.faceMs.toFixed(1)} ms, ${s.perf.faceSkipped} of ${s.perf.frames} skipped; ME-rPPG ${s.perf.modelMs.toFixed(1)} ms; hands ${s.perf.handMs.toFixed(1)} ms on the ${s.delegate}, ${s.perf.handSkipped} skipped; drawing ${s.perf.drawMs.toFixed(1)} ms`);
    // The camera goes black: from memory
    await p.page.evaluate(() => { window.heartstrings.camera.stream.getTracks()[0].enabled = false; });
    await p.until(() => window.heartstrings.state().name === 'coasting');
    await p.page.waitForTimeout(3300);
    s = await p.state();
    await p.shot('heart-4-coasting');
    const memory = (await p.page.evaluate(() => window.beats)).slice(-3);
    check('without a face the beats go on from memory, softer, and the page says what to do', memory.every(b => b.coasting) && memory.at(-1).sure < 0.5 * later.at(-1).sure && /light/.test(s.note) && s.lights.pulse === 'coasting', `sure ${memory.at(-1).sure.toFixed(2)}, "${s.note}"`);
    console.log(`     and in the dark: ${(await p.page.evaluate(() => window.beats)).slice(beats.length).map(b => `${b.bpm.toFixed(0)}${b.coasting ? 'c' : ''}`).join(' ')}`);
    await p.page.evaluate(() => { window.heartstrings.camera.stream.getTracks()[0].enabled = true; });
    await p.until(() => window.heartstrings.state().name === 'beating');
    const all = await p.page.evaluate(() => window.beats), gaps = all.slice(1).map((b, i) => b.t - all[i].t);
    check('the pulse comes back, and no beat was missed or doubled', gaps.every(g => g > 600 && g < 1100), `gaps ${Math.min(...gaps).toFixed(0)} to ${Math.max(...gaps).toFixed(0)} ms`);
    return p;
  },

  async play() {
    const p = await visit([`--use-file-for-fake-video-capture=${video}`]);
    await p.start();
    await p.until(() => window.heartstrings.models.hands === 'ready');
    await p.page.evaluate(() => { window.heartstrings.hold(true); window.__heart({bpm: 60, reading: 7}); });
    await p.page.waitForTimeout(3300);
    await p.shot('play-0-hint-reading');
    check('the hint plays while the heart is read', await p.page.evaluate(() => window.heartstrings.view.hintFrom !== null));
    await p.go([[X[3] - 0.03, 0.45, 'point']], [[X[3] - 0.02, 0.45, 'point']], 8);
    await p.shot('play-1-near');
    await p.page.evaluate(() => { window.sent.length = 0; });
    await p.go([[X[3] - 0.02, 0.45, 'point']], [[X[3] + 0.04, 0.45, 'point']], 2);
    await p.page.waitForTimeout(40);
    const sent = await p.page.evaluate(() => window.sent.filter(m => m[0] === '/s_new').map(m => m[1]));
    await p.shot('play-2-pluck');
    check('a pluck answers at once, and the string is taken up', sent.filter(n => n === 'hs_string').length === 1 && sent.includes('hs_take'), sent.join(', '));
    await p.away();
    await p.through(X[5]);
    await p.through(X[0]);
    await p.until(() => window.beats.length >= 7);
    const slow = await p.page.evaluate(() => window.beats);
    check('three strings at 60 BPM: in the order chosen, looping, on the beat', slow.every((b, k) => b.string === [3, 5, 0][k % 3]) && worst(slow.slice(1).map((b, i) => b.t - slow[i].t - 1000)) < 1 && worst(slow.map(b => b.off)) < 5, `${slow.map(b => b.string)}; worst ${worst(slow.map(b => b.off)).toFixed(1)} ms`);
    await p.page.evaluate(() => new Promise(ok => { const b = window.beats.at(-1).t; setTimeout(ok, b + 780 - performance.now()); }));
    await p.shot('play-3-light-on-its-way');
    const n = await p.page.evaluate(() => { window.__heart({bpm: 90}); return window.beats.length; });
    await p.until(n => window.beats.length >= n + 7, n);
    const fast = (await p.page.evaluate(() => window.beats)).slice(n), gaps = fast.slice(1).map((b, i) => b.t - fast[i].t);
    check('at 90 BPM the same, within two beats', gaps.slice(1).every(g => Math.abs(g - 666.7) < 1) && fast.every((b, k) => b.string === [3, 5, 0][(n + k) % 3]), gaps.map(g => g.toFixed(0)).join(' '));
    await p.through(X[5]);
    let k = await p.page.evaluate(() => window.beats.length + 1);
    await p.until(k => window.beats.length >= k + 4, k);
    const skip = (await p.page.evaluate(() => window.beats)).slice(k).map(b => b.string);
    check('plucked again, a string is let go and skipped', !skip.includes(5) && skip.includes(3) && skip.includes(0), skip.join(' '));
    // Held in a pinch: twice a turn, and chosen still when let go
    await p.go([[X[3] + 0.012, 0.4, 'point']], [[X[3] + 0.012, 0.4, 'point']], 6);
    await p.go([[X[3], 0.4, 'pinch']], [[X[3] + 0.06, 0.45, 'pinch']], 12);
    k = await p.page.evaluate(() => window.beats.length);
    await p.until(k => window.beats.length >= k + 4, k);
    await p.shot('play-4-pinch');
    const doubled = (await p.page.evaluate(() => window.beats)).slice(k);
    await p.go([[X[3] + 0.06, 0.45, 'point']], [[X[3] + 0.06, 0.45, 'point']], 3);
    await p.away();
    let s = await p.state();
    check('a chosen string held in a pinch is played twice a turn, and stays chosen', doubled.every(b => b.double === (b.string === 3)) && s.order.includes(3) && s.counts.grab === 1 && !(await p.page.evaluate(() => window.heartstrings.sequence.doubled.size)), doubled.map(b => `${b.string}${b.double ? '×2' : ''}`).join(' '));
    // A sweep down the other side, then nothing for two rounds
    await p.go([[0.66, 0.5, 'point']], [[0.67, 0.5, 'point']], 5);
    await p.go([[0.67, 0.5, 'point']], [[0.99, 0.5, 'point']], 7);
    await p.shot('play-5-sweep');
    await p.away();
    s = await p.state();
    check('a sweep chooses a whole side, in its order', s.order.slice(-4).join() === '4,5,6,7' && s.order.length === 6, s.order.join(' '));
    k = await p.page.evaluate(() => { window.__heart({bpm: 150}); return window.beats.length; });
    await p.until(k => window.beats.slice(k).some(b => b.bloom !== null), k);
    const bloom = (await p.page.evaluate(() => window.beats)).slice(k);
    await p.page.waitForTimeout(550);
    await p.shot('play-6-bloom');
    check('six strings left to play bloom after two rounds', bloom.length >= 12 && bloom.length <= 18 && bloom.at(-1).bloom === 0, `at beat ${bloom.length}`);
    await p.page.evaluate(() => window.__heart({bpm: 72}));
    await p.go([[0.36, 0.55, 'open']], [[0.36, 0.55, 'open']], 16);
    await p.shot('play-7-palm');
    k = await p.page.evaluate(() => window.beats.length + 1);
    s = await p.state();
    await p.until(k => window.beats.length >= k + 3, k);
    const after = (await p.page.evaluate(() => window.beats)).slice(k);
    check('a palm lets everything go; the knock goes on', s.order.length === 0 && s.counts.palm === 1 && after.every(b => b.string === null), JSON.stringify(s.counts));
    await p.away();
    await p.page.evaluate(() => window.__heart({coast: true}));
    await p.page.waitForTimeout(1000);
    s = await p.state();
    check('a simulated pulse always says so', s.simulated && await p.page.evaluate(() => /simulated/.test(document.getElementById('light-pulse').textContent)));
    check('the page adds under 2 ms', s.perf.commandMs < 2, `${s.perf.commandMs.toFixed(2)} ms, worst ${s.perf.worstMs.toFixed(2)}; drawing ${s.perf.drawMs.toFixed(1)} ms`);
    await p.page.click('#help');
    await p.page.waitForTimeout(500);
    await p.shot('play-8-help');
    check('the ? panel opens with its readout', await p.page.evaluate(() => document.querySelectorAll('#readout dd').length > 10));
    return p;
  },

  async cameras() {
    // Chrome's own test picture, of nobody
    const p = await visit([]);
    await p.page.evaluate(() => {
      const real = navigator.mediaDevices, list = real.enumerateDevices.bind(real), get = real.getUserMedia.bind(real);
      window.asked = [];
      real.enumerateDevices = async () => { const all = await list(), v = all.find(d => d.kind === 'videoinput'); return [...all.filter(d => d.kind !== 'videoinput'), v, {kind: 'videoinput', deviceId: 'second', label: 'Desk camera', groupId: ''}]; };
      real.getUserMedia = async c => {
        const id = c.video.deviceId?.exact ?? c.video.deviceId?.ideal;
        window.asked.push(id ?? null);
        if (id !== 'second') return get(c);
        const stream = await get({video: {width: 640, height: 480}}), track = stream.getVideoTracks()[0], settings = track.getSettings.bind(track);
        track.getSettings = () => ({...settings(), deviceId: 'second'});
        Object.defineProperty(track, 'label', {value: 'Desk camera'});
        return stream;
      };
    });
    await p.start();
    await p.until(() => /face/.test(document.getElementById('note').textContent));
    let s = await p.state();
    check('nobody in sight: looking, one line, no beat', s.name === 'looking' && s.note === 'Show your face' && s.lights.face === 'off' && s.lights.pulse === 'off' && s.counts.beat === 0);
    await p.shot('cameras-0-looking');
    await p.until(() => window.heartstrings.models.hands === 'ready');
    await p.through(X[2]);
    check('the strings play all the same', (await p.state()).order.join() === '2');
    const before = await p.page.evaluate(() => { window.old = window.heartstrings.camera.stream; const m = document.getElementById('camera-menu'); return {hidden: m.hidden, now: m.selectedOptions[0]?.textContent, n: m.options.length}; });
    check('two cameras: a menu, with the one in use named', !before.hidden && before.n === 2 && before.now !== 'Desk camera', before.now);
    await p.page.selectOption('#camera-menu', 'second');
    await p.until(() => window.heartstrings.camera.id === 'second');
    await p.page.waitForTimeout(300);
    const after = await p.page.evaluate(async () => {
      const f = window.heartstrings.perf.frames;
      await new Promise(ok => setTimeout(ok, 500));
      return {stopped: window.old.getTracks().every(t => t.readyState === 'ended'), now: document.getElementById('camera-menu').selectedOptions[0].textContent,
        shown: document.getElementById('video').srcObject === window.heartstrings.camera.stream, frames: window.heartstrings.perf.frames - f, stored: localStorage.getItem('heartstrings.camera')};
    });
    check('choosing one switches at once, and the old one is off', after.stopped && after.shown && after.now === 'Desk camera' && after.frames > 5 && after.frames < 30, `${after.frames} frames in half a second`);
    await p.shot('cameras-1-second');
    check('and is remembered', JSON.parse(after.stored).id === 'second', after.stored);
    await p.page.evaluate(() => window.heartstrings.camera.start());
    check('the next start asks for it', await p.page.evaluate(() => window.asked.at(-1)) === 'second');
    return p;
  },

  async mouse() {
    const p = await visit([], '?input=pointer');
    await p.start();
    const {mouse} = p.page, at = (x, y = 0.45) => [1280 * x, 720 * y];
    await mouse.move(...at(X[4] - 0.03));
    await p.page.waitForTimeout(150);
    await mouse.move(...at(X[4] + 0.03), {steps: 5});
    await p.page.waitForTimeout(150);
    let s = await p.state();
    check('the mouse plucks and chooses', s.order.join() === '4' && s.counts.pluck === 1, s.order.join(' '));
    check('without a camera the pulse is a simulated one, and says so', s.simulated && s.name === 'reading');
    await p.until(() => window.beats.length >= 2);
    await p.shot('mouse-0');
    check('it plucks the string', (await p.page.evaluate(() => window.beats)).every(b => b.string === 4));
    await mouse.move(...at(X[4] + 0.008));
    await p.page.waitForTimeout(250);
    s = await p.state();
    await mouse.down();
    await p.page.waitForTimeout(120);
    await mouse.move(...at(X[4] + 0.05), {steps: 8});
    check('the button pinches a string', (await p.state()).counts.grab === 1 && await p.page.evaluate(() => window.heartstrings.sequence.doubled.has(4)));
    await mouse.up();
    await p.page.waitForTimeout(150);
    check('and lets go of it, still chosen', (await p.state()).order.join() === '4');
    await p.page.keyboard.press('2');
    check('key 2 plucks and chooses A3', (await p.state()).order.join() === '4,1');
    return p;
  },

  async long() {
    const p = await visit([`--use-file-for-fake-video-capture=${video}`]);
    await p.start();
    await p.page.evaluate(() => { window.failed = 0; let last = null; setInterval(() => { const w = window.heartstrings.heart.pipe.last; if (w && w !== last) { last = w; window.failed += !w.gate.good; } }, 50); });
    await p.until(() => window.beats.length > 0);
    await p.page.waitForTimeout(75000);
    const {beats, failed} = await p.page.evaluate(() => ({beats: window.beats, failed: window.failed})), rates = beats.map(b => b.bpm);
    const at = beats.slice(1).map((b, i) => 60000 / (b.t - beats[i].t)), over = at.slice(4).map((_, i) => bpmOf(beats.slice(i, i + 6)));
    check('the beat rate stays within 72 ± 5 BPM', rates.every(v => Math.abs(v - 72) <= 5), `${Math.min(...rates).toFixed(1)} to ${Math.max(...rates).toFixed(1)} over ${beats.length} beats, ${failed} windows failed`);
    check('single beats, moved to the pulse, by no more than 15 %', at.every(v => v > 60 && v < 86) && Math.abs(bpmOf(beats) - 72) < 1.5, `${Math.min(...at).toFixed(1)} to ${Math.max(...at).toFixed(1)} from beat to beat, ${Math.min(...over).toFixed(1)} to ${Math.max(...over).toFixed(1)} over any five, ${bpmOf(beats).toFixed(1)} in all`);
    check('none is late', beats.every(b => b.late < 0), `sent ${Math.min(...beats.map(b => -b.late)).toFixed(0)} ms ahead or more`);
    return p;
  },

  async still() {
    const p = await visit([`--use-file-for-fake-video-capture=${resolve(arg('video', video))}`]);
    await p.start();
    await p.until(() => window.heartstrings.models.hands === 'ready' && window.heartstrings.counts.beat > 0);
    await p.page.waitForTimeout(18000);
    const {counts: c, bpm, perf, delegate} = await p.state();
    await p.shot('still');
    check('a person who does not play triggers nothing but their heart', ![c.pluck, c.sweep, c.palm, c.grab].some(Boolean) && c.beat > 8, `${c.beat} beats at ${bpm.toFixed(0)} BPM; hands ${perf.handMs.toFixed(0)} ms on the ${delegate}`);
    return p;
  },
};

for (const name of only) {
  console.log(`-- ${name}`);
  const p = await parts[name]();
  check('no errors in the console', !p.errors.length, p.errors.join(' | '));
  await p.lab.close();
}
console.log(`${checks.filter(Boolean).length} of ${checks.length} passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
