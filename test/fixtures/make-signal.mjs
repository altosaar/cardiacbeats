// Generate the tier-1 signal fixtures: 30 fps RGB means of a forehead ROI with
// a known pulse. Deterministic (seeded PRNG); re-running rewrites the same
// files byte for byte, except that it drops `expected` (see make-golden.mjs).
//
// Usage: node test/fixtures/make-signal.mjs

import {writeFile, mkdir} from 'node:fs/promises';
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
function beatsFromRate(bpm, offset) {
  const beats = [];
  let phase = offset, dt = 0.001;
  for (let t = 0; t < SECONDS + 2; t += dt) {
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

function make(name, seed, beatsFn) {
  const rand = mulberry32(seed);
  const beats = beatsFn ? beatsFn(rand) : [];
  const n = FPS * SECONDS;
  const t = [], rgb = [];
  for (let i = 0; i < n; i++) {
    const tMs = i * 1000 / FPS;
    const light = (1 + DRIFT * i / (n - 1)) * (i >= RESCAN_AT ? 1 + STEP : 1);
    const p = beats.length ? pulseAt(tMs, beats) : 0;
    t.push(Math.round(tMs * 1000) / 1000);
    rgb.push(DC.map((dc, c) => {
      const v = dc * light * (1 + PULSE * SIGNATURE[c] / SIGNATURE[1] * p + NOISE * gaussian(rand));
      return Math.round(v * 1e4) / 1e4;
    }));
  }
  return {
    name, fps: FPS, seed,
    description: 'Forehead ROI RGB means; pulse 0.5 % of DC in G, noise 0.2 %, 3 % drift, rescan step at sample 90',
    t, rgb, rescan: [RESCAN_AT],
    truth: {beats: beats.filter(b => b <= SECONDS * 1000)},
  };
}

const constant = bpm => rand => beatsFromRate(() => bpm, rand());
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

await mkdir(OUT, {recursive: true});
for (const f of fixtures) {
  await writeFile(join(OUT, `${f.name}.json`), JSON.stringify(f) + '\n');
  console.log(`${f.name}: ${f.t.length} samples, ${f.truth.beats.length} beats`);
}
