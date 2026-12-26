// Synthetic blendshape traces: movements on a resting face, sampled at the
// camera's rate with noise. Seeded, so every run sees the same numbers.

export function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['jawOpen', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'mouthSmileLeft', 'mouthSmileRight', 'mouthPucker'];
const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * x);
const bump = (t, at, up, hold, down, lag = 0) => ease((t - at - lag) / up) * (1 - ease((t - at - lag - up - hold) / down));

// Each movement: what it moves, how far, and the companions it drags along (as seen on faces)
export const MOVES = {
  kick: {up: 120, hold: 120, down: 150, to: {jawOpen: 0.75, browInnerUp: 0.4, browOuterUpLeft: 0.35, browOuterUpRight: 0.35, mouthPucker: 0.15}},
  snare: {up: 150, hold: 180, down: 200, to: {browInnerUp: 0.85, browOuterUpLeft: 0.8, browOuterUpRight: 0.8, jawOpen: 0.08}},
  hat: {up: 90, hold: 50, down: 160, to: {eyeBlinkLeft: 0.66, eyeBlinkRight: 0.6, browInnerUp: 0.2, mouthSmileLeft: 0.12, mouthSmileRight: 0.12}},
  openhat: {up: 100, hold: 420, down: 160, to: {eyeBlinkLeft: 0.68, eyeBlinkRight: 0.16, mouthSmileLeft: 0.55, mouthSmileRight: 0.15}},
  clap: {up: 220, hold: 300, down: 250, to: {mouthSmileLeft: 0.85, mouthSmileRight: 0.8, eyeBlinkLeft: 0.35, eyeBlinkRight: 0.35, jawOpen: 0.1}},
  rim: {up: 160, hold: 150, down: 200, to: {mouthPucker: 0.85, jawOpen: 0.1}},
};

// moves: [{drum, at, scale = 1, to}] → [{t, sample}], from 0 to ms
export function trace(moves, {ms, fps = 30, noise = 0.03, rest = {}, seed = 1, jaw = null, yaw = () => 0} = {}) {
  const random = seeded(seed), out = [];
  for (let i = 0; i * 1000 / fps <= ms; i++) {
    const t = i * 1000 / fps, scores = {};
    for (const k of NAMES) {
      let v = rest[k] ?? 0.04;
      for (const m of moves) {
        const d = MOVES[m.drum], to = (m.to ?? d.to)[k];
        if (to) v += (1 - v) * to * (m.scale ?? 1) * bump(t, m.at, d.up / (m.speed ?? 1), d.hold, d.down);
      }
      if (k === 'jawOpen' && jaw) v = jaw(t);
      scores[k] = Math.min(1, Math.max(0, v + noise * (2 * random() - 1)));
    }
    out.push({t: 1000 + t, sample: {scores, yaw: yaw(t), faceHeight: 0.5}});
  }
  return out;
}
