// A hand made up from the pointer, as the hand worker would send one: the
// index fingertip is at the pointer, the other fingers are folded, and the
// button brings the thumb to it. The picture is 4 palm widths high.
//
// SPDX-License-Identifier: GPL-3.0-only

const PALM = 0.25;               // of the picture's height
const [W, H] = [1600, 1000];

// 21 points relative to the index fingertip, in palm lengths (wrist to
// middle knuckle), y down, for a hand held up with the index finger out
const POINTING = [[0.1, 1.9], [-0.25, 1.7], [-0.42, 1.45], [-0.3, 1.25], [-0.02, 1.2],
  [-0.1, 0.95], [-0.06, 0.55], [-0.03, 0.25], [0, 0],
  [0.12, 0.92], [0.12, 0.7], [0.12, 0.95], [0.12, 1.15],
  [0.32, 0.97], [0.32, 0.78], [0.32, 1], [0.32, 1.18],
  [0.5, 1.07], [0.5, 0.92], [0.5, 1.1], [0.5, 1.22]];
const PINCHING = {2: [-0.4, 1.2], 3: [-0.28, 0.6], 4: [-0.06, 0.05], 6: [0.05, 0.6], 7: [0.04, 0.3]};
const OPEN = [[0.1, 1.9], [-0.25, 1.7], [-0.5, 1.4], [-0.75, 1.15], [-0.95, 0.95],
  [-0.2, 0.95], [-0.25, 0.55], [-0.28, 0.25], [-0.3, 0],
  [0.05, 0.9], [0.05, 0.45], [0.05, 0.12], [0.05, -0.1],
  [0.28, 0.95], [0.33, 0.55], [0.35, 0.25], [0.37, 0.03],
  [0.5, 1.05], [0.6, 0.75], [0.65, 0.52], [0.7, 0.32]];

// Landmarks of a hand with its index fingertip at (x, y) of the mirrored
// picture, 0..1. pose: 'point', 'pinch' or 'open'; palm in picture heights
export function handAt(x, y, aspect, {pose = 'point', palm = PALM} = {}) {
  const points = pose === 'open' ? OPEN.map(([a, b]) => [a - OPEN[8][0], b]) : POINTING.map((p, i) => pose === 'pinch' && PINCHING[i] || p);
  return {landmarks: points.map(([a, b]) => ({x: 1 - (x + a * palm / aspect), y: y + b * palm, z: 0})),
    worldLandmarks: points.map(([a, b]) => ({x: -a * 0.09, y: b * 0.09, z: 0}))};
}

// The message for hands at t on a stage of this aspect
export const message = (t, aspect, hands) => ({type: 'hands', t, width: aspect * H, height: H,
  landmarks: hands.map(h => h.landmarks), worldLandmarks: hands.map(h => h.worldLandmarks), ms: 0});

const TICK_MS = 33;              // a still pointer is a still hand, not a lost one

// Sends messages as the pointer moves over el. aspect: () => its width / height
export function pointerInput(el, aspect, onMessage) {
  let at = null, down = false, last = -Infinity;
  const say = () => {
    const t = performance.now();
    if (t <= last) return;
    last = t;
    onMessage(message(t, aspect(), at ? [handAt(at.x, at.y, aspect(), {pose: down ? 'pinch' : 'point'})] : []));
  };
  const move = e => {
    const r = el.getBoundingClientRect();
    at = {x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height};
  };
  el.addEventListener('pointermove', e => { move(e); say(); });
  // A finger on glass is a fingertip; only a mouse or pen has a button to pinch with
  el.addEventListener('pointerdown', e => { move(e); down = e.pointerType !== 'touch'; el.setPointerCapture(e.pointerId); say(); });
  el.addEventListener('pointerup', e => { down = false; if (e.pointerType === 'touch') at = null; say(); });
  for (const type of ['pointerleave', 'pointercancel']) el.addEventListener(type, () => { at = null; down = false; say(); });
  setInterval(() => { if (at && performance.now() - last >= TICK_MS - 5) say(); }, TICK_MS);
}
