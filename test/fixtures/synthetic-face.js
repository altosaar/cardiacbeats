// Tier-2 video fixture: a CC0 portrait (test/fixtures/video/README.md) whose
// skin polygon has its green channel multiplied by 1 + a·sin(2πft), with a
// slow luminance drift. Frames are drawn by index, so frame i always has the
// same content.
//
//   const fx = await syntheticFace({variant: 'strong', bpm: 72});
//   video.srcObject = fx.stream;  ...  fx.truth.beatTimes()  ...  fx.stop();

export const WIDTH = 640;
export const HEIGHT = 480;

// Face skin in portrait.jpg pixel coordinates (forehead to chin)
export const SKIN_POLYGON = [
  [262, 118], [300, 108], [350, 110], [392, 120], [405, 160], [408, 200],
  [395, 245], [375, 280], [345, 310], [310, 322], [275, 310], [248, 280],
  [232, 240], [228, 195], [240, 150],
];

// Eye outlines in portrait.jpg pixels, from the face landmarker (A16);
// sides are the person's own, so their right eye is on the image's left
export const EYE_POLYGONS = {
  right: [[265, 181], [268, 184], [271, 186], [276, 188], [282, 190], [289, 190], [295, 191], [298, 192],
    [299, 192], [297, 189], [293, 184], [287, 180], [280, 178], [273, 178], [269, 179], [267, 180]],
  left: [[338, 200], [339, 201], [342, 201], [348, 203], [355, 204], [361, 206], [366, 206], [369, 205],
    [373, 203], [371, 202], [370, 200], [367, 198], [361, 195], [354, 194], [346, 196], [341, 198]],
};

// Painted blinks: lid fraction per frame from the onset (3 frames closing,
// 3 closed, 5 opening at 30 fps), and which eyes, in turn
const BLINK_LID = [1 / 3, 2 / 3, 1, 1, 1, 1, 0.8, 0.6, 0.4, 0.2];
const BLINK_EYES = ['both', 'both', 'left', 'both', 'right'];

export const VARIANTS = {
  strong: {amplitude: 0.01},
  weak: {amplitude: 0.003},
  motion: {amplitude: 0.01, motionPx: 4, motionHz: 0.2},
  appears_at_5s: {amplitude: 0.01, appearsAtS: 5},
  noface: {amplitude: 0.01, appearsAtS: Infinity},
  // The pulse stops for 8 s twice, so the real detector and SNR make the
  // dropout (v2.1 beat clock)
  flicker: {amplitude: 0.01, offS: [[20, 28], [45, 53]]},
  // A blink or wink every 3 s from 4 s, lids painted over the eyes (A16)
  blink: {amplitude: 0.01, blinkEveryS: 3, blinkFromS: 4},
};

// Blinks of a variant as frame indices: [{eyes, onset (first lid frame)}]
function blinkFrames(v, fps, frames) {
  const out = [];
  if (!v.blinkEveryS) return out;
  for (let k = 0; ; k++) {
    const onset = Math.round((v.blinkFromS + k * v.blinkEveryS) * fps);
    if (onset > frames) return out;
    out.push({eyes: BLINK_EYES[k % BLINK_EYES.length], onset});
  }
}

