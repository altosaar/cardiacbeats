// Export a synthetic face (strong, or blink: a blink or wink painted every
// 3 s) as test/fixtures/video/<variant>.y4m for
// Chrome's fake camera (--use-file-for-fake-video-capture), which covers
// the real getUserMedia path. 15 s at 30 fps loops seamlessly: 18 whole
// beats at 72 BPM and a 15 s drift period. About 200 MB; not committed.
//
// Usage: node test/make-y4m.mjs [--variant strong|blink]

import {open} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--variant'), VARIANT = i < 0 ? 'strong' : process.argv[i + 1];
const OUT = join(ROOT, 'test', 'fixtures', 'video', `${VARIANT}.y4m`);
const FPS = 30, SECONDS = 15, W = 640, H = 480;

const server = await serve(ROOT);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`http://localhost:${server.address().port}/test/fixtures/video/README.md`);
await page.evaluate(async ({fps, seconds, variant}) => {
  const {createFrames} = await import('/test/fixtures/synthetic-face.js');
  window.frames_ = await createFrames({variant, bpm: 72, fps, driftPeriodS: seconds});
  window.ctx_ = window.frames_.canvas.getContext('2d', {willReadFrequently: true});
}, {fps: FPS, seconds: SECONDS, variant: VARIANT});

const file = await open(OUT, 'w');
await file.write(`YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`);
for (let i = 0; i < FPS * SECONDS; i++) {
  // BT.601 full-range RGB to I420, 2x2 chroma averaging, in the page
  const yuv = await page.evaluate(({i, w, h}) => {
    window.frames_.draw(i);
    const d = window.ctx_.getImageData(0, 0, w, h).data;
    const y = new Uint8Array(w * h), u = new Uint8Array(w * h / 4), v = new Uint8Array(w * h / 4);
    for (let p = 0; p < w * h; p++) y[p] = 0.299 * d[4 * p] + 0.587 * d[4 * p + 1] + 0.114 * d[4 * p + 2];
    for (let r = 0; r < h / 2; r++) {
      for (let c = 0; c < w / 2; c++) {
        let R = 0, G = 0, B = 0;
        for (const [dr, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
          const p = 4 * ((2 * r + dr) * w + 2 * c + dc);
          R += d[p]; G += d[p + 1]; B += d[p + 2];
        }
        R /= 4; G /= 4; B /= 4;
        u[r * w / 2 + c] = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B;
        v[r * w / 2 + c] = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B;
      }
    }
    const all = new Uint8Array(w * h * 3 / 2);
    all.set(y);
    all.set(u, w * h);
    all.set(v, w * h * 5 / 4);
    let s = '';
    for (let k = 0; k < all.length; k += 0x8000) s += String.fromCharCode(...all.subarray(k, k + 0x8000));
    return btoa(s);
  }, {i, w: W, h: H});
  await file.write('FRAME\n');
  await file.write(Buffer.from(yuv, 'base64'));
}
await file.close();
await browser.close();
server.close();
console.log(`wrote ${OUT}`);
