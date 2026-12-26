// Hands for the tests: sequences of landmark frames on a 16:9 stage, 30
// frames a second, through the same units as the page's
import {handAt} from '../src/pointer.js';
import {STRINGS} from '../src/strings.js';

export const ASPECT = 16 / 9, PALM = 0.2, DT = 1000 / 30;
export const sx = i => STRINGS[i].x;
export const palms = n => n * PALM / ASPECT;        // palm widths as a part of the picture's width

// A repeatable source of chance, 0..1
export const seeded = (s = 7) => () => (s = (s * 16807) % 2147483647) / 2147483647;
export const gauss = random => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

// A hand as harp.js takes it, from one as the worker sends it. jitter:
// () => an offset in palm widths for every coordinate
export function stage({landmarks, worldLandmarks}, jitter = () => 0) {
  return {pts: landmarks.map(p => ({x: 1 - p.x + jitter() * PALM / ASPECT, y: p.y + jitter() * PALM, z: 0})),
    world: worldLandmarks.map(p => ({x: p.x + 0.3 * jitter() * 0.09, y: p.y + 0.3 * jitter() * 0.09, z: 0}))};
}
export const at = (x, y, pose = 'point') => handAt(x, y, ASPECT, {pose, palm: PALM});

// Runs frames through a harp. frames: each a list of hands (worker's form),
// from t0, dt apart. Returns every event with the frame time it came at
export function play(harp, frames, {t0 = 0, dt = DT, jitter} = {}) {
  const out = [];
  frames.forEach((hands, k) => {
    const t = t0 + k * dt;
    for (const e of harp.push({t, aspect: ASPECT, hands: hands.map(h => stage(h, jitter))})) out.push({...e, at: t});
  });
  return out;
}
// n + 1 frames from a to b, both included
export const line = (n, a, b, pose) => Array.from({length: n + 1}, (_, k) =>
  [at(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, pose)]);
export const still = (n, x, y, pose) => Array.from({length: n}, () => [at(x, y, pose)]);
export const nobody = n => Array.from({length: n}, () => []);
