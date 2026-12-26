// A made-up hand, as the landmarker would describe it: for the pointer
// (pointer.js) and the tests, which so go through the same code as a real
// one. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

const PALM_W = 0.07;               // metres: index to little finger's knuckle
const PALM_L = Math.hypot(0.055 - 0.035 - PALM_W / 3, 0.17 - 0.079, 0.002);   // wrist to middle knuckle, as below

// A right hand seen from its back, in metres, x right, y down, the point
// between the tips at the origin; gap in palm sizes
function world(gap) {
  const g = gap * PALM_L / 2, mcp = i => ({x: 0.035 + i * PALM_W / 3, y: 0.075 + 0.004 * i, z: 0.01});
  const out = Array.from({length: 21}, () => null);
  out[0] = {x: 0.055, y: 0.17, z: 0.012};
  const line = (from, to, ids) => ids.forEach((id, i) => {
    const u = (i + 1) / ids.length;
    out[id] = {x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u, z: from.z + (to.z - from.z) * u};
  });
  line(out[0], {x: -0.6 * g, y: 0.8 * g, z: 0}, [1, 2, 3, 4]);
  [[5, 0], [9, 1], [13, 2], [17, 3]].forEach(([id, i]) => out[id] = mcp(i));
  line(out[5], {x: 0.6 * g, y: -0.8 * g, z: 0}, [6, 7, 8]);
  line(out[9], {x: 0.075, y: -0.015, z: 0}, [10, 11, 12]);
  line(out[13], {x: 0.105, y: -0.01, z: 0}, [14, 15, 16]);
  line(out[17], {x: 0.13, y: 0.012, z: 0}, [18, 19, 20]);
  return out;
}

const WIDTH = (() => { const w = world(0.5); return Math.hypot(w[5].x - w[17].x, w[5].y - w[17].y); })();

// {landmarks, world} of a hand whose tips' middle is seen at (x, y) on the
// mirrored stage (its height 1, its width aspect), palm: the width of its
// palm there; for a camera picture of the stage's own shape
export function handAt({x, y, gap = 0.8, palm = 0.2, aspect = 16 / 9}) {
  const w = world(gap), k = palm / WIDTH;
  return {world: w, landmarks: w.map(p => ({x: (aspect - x + p.x * k) / aspect, y: y + p.y * k, z: 0}))};
}
