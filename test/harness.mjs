// Run the page against a fixture in Chrome or Firefox, then assert the
// fixture's expectations and the metric budgets.
//
// Usage: node test/harness.mjs [--browser chrome|chromium|firefox]
//   [--fixture strong|weak|motion|appears_at_5s|noface|camera|tier1] [--flags detector=blaze,dsp=js]
//   [--seconds 60] [--warmup 10] [--budgets budgets/desktop.json|none]
//   [--ref <git ref>] [--baseline results/baseline.json] [--write-baseline] [--headed]
//   [--screenshot out.png]
//
// Tier-2 fixtures replace getUserMedia with the synthetic face stream, so the
// same run works in every browser and for every version of the page. The
// `camera` fixture instead feeds the .y4m export through Chrome's fake camera
// to cover the real getUserMedia path. `tier1` runs the signal fixture
// checks inside the browser and reports the output digest, which must
// match Node's. Writes results/<date>-<browser>-<fixture>-<flags>.json
// and exits non-zero on any failed assertion, budget or regression.

import {mkdtemp, mkdir, readFile, writeFile, rm, access, cp} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium, firefox} from 'playwright';
import {serve} from './serve.mjs';
import {assessTier2} from './tier2.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const WINDOW_S = 6;
const REGRESSION_METRICS = ['frame_task_ms', 'detect_ms', 'dsp_ms'];
const REGRESSION_LIMIT = 1.2;

function parseArgs() {
  const opts = {browser: 'chrome', fixture: 'strong', flags: '', seconds: 60, warmup: 10,
    budgets: 'budgets/desktop.json', ref: null, baseline: null, writeBaseline: false, headed: false, bpm: 72,
    screenshot: null};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase());
    if (key === 'headed' || key === 'writeBaseline') opts[key] = true;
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

