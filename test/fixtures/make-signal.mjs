// Generate the tier-1 signal fixtures: 30 fps RGB means of a forehead ROI with
// a known pulse. Deterministic (seeded PRNG); re-running rewrites the same
// files byte for byte, keeping any `expected` goldens (see make-golden.mjs).
//
// truth.reliable lists the [start, end] ms spans where the pulse is present.
// The dropout traces switch the pulse off in between, so the estimator and
// the beat detector lose it the way they would on a face.
//
// Usage: node test/fixtures/make-signal.mjs

import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'signal');
const FPS = 30;
const SECONDS = 20;
const DC = [150, 110, 90];                 // Skin RGB means, 0-255
const SIGNATURE = [0.33, 0.77, 0.53];      // Relative pulse amplitude per channel (de Haan 2013)
const PULSE = 0.005;                       // Green pulse amplitude, fraction of DC
const NOISE = 0.002;                       // Per-channel white noise sd, fraction of DC
const DRIFT = 0.03;                        // Linear luminance drift over the trace
const STEP = 0.015;                        // Luminance step at the rescan sample
const RESCAN_AT = 90;

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand) {
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
}

// Beat times (ms) from a rate function bpm(tSeconds), starting at phase offset
function beatsFromRate(bpm, offset, seconds = SECONDS) {
  const beats = [];
  let phase = offset, dt = 0.001;
  for (let t = 0; t < seconds + 2; t += dt) {
    const next = phase + bpm(t) / 60 * dt;
    if (Math.floor(next) > Math.floor(phase)) beats.push(Math.round((t + dt) * 1e6) / 1e3);
    phase = next;
  }
  return beats;
}

// Pulse wave: cos(2*pi*phase), where phase is linear between beats and
// integer at each beat, so the wave peaks exactly at the beat times
function pulseAt(tMs, beats) {
  let k = beats.findIndex(b => b > tMs);
  if (k <= 0) {
    const ibi = k === 0 ? beats[1] - beats[0] : beats.at(-1) - beats.at(-2);
    const ref = k === 0 ? beats[0] : beats.at(-1);
    return Math.cos(2 * Math.PI * (tMs - ref) / ibi);
  }
  return Math.cos(2 * Math.PI * (tMs - beats[k - 1]) / (beats[k] - beats[k - 1]));
}

function make(name, seed, beatsFn, {seconds = SECONDS, reliable = beatsFn ? [[0, seconds * 1000]] : [], description} = {}) {
  const rand = mulberry32(seed);
  const beats = beatsFn ? beatsFn(rand) : [];
  const on = tMs => reliable.some(([a, b]) => tMs >= a && tMs < b);
  const n = FPS * seconds;
  const t = [], rgb = [];
  for (let i = 0; i < n; i++) {
    const tMs = i * 1000 / FPS;
    const light = (1 + DRIFT * i / (n - 1)) * (i >= RESCAN_AT ? 1 + STEP : 1);
    const p = beats.length && on(tMs) ? pulseAt(tMs, beats) : 0;
    t.push(Math.round(tMs * 1000) / 1000);
    rgb.push(DC.map((dc, c) => {
      const v = dc * light * (1 + PULSE * SIGNATURE[c] / SIGNATURE[1] * p + NOISE * gaussian(rand));
      return Math.round(v * 1e4) / 1e4;
    }));
  }
  return {
    name, fps: FPS, seed,
    description: 'Forehead ROI RGB means; pulse 0.5 % of DC in G, noise 0.2 %, 3 % drift, rescan step at sample 90' +
      (description ? `; ${description}` : ''),
    t, rgb, rescan: [RESCAN_AT],
    truth: {beats: beats.filter(b => b <= seconds * 1000), reliable},
  };
}

const constant = (bpm, seconds) => rand => beatsFromRate(() => bpm, rand(), seconds);
const fixtures = [
  make('sine_055', 55, constant(55)),
  make('sine_072', 72, constant(72)),
  make('sine_100', 100, constant(100)),
  make('sine_150', 150, constant(150)),
  make('noise_only', 1, null),
  make('changing_rate', 2, rand => beatsFromRate(t => 72 + 24 * Math.min(t, SECONDS) / SECONDS, rand())),
  make('irregular_ibi', 3, rand => {
    const beats = [Math.round(rand() * 833)];
    while (beats.at(-1) < (SECONDS + 2) * 1000) beats.push(Math.round(beats.at(-1) + 60000 / 72 * (0.9 + 0.2 * rand())));
    return beats;
  }),
];

// Pulse on for spans of mean 8 s, off for spans of mean 5 s (exponential);
// the first span lasts at least `firstMs`, so the window fills
function alternating(rand, seconds, firstMs) {
  const spans = [];
  let t = 0;
  while (t < seconds * 1000) {
    const on = Math.max(Math.round(-Math.log(1 - rand()) * 8000), t ? 0 : firstMs);
    const off = Math.round(-Math.log(1 - rand()) * 5000);
    spans.push([t, Math.min(t + on, seconds * 1000)]);
    t += on + off;
  }
  return spans;
}
const dropoutRand = mulberry32(50);
fixtures.push(
  make('dropout_50', 50, rand => beatsFromRate(t => 72 + 4 * Math.sin(2 * Math.PI * t / 40), rand(), 120),
    {seconds: 120, reliable: alternating(dropoutRand, 120, 12000),
      description: 'pulse off for spans of mean 5 s between spans of mean 8 s, rate 72 ± 4 over 40 s'}),
  make('dropout_burst', 51, constant(72, 96),
    {seconds: 96, reliable: [[0, 15000], [27000, 42000], [54000, 69000], [81000, 96000]],
      description: 'pulse off for 12 s three times'}),
  make('step_72_96_dropout', 52, rand => beatsFromRate(t => t < 35 ? 72 : 96, rand(), 70),
    {seconds: 70, reliable: [[0, 30000], [40000, 70000]], description: 'rate steps 72 to 96 at 35 s, pulse off 30-40 s'}),
);

await mkdir(OUT, {recursive: true});
for (const f of fixtures) {
  const old = await readFile(join(OUT, `${f.name}.json`), 'utf8').then(JSON.parse, () => null);
  if (old?.expected) f.expected = old.expected;
  await writeFile(join(OUT, `${f.name}.json`), JSON.stringify(f) + '\n');
  console.log(`${f.name}: ${f.t.length} samples, ${f.truth.beats.length} beats`);
}
