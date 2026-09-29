// Run the page against a fixture in Chrome or Firefox, then assert the
// fixture's expectations and the metric budgets.
//
// Usage: node test/harness.mjs [--browser chrome|chromium|firefox]
//   [--fixture strong|weak|motion|appears_at_5s|noface|flicker|blink|camera|tier1|selftest] [--flags clock=kalman]
//   [--seconds 60] [--warmup 10] [--budgets budgets/desktop.json|none]
//   [--ref <git ref>] [--baseline results/baseline.json] [--write-baseline] [--headed]
//   [--screenshot out.png] [--events out.json] [--no-profile]
//
// Tier-2 fixtures replace getUserMedia with the synthetic face stream, so the
// same run works in every browser and for every version of the page. The
// `camera` fixture instead feeds the .y4m export through Chrome's fake camera
// to cover the real getUserMedia path. `tier1` runs the signal fixture
// checks inside the browser and compares every output with Node's
// (engines differ in the last bits of Math.cos and friends, so to 1e-9
// relative, not byte for byte). `selftest` runs the page's SELFTEST (?selftest=1) and
// reports its results. Writes results/<date>-<browser>-<fixture>-<flags>.json
// and exits non-zero on any failed assertion, budget or regression.

import {mkdtemp, mkdir, readFile, writeFile, rm, access, cp} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir, platform, arch, cpus} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium, firefox} from 'playwright';
import {serve} from './serve.mjs';
import {assessTier2, alignedGrid} from './tier2.js';
import {SKIN_POLYGON} from './fixtures/synthetic-face.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const WINDOW_S = 6;
const REGRESSION_METRICS = ['frame_task_ms', 'detect_ms', 'dsp_ms'];
const REGRESSION_LIMIT = 1.2;
const MACHINE = `${platform()}-${arch()} ${cpus()[0]?.model.trim()}`;

function parseArgs() {
  const opts = {browser: 'chrome', fixture: 'strong', flags: '', seconds: 60, warmup: 10,
    budgets: 'budgets/desktop.json', ref: null, baseline: null, writeBaseline: false, headed: false, bpm: 72,
    screenshot: null, events: null, noProfile: false};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase());
    if (key === 'headed' || key === 'writeBaseline' || key === 'noProfile') opts[key] = true;
    else opts[key] = typeof opts[key] === 'number' ? Number(argv[++i]) : argv[++i];
  }
  return opts;
}

function git(args, cwd = REPO) {
  return execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
}

async function launch(opts, y4m) {
  const headless = !opts.headed;
  if (opts.browser === 'firefox') {
    return firefox.launch({headless, firefoxUserPrefs: {
      'media.navigator.streams.fake': true,
      'media.navigator.permission.disabled': true,
      'media.autoplay.default': 0,
    }});
  }
  const args = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--enable-precise-memory-info',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
  ];
  if (y4m) args.push(`--use-file-for-fake-video-capture=${y4m}`);
  return chromium.launch({headless, args, ...(opts.browser === 'chrome' ? {channel: 'chrome'} : {})});
}

// Runs in the page before any page script: stream engine events to the
// harness (so recording them does not grow the page's heap) and, for
// tier-2 fixtures, serve the synthetic face from getUserMedia
function initScript({variant, bpm}) {
  const keep = (key, value) => (Array.isArray(value) && value.length > 16) || ArrayBuffer.isView(value) ? undefined : value;
  (function attach() {
    if (!window.hr) return setTimeout(attach, 20);
    for (const type of ['bpm', 'beat', 'face', 'tick', 'eyes', 'blink']) {
      window.hr.addEventListener(type, e => window.__record(type, JSON.stringify(e.detail, keep)));
    }
  })();
  if (variant) {
    navigator.mediaDevices.getUserMedia = async () => {
      const {syntheticFace} = await import('/test/fixtures/synthetic-face.js');
      window.__fixture = await syntheticFace({variant, bpm});
      return window.__fixture.stream;
    };
  }
}

// Self time by function from a CDP CPU profile: busy share and the top 10
function summarizeProfile(profile) {
  const nodes = new Map(profile.nodes.map(n => [n.id, n.callFrame]));
  const self = new Map();
  let total = 0;
  profile.samples.forEach((id, i) => {
    const {functionName, url, lineNumber} = nodes.get(id);
    const key = `${functionName || '(anonymous)'} ${url.split('/').pop()}:${lineNumber + 1}`.trim();
    const ms = (profile.timeDeltas[i] || 0) / 1000;
    self.set(key, (self.get(key) || 0) + ms);
    total += ms;
  });
  const idle = [...self].filter(([k]) => k.startsWith('(idle)') || k.startsWith('(program)')).reduce((a, [, ms]) => a + ms, 0);
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([name, ms]) => ({name, pct: +(100 * ms / total).toFixed(1)}));
  return {busyPct: +(100 * (1 - idle / total)).toFixed(1), top};
}