// Runs in the page before any page script: record engine events and, for
// tier-2 fixtures, serve the synthetic face from getUserMedia
function initScript({variant, bpm}) {
  window.__events = [];
  const keep = (key, value) => (Array.isArray(value) && value.length > 16) || ArrayBuffer.isView(value) ? undefined : value;
  (function attach() {
    if (!window.hr) return setTimeout(attach, 20);
    for (const type of ['bpm', 'beat', 'face']) {
      window.hr.addEventListener(type, e => window.__events.push({type, detail: JSON.parse(JSON.stringify(e.detail, keep))}));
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
  const tier2 = !['camera', 'tier1'].includes(opts.fixture);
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
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text());
      if (process.env.DEBUG) console.log('[page]', m.text());
    });
    page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`${r.status()} ${r.url()}`); });

    const query = new URLSearchParams(opts.flags ? opts.flags.split(',').map(kv => kv.split('=')) : []);
    query.set('record', '1');
    await page.goto(`http://localhost:${server.address().port}/?${query}`);
    if (opts.fixture === 'tier1') {
      const {results, digest} = await page.evaluate(async () => {
        const {runTier1, loadSignalFixtures} = await import('/test/tier1.js');
        return runTier1(await loadSignalFixtures());
      });
      return {browser: opts.browser, version: browser.version(), commit, fixture: 'tier1', flags: opts.flags,
        date: new Date().toISOString(), digest, snapshot: {}, heap: {}, assertions: results, counts: {}, errors};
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
    if (cdp) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', {interval: 200});
      await cdp.send('Profiler.start');
    }
    const startup = await page.evaluate(() => {
      const s = window.hr.metrics();
      window.hr.resetMetrics();
      return Object.fromEntries(['t_first_frame_s', 't_face_s', 't_first_bpm_s'].map(k => [k, s[k]]).filter(([, v]) => v));
    });
    await page.waitForTimeout(opts.seconds * 1000);
    const cpu = cdp ? summarizeProfile((await cdp.send('Profiler.stop')).profile) : null;
    const heapAfter = await heap();
    if (opts.screenshot) await page.screenshot({path: resolve(opts.screenshot), fullPage: true});
    const data = await page.evaluate(() => ({
      snapshot: window.hr.metrics(),
      events: window.__events,
      truth: window.__fixture && {
        bpm: window.__fixture.truth.bpm,
        skinPolygon: window.__fixture.truth.skinPolygon,
        motionPx: window.__fixture.truth.motionPx,
        t0: window.__fixture.truth.frameTime(0),
        appearsAt: window.__fixture.truth.appearsAt(),
        beats: window.__fixture.truth.beatTimes(),
      },
      userAgent: navigator.userAgent,
      isolated: window.crossOriginIsolated,
    }));
    const snapshot = {...data.snapshot, ...startup};
    const budgets = opts.budgets === 'none' ? {} : JSON.parse(await readFile(resolve(REPO, opts.budgets), 'utf8'));
    const assertions = tier2
      ? assessTier2({variant: opts.fixture, truth: data.truth, events: data.events, windowS: WINDOW_S, snapshot, budgets})
      : [];
    const growth = (a, b) => a === null || b === null ? null : (b - a) / opts.seconds * 600;
    const heapResult = {before: heapBefore, after: heapAfter,
      jsGrowthMbPer10Min: growth(heapBefore.jsMb, heapAfter.jsMb), wasmGrowthMbPer10Min: growth(heapBefore.wasmMb, heapAfter.wasmMb)};
    for (const [name, g] of [['js', heapResult.jsGrowthMbPer10Min], ['wasm', heapResult.wasmGrowthMbPer10Min]]) {
      if (g !== null && opts.budgets !== 'none') assertions.push({name: `${name} heap growth ≤ 1 MB / 10 min`, pass: g <= 1, value: +g.toFixed(2)});
    }
    if (opts.baseline) {
      const base = JSON.parse(await readFile(resolve(REPO, opts.baseline), 'utf8'))[opts.browser] || {};
      for (const m of REGRESSION_METRICS) {
        if (base[m] === undefined || !snapshot[m]) continue;
        assertions.push({name: `${m}.p95 ≤ ${REGRESSION_LIMIT} × baseline ${base[m].toFixed(3)}`,
          pass: snapshot[m].p95 <= base[m] * REGRESSION_LIMIT, value: +snapshot[m].p95.toFixed(3)});
      }
    }
    return {
      browser: opts.browser, version: browser.version(), userAgent: data.userAgent, crossOriginIsolated: data.isolated,
      commit, ref: opts.ref, fixture: opts.fixture, flags: opts.flags, seconds: opts.seconds, warmup: opts.warmup,
      date: new Date().toISOString(), snapshot, heap: heapResult, cpu, assertions,
      counts: Object.fromEntries(['bpm', 'beat', 'face'].map(t => [t, data.events.filter(e => e.type === t).length])),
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
  console.log(`\n=== ${r.browser} ${r.version} · ${r.fixture} · ${r.flags || 'default flags'} · ${r.commit} · ${r.seconds} s` +
    `${r.crossOriginIsolated ? '' : ' · NOT cross-origin isolated'} ===`);
  console.log(`${'metric'.padEnd(22)}${'p50'.padStart(9)}${'p95'.padStart(9)}${'max'.padStart(9)}${'value'.padStart(9)}`);
  for (const [name, s] of Object.entries(r.snapshot)) {
    console.log(name.padEnd(22) + f(s.p50) + f(s.p95) + f(s.max) + f(s.value));
  }
  const {jsGrowthMbPer10Min: js, wasmGrowthMbPer10Min: wasm} = r.heap;
  if (r.digest) console.log(`output digest ${r.digest}`);
  else console.log(`heap growth per 10 min: js ${js === null ? 'n/a' : js.toFixed(2) + ' MB'}, wasm ${wasm === null ? 'n/a' : wasm.toFixed(2) + ' MB'}`);
  console.log(`events: ${JSON.stringify(r.counts)}`);
  if (r.cpu) console.log(`main thread busy ${r.cpu.busyPct} %; top: ${r.cpu.top.slice(0, 4).map(t => `${t.name} ${t.pct} %`).join(', ')}`);
  for (const a of r.assertions) console.log(`${a.pass ? 'PASS' : 'FAIL'}  ${a.name}  (${a.value})`);
  if (r.errors.length) console.log('page errors:', r.errors.slice(0, 5));
}

const opts = parseArgs();
const result = await run(opts);
print(result);
const slug = (opts.flags || 'default').replace(/[^\w=.-]+/g, '_');
await mkdir(join(REPO, 'results'), {recursive: true});
const out = join(REPO, 'results', `${result.date.slice(0, 10)}-${opts.browser}-${opts.fixture}-${slug}${opts.ref ? '-' + opts.ref.replace(/\W+/g, '_') : ''}.json`);
await writeFile(out, JSON.stringify(result, null, 2) + '\n');
console.log(`wrote ${out}`);
if (opts.writeBaseline) {
  const path = join(REPO, 'results', 'baseline.json');
  const base = JSON.parse(await readFile(path, 'utf8').catch(() => '{}'));
  base[opts.browser] = Object.fromEntries(REGRESSION_METRICS.filter(m => result.snapshot[m]).map(m => [m, result.snapshot[m].p95]));
  base[opts.browser].commit = result.commit;
  await writeFile(path, JSON.stringify(base, null, 2) + '\n');
  console.log(`updated ${path}`);
}
const failed = result.assertions.filter(a => !a.pass).length + (result.errors.length ? 1 : 0);
process.exit(failed ? 1 : 0);
