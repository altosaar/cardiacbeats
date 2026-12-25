// The icon: a pixel-art heart in white, its drop shadow in red, and the
// glint of the page's sprites (src/sprites.js), on black. Writes
// favicon.svg, favicon.png (48), apple-touch-icon.png (180) and og.png
// (1200 × 630, the picture a shared link shows). npm run icons
//
// SPDX-License-Identifier: GPL-3.0-only

import {writeFileSync} from 'node:fs';
import {deflateSync, crc32} from 'node:zlib';

const HEART = ['..###...###..', '.#####.#####.', '#############', '#############', '#############', '.###########.',
  '..#########..', '...#######...', '....#####....', '.....###.....', '......#......'];
const GLINT = ['#.#', '.#.', '#.#'];
const SIZE = 16, BLACK = [0, 0, 0], WHITE = [255, 255, 255], RED = [230, 20, 45];

// The 16 × 16 picture, a colour per cell: the shadow one cell down and
// right of the heart, the glint over the heart's right shoulder
const cells = Array.from({length: SIZE}, () => Array(SIZE).fill(BLACK));
const put = (art, x, y, colour) => art.forEach((row, j) => [...row].forEach((ch, i) => { if (ch === '#') cells[y + j][x + i] = colour; }));
put(HEART, 2, 4, RED);
put(HEART, 1, 3, WHITE);
put(GLINT, 12, 0, WHITE);

const hex = c => `#${c.map(v => v.toString(16).padStart(2, '0')).join('')}`;
const rects = cells.flatMap((row, y) => row.map((c, x) => c === BLACK ? '' : `<rect x="${x}" y="${y}" width="1" height="1" fill="${hex(c)}"/>`)).join('');
writeFileSync('favicon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" shape-rendering="crispEdges"><rect width="${SIZE}" height="${SIZE}" fill="#000"/>${rects}</svg>\n`);

// A w × h PNG of the picture, each cell `scale` pixels, centred on black
function png(w, h, scale) {
  const x0 = (w - SIZE * scale) >> 1, y0 = (h - SIZE * scale) >> 1, raw = Buffer.alloc(h * (1 + 3 * w));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = cells[Math.floor((y - y0) / scale)]?.[Math.floor((x - x0) / scale)] ?? BLACK;
      raw.set(c, y * (1 + 3 * w) + 1 + 3 * x);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);   // 8 bits, RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync('favicon.png', png(48, 48, 3));
writeFileSync('apple-touch-icon.png', png(180, 180, 10));
writeFileSync('og.png', png(1200, 630, 30));