async function run(opts) {
  let root = REPO, worktree = null;
  if (opts.ref) {
    worktree = await mkdtemp(join(tmpdir(), 'cardiacbeats-ref-'));
    git(['worktree', 'add', '--detach', worktree, opts.ref]);
    // Measure old code against today's fixtures
    await cp(join(REPO, 'test', 'fixtures'), join(worktree, 'test', 'fixtures'), {recursive: true});
    root = worktree;
  }
  const commit = git(['rev-parse', '--short', 'HEAD'], root) + (opts.ref ? '' : git(['status', '--porcelain']) ? '+dirty' : '');
  const tier2 = !['camera', 'tier1', 'selftest'].includes(opts.fixture);
  const camera = opts.fixture === 'camera';
  let y4m = null;
  if (opts.fixture === 'camera') {
    y4m = resolve(REPO, 'test', 'fixtures', 'video', 'strong.y4m');
    await access(y4m).catch(() => { throw new Error(`${y4m} missing: run node test/make-y4m.mjs`); });
  }
  const server = await serve(root);
  const browser = await launch(opts, y4m);
  try {
    const context = await browser.newContext(opts.browser === 'firefox' ? {} : {permissions: ['camera']});
    await context.addInitScript(initScript, {variant: tier2 ? opts.fixture : null, bpm: opts.bpm});
    const page = await context.newPage();
    const events = [];
    await page.exposeFunction('__record', (type, detail) => { events.push({type, detail: JSON.parse(detail)}); });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => {
      // MediaPipe's wasm logs its INFO lines to stderr, which lands in console.error
      if (m.type() === 'error' && !/^(Failed to load resource|INFO: )/.test(m.text())) errors.push(m.text());
      if (process.env.DEBUG) console.log('[page]', m.text());
    });
    // The page looks for .git/HEAD to show the commit; a --ref checkout has no .git directory
    page.on('response', r => { if (process.env.DEBUG && r.status() >= 400) console.log('[http]', r.status(), r.url()); });
    page.on('response', r => { if (r.status() >= 400 && !/\/(favicon\.ico|\.git\/.*)$/.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });

    const query = new URLSearchParams(opts.flags ? opts.flags.split(',').map(kv => kv.split('=')) : []);
    query.set('record', '1');
    if (opts.fixture === 'selftest') query.set('selftest', '1');
    await page.goto(`http://localhost:${server.address().port}/?${query}`);
    if (opts.fixture === 'tier1') {
      const {results, digest, values} = await page.evaluate(async () => {
        const {runTier1, loadSignalFixtures} = await import('/test/tier1.js');
        return runTier1(await loadSignalFixtures());
      });
      // Node runs the same checkout the browser loaded
      const {runTier1} = await import(pathToFileURL(join(root, 'test', 'tier1.js')));
      const {loadFixtures} = await import(pathToFileURL(join(root, 'test', 'tier1.mjs')));
      const node = runTier1(await loadFixtures()).values;
      const rel = values.length === node.length
        ? Math.max(...node.map((v, i) => Math.abs(values[i] - v) / Math.max(Math.abs(v), 1e-300)))
        : Infinity;
      results.push({name: 'outputs match Node within 1e-9 (relative)', pass: rel <= 1e-9, value: `max ${rel.toExponential(2)} over ${values.length}`});
      return {browser: opts.browser, version: browser.version(), commit, fixture: 'tier1', flags: opts.flags,
        date: new Date().toISOString(), digest, snapshot: {}, heap: {}, assertions: results, counts: {}, errors};
    }
    if (opts.fixture === 'selftest') {
      await page.waitForFunction(() => window.selfTestResult, null, {timeout: 120000});
      const {results, metrics} = await page.evaluate(() => window.selfTestResult);
      // --budgets none: correctness only (the page checks its own budgets)
      const assertions = opts.budgets === 'none' ? results.filter(r => !r.name.startsWith('tier 2 budget')) : results;
      return {browser: opts.browser, version: browser.version(), commit, fixture: 'selftest', flags: opts.flags,
        date: new Date().toISOString(), snapshot: metrics, heap: {}, assertions, counts: {}, errors};
    }
    const start = await page.$('#start');
    if (start) await start.click();
    await page.waitForFunction(() => window.hr?.metrics?.().camera_hz, null, {timeout: 60000});
    await page.waitForTimeout(opts.warmup * 1000);

    const chrome = opts.browser !== 'firefox';
    const cdp = chrome ? await context.newCDPSession(page) : null;
    const heap = async () => {
      if (cdp) await cdp.send('HeapProfiler.collectGarbage');
      const js = cdp ? (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576 : null;
      const wasm = await page.evaluate(() => {
        if (!window.cv?._malloc) return null;
        const top = cv._malloc(4 << 20);
        cv._free(top);
        return top / 1048576;
      });
      return {jsMb: js, wasmMb: wasm};
    };
    const heapBefore = await heap();
    if (cdp && !opts.noProfile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', {interval: 1000});
      await cdp.send('Profiler.start');
    }
    const startup = await page.evaluate(() => {
      const s = window.hr.metrics();
      window.hr.resetMetrics();
      return Object.fromEntries(['t_first_frame_s', 't_face_s', 't_first_bpm_s'].map(k => [k, s[k]]).filter(([, v]) => v));
    });
    await page.waitForTimeout(opts.seconds * 1000);
    // Metrics first: stopping the profiler and the forced GC below stall the page
    const snapshotAtEnd = await page.evaluate(() => window.hr.metrics());
    const cpu = cdp && !opts.noProfile ? summarizeProfile((await cdp.send('Profiler.stop')).profile) : null;
    const heapAfter = await heap();
    if (opts.screenshot) await page.screenshot({path: resolve(opts.screenshot), fullPage: true});
    const data = await page.evaluate(() => ({
      truth: window.__fixture && {
        bpm: window.__fixture.truth.bpm,
        skinPolygon: window.__fixture.truth.skinPolygon,
        motionPx: window.__fixture.truth.motionPx,
        t0: window.__fixture.truth.frameTime(0),
        appearsAt: window.__fixture.truth.appearsAt(),
        beats: window.__fixture.truth.beatTimes(),
        blinks: window.__fixture.truth.blinks(),
      },
      userAgent: navigator.userAgent,
      isolated: window.crossOriginIsolated,
      now: performance.now(),
    }));
    data.events = events;
    if (opts.events) await writeFile(resolve(opts.events), JSON.stringify({truth: data.truth, events}));
    const snapshot = {...snapshotAtEnd, ...startup};
    // Cold start from navigation (performance.now() origin), comparable
    // across engines that start their clocks at different points
    const first = type => data.events.find(e => e.type === type && (type !== 'face' || e.detail.found))?.detail;
    const fromLoad = {faceS: first('face')?.tCapture / 1000, bpmS: first('bpm')?.tEmit / 1000};
    const budgets = opts.budgets === 'none' ? {} : JSON.parse(await readFile(resolve(REPO, opts.budgets), 'utf8'));
    if (camera) {
      // The fake camera loops strong.y4m: 72 BPM, no motion, start unknown
      const peaks = data.events.filter(e => e.type === 'beat').map(e => e.detail.tPeak);
      data.truth = {bpm: opts.bpm, skinPolygon: SKIN_POLYGON, motionPx: 0, t0: 0, appearsAt: null,
        beats: alignedGrid(peaks, opts.bpm, 0, data.now)};
    }
    const clock = query.get('clock') || 'raw';
    const blink = {1: 'ear', ear: 'ear', shape: 'shape'}[query.get('blink')] || false;
    const assertions = tier2 || camera
      ? assessTier2({variant: camera ? 'strong' : opts.fixture, truth: data.truth, events: data.events, windowS: WINDOW_S,
        snapshot, budgets, clock, blink, tEnd: data.now})
      : [];
    const growth = (a, b) => a === null || b === null ? null : (b - a) / opts.seconds * 600;
    const heapResult = {before: heapBefore, after: heapAfter,
      jsGrowthMbPer10Min: growth(heapBefore.jsMb, heapAfter.jsMb), wasmGrowthMbPer10Min: growth(heapBefore.wasmMb, heapAfter.wasmMb)};
    // Start-up (JIT code, caches) dominates short runs, so the budget is
    // only asserted over at least 5 minutes; shorter runs just report it
    for (const [name, g] of [['js', heapResult.jsGrowthMbPer10Min], ['wasm', heapResult.wasmGrowthMbPer10Min]]) {
      if (g !== null && opts.budgets !== 'none' && opts.seconds >= 300) assertions.push({name: `${name} heap growth ≤ 1 MB / 10 min`, pass: g <= 1, value: +g.toFixed(2)});
    }
    if (opts.baseline) {
      let base = JSON.parse(await readFile(resolve(REPO, opts.baseline), 'utf8'))[opts.browser] || {};
      // Timings from another machine say nothing about a regression here
      if (base.machine !== MACHINE) {
        console.log(`baseline for ${opts.browser} was recorded on ${base.machine || 'nothing'}, not ${MACHINE}; regression check skipped`);
        base = {};
      }
      for (const m of REGRESSION_METRICS) {
        if (base[m] === undefined || !snapshot[m]) continue;
        assertions.push({name: `${m}.p95 ≤ ${REGRESSION_LIMIT} × baseline ${base[m].toFixed(3)}`,
          pass: snapshot[m].p95 <= base[m] * REGRESSION_LIMIT, value: +snapshot[m].p95.toFixed(3)});
      }
    }
    return {
      browser: opts.browser, version: browser.version(), userAgent: data.userAgent, crossOriginIsolated: data.isolated,
      commit, ref: opts.ref, fixture: opts.fixture, flags: opts.flags, seconds: opts.seconds, warmup: opts.warmup,
      date: new Date().toISOString(), snapshot, fromLoad, heap: heapResult, cpu, assertions,
      counts: Object.fromEntries(['bpm', 'beat', 'face', 'tick', 'eyes', 'blink'].map(t => [t, data.events.filter(e => e.type === t).length])),
      errors,
    };
  } finally {
    await browser.close();
    server.close();
    if (worktree) {
      git(['worktree', 'remove', '--force', worktree]);
      await rm(worktree, {recursive: true, force: true});
    }
  }
}

function print(r) {
  const f = (v, d = 2) => v === undefined || v === null ? '' : Number(v).toFixed(d).padStart(9);
  console.log(`\n=== ${r.browser} ${r.version} · ${r.fixture} · ${r.flags || 'default flags'} · ${r.commit}` +
    `${r.seconds ? ` · ${r.seconds} s` : ''}${r.crossOriginIsolated === false ? ' · NOT cross-origin isolated' : ''} ===`);
  console.log(`${'metric'.padEnd(22)}${'p50'.padStart(9)}${'p95'.padStart(9)}${'max'.padStart(9)}${'value'.padStart(9)}`);
  for (const [name, s] of Object.entries(r.snapshot)) {
    console.log(name.padEnd(22) + f(s.p50) + f(s.p95) + f(s.max) + f(s.value));
  }
  const {jsGrowthMbPer10Min: js = null, wasmGrowthMbPer10Min: wasm = null} = r.heap;
  if (r.digest) console.log(`output digest ${r.digest}`);
  else if (r.fixture !== 'selftest') console.log(`heap growth per 10 min: js ${js === null ? 'n/a' : js.toFixed(2) + ' MB'}, wasm ${wasm === null ? 'n/a' : wasm.toFixed(2) + ' MB'}`);
  console.log(`events: ${JSON.stringify(r.counts)}`);
  if (r.fromLoad) console.log(`from page load: first face ${r.fromLoad.faceS?.toFixed(2)} s, first bpm ${r.fromLoad.bpmS?.toFixed(2)} s`);
  if (r.cpu) console.log(`main thread busy ${r.cpu.busyPct} %; top: ${r.cpu.top.slice(0, 4).map(t => `${t.name} ${t.pct} %`).join(', ')}`);
  for (const a of r.assertions) console.log(`${a.pass ? 'PASS' : a.known ? 'KNOWN' : 'FAIL'}  ${a.name}  (${a.value})`);
  if (r.errors.length) console.log('page errors:', r.errors.slice(0, 5));
}

const opts = parseArgs();
const result = await run(opts);
print(result);
const slug = (opts.flags || 'default').replace(/[^\w=.-]+/g, '_');
await mkdir(join(REPO, 'results'), {recursive: true});
const duration = ['strong', 'camera'].includes(opts.fixture) && opts.seconds !== 60 ? `-${opts.seconds}s` : '';
const out = join(REPO, 'results', `${result.date.slice(0, 10)}-${opts.browser}-${opts.fixture}-${slug}${opts.ref ? '-' + opts.ref.replace(/\W+/g, '_') : ''}${duration}.json`);
await writeFile(out, JSON.stringify(result, null, 2) + '\n');
console.log(`wrote ${out}`);
if (opts.writeBaseline) {
  const path = join(REPO, 'results', 'baseline.json');
  const base = JSON.parse(await readFile(path, 'utf8').catch(() => '{}'));
  base[opts.browser] = Object.fromEntries(REGRESSION_METRICS.filter(m => result.snapshot[m]).map(m => [m, result.snapshot[m].p95]));
  base[opts.browser].commit = result.commit;
  base[opts.browser].machine = MACHINE;
  await writeFile(path, JSON.stringify(base, null, 2) + '\n');
  console.log(`updated ${path}`);
}
const failed = result.assertions.filter(a => !a.pass && !a.known).length + (result.errors.length ? 1 : 0);
process.exit(failed ? 1 : 0);
