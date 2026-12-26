// Scripted hands for the tests, as camera frames of the landmarker.
//
// SPDX-License-Identifier: GPL-3.0-only

import {handAt} from '../src/synthetic.js';

export const ASPECT = 16 / 9, PALM = 0.1;

// A shot: the tips meet at (x, y), pull by (dx, dy) palm widths over pullMs,
// hold, let go. Returns [{t, x, y, gap}] at `fps`, starting at t0
export function shot({t0 = 0, x = 0.9, y = 0.5, dx = 0, dy = 2, pullMs = 500, holdMs = 0, fps = 30, palm = PALM, tail = 6}) {
  const out = [], ms = 1000 / fps;
  let t = t0;
  const put = (px, py, gap) => { out.push({t, x: px, y: py, gap, palm}); t += ms; };
  for (const gap of [0.7, 0.68, 0.5, 0.33]) put(x, y, gap);
  put(x, y, 0.15);
  const n = Math.round(pullMs / ms);
  for (let i = 1; i <= n; i++) put(x + dx * palm * i / n, y + dy * palm * i / n, 0.14);
  for (let h = 0; h < holdMs; h += ms) put(x + dx * palm, y + dy * palm, 0.14);
  for (let i = 0; i < tail; i++) put(x + dx * palm, y + dy * palm, i ? 0.7 : 0.55);
  return out;
}

export const frame = (poses, aspect = ASPECT) => ({aspect, hands: poses.map(p => handAt({...p, aspect}))});

export function random(seed = 7) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
