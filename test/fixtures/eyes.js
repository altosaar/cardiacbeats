// Tier-1 eye traces for the blink detector (A16): each eye's openness per
// frame, with the true blinks. Generated here, deterministically (seeded
// PRNG), so Node and the page replay the same numbers.
//
// A blink closes in 80-100 ms to 5-20 % of the open value, stays closed
// 30-150 ms and reopens in 150-250 ms (Soukupová & Čech 2016 and the
// blink literature). Openness is EAR (open about 0.3) unless noted.

export const EYE_TRACES = ['eyes_steady', 'eyes_look_down', 'eyes_winks', 'eyes_glasses', 'eyes_15hz', 'eyes_face_lost', 'shape_steady',
  'shape_winks_squint'];

const SECONDS = 60;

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

// Smooth 0 → 1 over [0, 1]
const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * x);

// Openness fraction of one blink at time t
function blinkShape(b, t) {
  const {t0, closeMs, holdMs, openMs, depth} = b;
  if (t < t0 || t > t0 + closeMs + holdMs + openMs) return 1;
  if (t < t0 + closeMs) return 1 - (1 - depth) * ease((t - t0) / closeMs);
  if (t < t0 + closeMs + holdMs) return depth;
  return depth + (1 - depth) * ease((t - t0 - closeMs - holdMs) / openMs);
}

// Openness fraction of one look down (both eyes narrow slowly)
function lookShape(l, t) {
  const {t0, downMs, holdMs, level} = l;
  if (t < t0 || t > t0 + 2 * downMs + holdMs) return 1;
  if (t < t0 + downMs) return 1 - (1 - level) * ease((t - t0) / downMs);
  if (t < t0 + downMs + holdMs) return level;
  return level + (1 - level) * ease((t - t0 - downMs - holdMs) / downMs);
}

// name → {fps, open (value per eye), noise (sd), score (blendshape space),
// blinks: every n s, eyes pattern, looks, gaps}
const SPECS = {
  eyes_steady: {seed: 11},
  eyes_look_down: {seed: 12, looks: true},
  eyes_winks: {seed: 13, eyes: ['left', 'right', 'both']},
  eyes_glasses: {seed: 14, open: [0.22, 0.24], noise: 0.015},
  eyes_15hz: {seed: 15, fps: 15},
  eyes_face_lost: {seed: 16, gaps: [[14000, 15000], [29500, 31000], [45000, 45400]]},
  shape_steady: {seed: 17, score: true},
  // Winks as most people make them: the other eye narrows along, half as far
  shape_winks_squint: {seed: 18, score: true, eyes: ['left', 'right', 'both'], squint: 0.5},
};

export function eyeTrace(name) {
  const s = SPECS[name];
  if (!s) throw new Error(`Unknown eye trace ${name}`);
  const {seed, fps = 30, open = [0.3, 0.29], noise = 0.006, eyes = ['both'], looks = false, gaps = [], score = false, squint = 0} = s;
  const rand = mulberry32(seed);
  const period = 1000 / fps;
  const blinks = [], lookDowns = [];
  // A look down every 10 s, with a blink from the narrowed eye in the middle of the second
  if (looks) {
    for (let t0 = 4000, k = 0; t0 < SECONDS * 1000 - 3000; t0 += 10000, k++) {
      const l = {t0, downMs: 400 + 300 * rand(), holdMs: 1500 + 1000 * rand(), level: 0.5 + 0.15 * rand()};
      lookDowns.push(l);
      if (k === 1) blinks.push({t0: t0 + l.downMs + 500, eyes: 'both', closeMs: 90, holdMs: 60, openMs: 180, depth: 0.1});
    }
  }
  let k = 0;
  for (let t0 = 1500 + 1000 * rand(); t0 < SECONDS * 1000 - 1000; t0 += 2500 + 2500 * rand()) {
    if (lookDowns.some(l => t0 > l.t0 - 600 && t0 < l.t0 + 2 * l.downMs + l.holdMs + 300)) continue;
    if (gaps.some(([a, b]) => t0 > a - 600 && t0 < b + 300)) continue;
    blinks.push({t0, eyes: eyes[k++ % eyes.length], closeMs: 80 + 20 * rand(), holdMs: 30 + 120 * rand(),
      openMs: 150 + 100 * rand(), depth: 0.05 + 0.15 * rand()});
  }
  blinks.sort((a, b) => a.t0 - b.t0);
  const t = [], samples = [];
  for (let i = 0; i * period < SECONDS * 1000; i++) {
    const ti = 1000 + i * period + (rand() - 0.5) * 4;
    t.push(ti);
    const rel = ti - 1000;
    if (gaps.some(([a, b]) => rel >= a && rel < b)) {
      samples.push(null);
      continue;
    }
    const look = lookDowns.reduce((f, l) => f * lookShape(l, rel), 1);
    const sample = {};
    ['left', 'right'].forEach((side, j) => {
      let f = look;
      for (const b of blinks) {
        const shape = blinkShape(b, rel);
        f = Math.min(f, look * (b.eyes === 'both' || b.eyes === side ? shape : 1 - squint * (1 - shape)));
      }
      if (score) {
        // Blendshape: eyeBlink about 0.1 open, 0.85 closed; openness is 1 - score
        const sc = 0.1 + 0.75 * (1 - f) + 0.03 * gaussian(rand);
        sample[side] = 1 - Math.min(1, Math.max(0, sc));
      } else {
        sample[side] = Math.max(0.01, open[j] * f + noise * gaussian(rand));
      }
    });
    samples.push(sample);
  }
  const at = ms => ms + 1000;
  return {
    name, fps, t, samples,
    truth: {
      blinks: blinks.map(b => ({eyes: b.eyes, t0: at(b.t0), tOpen: at(b.t0 + b.closeMs + b.holdMs), durationMs: b.closeMs + b.holdMs + b.openMs})),
      lookDowns: lookDowns.map(l => ({t0: at(l.t0), t1: at(l.t0 + 2 * l.downMs + l.holdMs)})),
      gaps: gaps.map(([a, b]) => [at(a), at(b)]),
    },
  };
}
