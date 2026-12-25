// Pixel art over the camera: what each movement does, shown at once where
// it happens. Everything is drawn one cell at a time on a coarse grid
// (GRID, scaled up without smoothing by the page), in white, each cell
// with a black one down and to its right, so it also shows on a bright wall. The page
// shows the camera as a mirror, so whoever places a sprite mirrors its x;
// the art itself is never flipped, and numbers read the right way. Pure
// but for the canvas context it is given.
//
//   const sprites = new Sprites();
//   sprites.add('tear', x, y, now);        // grid cells
//   sprites.draw(ctx, now, mouth);         // once per display frame
//
// SPDX-License-Identifier: GPL-3.0-only

export const GRID = {w: 160, h: 120};

const ART = {
  tear: ['.#.', '.#.', '###', '###', '.#.'],
  up: ['..#..', '.#.#.', '#...#'],
  down: ['#...#', '.#.#.', '..#..'],
  spark: ['..#..', '..#..', '##.##', '..#..', '..#..'],
  glint: ['#.#', '.#.', '#.#'],
  arrow: ['..#..', '.###.', '#.#.#', '..#..', '..#..'],
  left: ['..#', '.#.', '#..', '.#.', '..#'],
  right: ['#..', '.#.', '..#', '.#.', '#..'],
  dot: ['#'],
  cornerA: ['###', '#..', '#..'], cornerB: ['###', '..#', '..#'], cornerC: ['#..', '#..', '###'], cornerD: ['..#', '..#', '###'],
};

// Digits, 3 × 5
const DIGITS = ['###|#.#|#.#|#.#|###', '.#.|##.|.#.|.#.|###', '###|..#|###|#..|###', '###|..#|###|..#|###', '#.#|#.#|###|..#|..#',
  '###|#..|###|..#|###', '###|#..|###|#.#|###', '###|..#|..#|..#|..#', '###|#.#|###|#.#|###', '###|#.#|###|..#|###'].map(d => d.split('|'));
// A number as rows, its digits a column apart
const number = n => String(n).split('').map(d => DIGITS[d]).reduce((rows, d) => rows.map((r, j) => `${r}.${d[j]}`));

// A burst: `count` dots on a ring of radius r, turned by `turn`
const ring = (count, r, alpha, turn = 0) => Array.from({length: count}, (_, k) => {
  const a = 2 * Math.PI * k / count + turn;
  return ['dot', r * Math.cos(a), r * Math.sin(a), alpha];
});

// Each kind: how long it lasts, and what to draw at u = 0..1 of its life:
// items [art, dx, dy, alpha], art a name or its rows. e is the sprite
const KINDS = {
  // A blink or wink: a tear falls from the eye, faster as it goes
  tear: [700, u => [['tear', 0, 3 + 11 * u * u, 1 - u * u]]],
  // Eyebrows: a chevron rises off a raised brow, sinks from a frown
  browUp: [450, u => [['up', 0, -4 - 6 * u, 1 - u]]],
  frown: [450, u => [['down', 0, -3 + 4 * u, 1 - u]]],
  // Hands near the head: a twinkle on each
  near: [500, u => [[u < 0.35 || u > 0.7 ? 'spark' : 'glint', 0, 0, 1 - u]]],
  // Hands raised: an arrow rises from each
  raised: [500, u => [['arrow', 0, -9 * u, 1 - u]]],
  // Fingers apart: an angle moves out to each side of the hand
  spreadLeft: [500, u => [['left', -4 - 7 * u, 0, 1 - u]]],
  spreadRight: [500, u => [['right', 4 + 7 * u, 0, 1 - u]]],
  // Leaning in: the corners of the picture close in
  cornerA: [450, u => [['cornerA', 3 * u, 3 * u, 1 - u]]], cornerB: [450, u => [['cornerB', -3 * u, 3 * u, 1 - u]]],
  cornerC: [450, u => [['cornerC', 3 * u, -3 * u, 1 - u]]], cornerD: [450, u => [['cornerD', -3 * u, -3 * u, 1 - u]]],
  // Moving: dust drifts off; stillness after it: motes rise
  speck: [600, (u, e) => [['dot', e.vx * u, e.vy * u, 1 - u]]],
  mote: [1600, (u, e) => [['dot', 2 * Math.sin(6 * u + e.vx), -34 * u, Math.min(1, 3 * u) * (1 - u)]]],
  // A pinch: a pop, eight dots flying out, under its count (e.n). The
  // pinch that sets the kicks' offset bursts twice as far, in two rings
  pop: [700, (u, e) => [...ring(8, 2 + 7 * Math.sqrt(u), 1 - u), [number(e.n), 0, -9 - 3 * u, 1 - u * u]]],
  popSet: [1100, (u, e) => [...ring(12, 3 + 13 * Math.sqrt(u), 1 - u), ...ring(8, 2 + 7 * Math.sqrt(u), 1 - u, 0.4),
    ['spark', 0, 0, 1 - u], [number(e.n), 0, -10 - 4 * u, 1 - u * u]]],
};

export class Sprites {
  constructor() { this.live = []; }

  // One sprite of a kind at (x, y), in grid cells, born at t0 (ms); n: the
  // number a pop shows
  add(kind, x, y, t0, n = 0) {
    this.live.push({kind, x, y, t0, n, vx: 16 * (Math.random() - 0.5), vy: 16 * (Math.random() - 0.5)});
  }

  // Everything alive at `now`. mouth: {x, y, rx, ry, open 0..1, flash 0..1}
  // in grid cells, or null: the lips' outline, brighter the wider it opens,
  // and filled for a moment as it opens
  draw(ctx, now, mouth) {
    ctx.clearRect(0, 0, GRID.w, GRID.h);
    // One cell (or a run of them): its shadow, then itself
    const cell = (x, y, w = 1) => {
      ctx.fillStyle = '#000';
      ctx.fillRect(x + 1, y + 1, w, 1);
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, y, w, 1);
    };
    if (mouth && mouth.open > 0.04) {
      ctx.globalAlpha = 0.25 + 0.6 * mouth.open;
      const steps = Math.ceil(7 * Math.max(mouth.rx, mouth.ry)), seen = new Set();
      for (let k = 0; k < steps; k++) {
        const a = 2 * Math.PI * k / steps, x = Math.round(mouth.x + mouth.rx * Math.cos(a)), y = Math.round(mouth.y + mouth.ry * Math.sin(a));
        if (!seen.has(x + GRID.w * y)) { seen.add(x + GRID.w * y); cell(x, y); }
      }
      if (mouth.flash > 0) {
        ctx.globalAlpha = 0.5 * mouth.flash;
        for (let y = -Math.floor(mouth.ry); y <= mouth.ry; y++) {
          const half = Math.floor(mouth.rx * Math.sqrt(Math.max(0, 1 - (y / mouth.ry) ** 2)));
          cell(Math.round(mouth.x) - half, Math.round(mouth.y) + y, 2 * half + 1);
        }
      }
    }
    this.live = this.live.filter(e => now - e.t0 < KINDS[e.kind][0]);
    for (const e of this.live) {
      const [ms, at] = KINDS[e.kind];
      for (const [name, dx, dy, alpha] of at(Math.max(0, (now - e.t0) / ms), e)) {
        const art = ART[name] ?? name;
        const x0 = Math.round(e.x + dx - (art[0].length - 1) / 2), y0 = Math.round(e.y + dy - (art.length - 1) / 2);
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        art.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] === '#') cell(x0 + i, y0 + j); });
      }
    }
    ctx.globalAlpha = 1;
  }
}
