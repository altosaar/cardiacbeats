// A recorded face with a drawn hand beside it, playing: raised into the
// outer third of the picture, it pinches, pulls down and lets go, over and
// over. For asking how the pulse reading holds while one plays (page.mjs
// --person). Reads and writes 4:2:0 y4m.
//
// Usage: node heartjuice/heartsling/test/hand-video.mjs <in.y4m> <out.y4m> [--seconds 45] [--place outer|face]
//        --place face: the hand crosses the face every 6 s instead
//
// SPDX-License-Identifier: GPL-3.0-only

import {open} from 'node:fs/promises';
import {handAt} from '../src/synthetic.js';

const [input, output] = process.argv.slice(2);
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const src = await open(input), head = Buffer.alloc(256);
await src.read(head, 0, 256, 0);
const line = head.subarray(0, head.indexOf(10)).toString(), W = Number(/ W(\d+)/.exec(line)[1]), H = Number(/ H(\d+)/.exec(line)[1]);
const [num, den] = / F(\d+):(\d+)/.exec(line).slice(1).map(Number), fps = num / den, size = W * H * 3 / 2, place = arg('place', 'outer');
const frames = Math.min(Math.round(Number(arg('seconds', 45)) * fps), Math.floor(((await src.stat()).size - line.length - 1) / (size + 6)));
const out = await open(output, 'w');
await out.write(`${line}\n`);

const smooth = u => { const v = Math.min(1, Math.max(0, u)); return v * v * (3 - 2 * v); };
const BONES = [[0, 1, 1.25], [1, 2, 1.1], [2, 3, 0.85], [3, 4, 0.75], [0, 5, 1.2], [5, 6, 0.85], [6, 7, 0.75], [7, 8, 0.65], [0, 9, 1.3], [9, 10, 0.85], [10, 11, 0.75], [11, 12, 0.65],
  [0, 13, 1.3], [13, 14, 0.8], [14, 15, 0.7], [15, 16, 0.6], [0, 17, 1.2], [17, 18, 0.7], [18, 19, 0.6], [19, 20, 0.55], [5, 9, 1.2], [9, 13, 1.2], [13, 17, 1.1]];
const buf = Buffer.alloc(size + 6);
for (let i = 0; i < frames; i++) {
  await src.read(buf, 0, size + 6, line.length + 1 + i * (size + 6));
  // A shot every 2.4 s: pinch, pull, let go, and back up
  const t = i / fps, u = (t % 2.4) / 2.4, pull = smooth((u - 0.25) / 0.3) * (1 - smooth((u - 0.7) / 0.25)), a = W / H;
  const gap = 0.75 - 0.85 * smooth((u - 0.12) / 0.08) + 0.85 * smooth((u - 0.6) / 0.03);
  const over = place === 'face' ? smooth(1 - Math.abs((t % 6) - 3) / 1.2) : 0;
  const palm = 0.105, x = 0.21 * a + 0.03 * Math.sin(t) + over * 0.37 * a, y = 0.36 + 0.27 * pull;
  const p = handAt({x, y, gap, palm, aspect: a}).landmarks.map(q => [q.x * W, q.y * H]);
  const r0 = palm * H * 0.17, y0 = 6, arm = [p[0][0] + 0.5 * (p[0][0] - p[9][0]), H + 40];
  const caps = [...BONES.map(([m, n, k]) => [p[m], p[n], r0 * k]), [p[0], arm, r0 * 2]];
  // Round limbs, lit from above: the height over the nearest one shades it
  const high = new Float32Array(W * H), clip = (v, most) => Math.min(most, Math.max(0, v | 0));
  for (const [[ax, ay], [bx, by], r] of caps) {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy || 1, x2 = clip(Math.max(ax, bx) + r + 1, W - 1), y2 = clip(Math.max(ay, by) + r + 1, H - 1);
    for (let v = clip(Math.min(ay, by) - r, H - 1); v <= y2; v++) for (let q = clip(Math.min(ax, bx) - r, W - 1); q <= x2; q++) {
      const k = Math.min(1, Math.max(0, ((q - ax) * dx + (v - ay) * dy) / l)), ex = (q - ax - k * dx) / r, ey = (v - ay - k * dy) / r, d = 1 - ex * ex - ey * ey;
      if (d > 0) high[v * W + q] = Math.max(high[v * W + q], Math.sqrt(d));
    }
  }
  for (let v = 0; v < H; v++) for (let q = 0; q < W; q++) {
    const z = high[v * W + q];
    if (!z) continue;
    buf[y0 + v * W + q] = 78 + 92 * z ** 0.7;
    if (!(v & 1) && !(q & 1)) { const c = (v >> 1) * (W >> 1) + (q >> 1); buf[y0 + W * H + c] = 108; buf[y0 + W * H * 5 / 4 + c] = 152; }
  }
  await out.write(buf);
}
await src.close();
await out.close();
console.log(`${output}: ${frames} frames, ${W}×${H}`);