const DRIFT = 0.03;        // Peak luminance drift, fraction

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${url}`));
    img.src = url;
  });
}

function canvas2d(w, h, opts) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', opts)];
}

// The frame renderer: draw(i) paints frame i onto `canvas`. Per frame it
// uploads only the skin's bounding box, to keep the fixture's own main
// thread cost small next to the engine's.
export async function createFrames({variant = 'strong', bpm = 72, fps = 30, driftPeriodS = 40} = {}) {
  const v = VARIANTS[variant];
  if (!v) throw new Error(`Unknown variant ${variant}`);
  const img = await loadImage(new URL('video/portrait.jpg', import.meta.url).href);

  // Base pixels and the skin pixel indices
  const [, baseCtx] = canvas2d(WIDTH, HEIGHT, {willReadFrequently: true});
  baseCtx.drawImage(img, 0, 0, WIDTH, HEIGHT);
  const base = baseCtx.getImageData(0, 0, WIDTH, HEIGHT);
  const [, maskCtx] = canvas2d(WIDTH, HEIGHT, {willReadFrequently: true});
  maskCtx.beginPath();
  SKIN_POLYGON.forEach(([x, y], i) => i ? maskCtx.lineTo(x, y) : maskCtx.moveTo(x, y));
  maskCtx.closePath();
  maskCtx.fill();
  const mask = maskCtx.getImageData(0, 0, WIDTH, HEIGHT).data;
  const skin = [];
  for (let p = 0; p < WIDTH * HEIGHT; p++) if (mask[p * 4 + 3] > 127) skin.push(p * 4 + 1);
  const skinIdx = Int32Array.from(skin);
  const baseGreen = Uint8ClampedArray.from(skinIdx, i => base.data[i]);
  const xs = SKIN_POLYGON.map(p => p[0]), ys = SKIN_POLYGON.map(p => p[1]);
  const [bx, by] = [Math.min(...xs), Math.min(...ys)];
  const [bw, bh] = [Math.max(...xs) - bx + 1, Math.max(...ys) - by + 1];

  // Each eye's lid: its box, and skin colour from just above it
  const lids = Object.entries(EYE_POLYGONS).map(([side, poly]) => {
    const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
    const [x0, x1, top, bottom] = [Math.min(...xs) - 3, Math.max(...xs) + 3, Math.min(...ys), Math.max(...ys)];
    const c = base.data.slice(((top - 8) * WIDTH + Math.round((x0 + x1) / 2)) * 4, ((top - 8) * WIDTH + Math.round((x0 + x1) / 2)) * 4 + 3);
    return {side, x0, x1, top, bottom, color: `rgb(${c[0]},${c[1]},${c[2]})`};
  });
  // Lid fraction of one eye in frame i
  const lidAt = (i, side) => {
    const [last] = blinkFrames(v, fps, i).slice(-1);
    const j = last ? i - last.onset : -1;
    return last && j < BLINK_LID.length && (last.eyes === 'both' || last.eyes === side) ? BLINK_LID[j] : 0;
  };
  // The upper lid comes down over the eye; closed, a lash line shows
  function paintLid(ctx, {x0, x1, top, bottom, color}, frac) {
    const cx = (x0 + x1) / 2, cy = (top + bottom) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy, (x1 - x0) / 2 + 2, (bottom - top) / 2 + 4, 0, 0, 2 * Math.PI);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.fillRect(x0 - 5, top - 10, x1 - x0 + 10, frac * (bottom - top + 2) + 10);
    if (frac > 0.7) {
      ctx.strokeStyle = 'rgba(60,40,35,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, cy);
      ctx.quadraticCurveTo(cx, top + frac * (bottom - top + 2) + 1, x1, cy);
      ctx.stroke();
    }
    ctx.restore();
  }

  const [frameCanvas, frameCtx] = canvas2d(WIDTH, HEIGHT);
  const [canvas, ctx] = canvas2d(WIDTH, HEIGHT);
  const work = new ImageData(new Uint8ClampedArray(base.data), WIDTH, HEIGHT);
  const f = bpm / 60;
  let faceDrawn = false;

  function draw(i) {
    const t = i / fps;
    if (t >= (v.appearsAtS ?? 0)) {
      const off = v.offS?.some(([a, b]) => t >= a && t < b);
      const gain = 1 + (off ? 0 : v.amplitude * Math.sin(2 * Math.PI * f * t));
      const d = work.data;
      for (let k = 0; k < skinIdx.length; k++) d[skinIdx[k]] = baseGreen[k] * gain + 0.5;
      if (faceDrawn) frameCtx.putImageData(work, 0, 0, bx, by, bw, bh);
      else frameCtx.putImageData(work, 0, 0);
      faceDrawn = true;
      for (const lid of lids) {
        const frac = lidAt(i, lid.side);
        if (frac) paintLid(frameCtx, lid, frac);
      }
    } else {
      // Background only: the whiteboard corner of the portrait, stretched
      frameCtx.drawImage(img, 480 / 640 * img.naturalWidth, 0, img.naturalWidth / 4,
        img.naturalHeight / 4, 0, 0, WIDTH, HEIGHT);
      faceDrawn = false;
    }
    const s = v.motionPx ? v.motionPx * Math.sin(2 * Math.PI * v.motionHz * t) : 0;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.drawImage(frameCanvas, Math.round(s), Math.round(s));
    const drift = DRIFT * (0.5 - 0.5 * Math.cos(2 * Math.PI * t / driftPeriodS));
    ctx.fillStyle = `rgba(0,0,0,${drift})`;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  }

  return {canvas, draw, f, variant: v};
}

// The fixture as a live MediaStream: frame i is drawn at t0 + i/fps
export async function syntheticFace({variant = 'strong', bpm = 72, fps = 30} = {}) {
  const frames = await createFrames({variant, bpm, fps});
  const {canvas, draw, f, variant: v} = frames;
  let t0 = null, last = -1;
  function tick() {
    const now = performance.now();
    if (t0 === null) t0 = now;
    const i = Math.floor((now - t0) * fps / 1000);
    if (i === last) return;
    draw(i);
    last = i;
  }
  draw(0);
  // No rate cap: Firefox's captureStream(30) drops frames drawn a hair
  // under 33.3 ms apart
  const stream = canvas.captureStream();
  const timer = setInterval(tick, 1000 / fps / 3);
  tick();

  return {
    stream,
    variant,
    canvas,
    truth: {
      bpm,
      skinPolygon: SKIN_POLYGON,
      motionPx: v.motionPx || 0,
      appearsAt: () => t0 + (v.appearsAtS ?? 0) * 1000,
      // [start, end] ms spans without a pulse
      offSpans: () => (v.offS || []).map(([a, b]) => [t0 + a * 1000, t0 + b * 1000]),
      // Painted blinks up to `until`: onset (the last frame before the lid
      // moves) and the frame it starts to reopen, in performance.now() ms
      blinks: (until = performance.now()) => blinkFrames(v, fps, (until - t0) * fps / 1000)
        .map(b => ({eyes: b.eyes, t0: t0 + (b.onset - 1) * 1000 / fps, tOpen: t0 + (b.onset + 5) * 1000 / fps})),
      // Nominal draw time of frame index i, in performance.now() ms
      frameTime: i => t0 + i * 1000 / fps,
      // Beat (sin peak) times in performance.now() ms up to `until`
      beatTimes(until = performance.now()) {
        const out = [];
        for (let k = 0; ; k++) {
          const tb = t0 + (0.25 + k) / f * 1000;
          if (tb > until) return out;
          if ((tb - t0) / 1000 >= (v.appearsAtS ?? 0)) out.push(tb);
        }
      },
    },
    stop() {
      clearInterval(timer);
      stream.getTracks().forEach(tr => tr.stop());
    },
  };
}
