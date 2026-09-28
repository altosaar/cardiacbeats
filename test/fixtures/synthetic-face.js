// Tier-2 video fixture: a CC0 portrait (test/fixtures/video/README.md) whose
// skin polygon has its green channel multiplied by 1 + a·sin(2πft), with a
// slow luminance drift. Frames are drawn by index, so frame i always has the
// same content; the canvas is delivered as a MediaStream via captureStream.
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

export const VARIANTS = {
  strong: {amplitude: 0.01},
  weak: {amplitude: 0.003},
  motion: {amplitude: 0.01, motionPx: 4, motionHz: 0.2},
  appears_at_5s: {amplitude: 0.01, appearsAtS: 5},
  noface: {amplitude: 0.01, appearsAtS: Infinity},
};

const DRIFT = 0.03;        // Peak luminance drift, fraction
const DRIFT_PERIOD_S = 40;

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

export async function syntheticFace({variant = 'strong', bpm = 72, fps = 30} = {}) {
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

  const [frameCanvas, frameCtx] = canvas2d(WIDTH, HEIGHT);
  const [outCanvas, outCtx] = canvas2d(WIDTH, HEIGHT);
  const work = new ImageData(new Uint8ClampedArray(base.data), WIDTH, HEIGHT);
  const f = bpm / 60;

  function draw(i) {
    const t = i / fps;
    const shown = t >= (v.appearsAtS ?? 0);
    if (shown) {
      const gain = 1 + v.amplitude * Math.sin(2 * Math.PI * f * t);
      const d = work.data;
      for (let k = 0; k < skinIdx.length; k++) d[skinIdx[k]] = baseGreen[k] * gain + 0.5;
      frameCtx.putImageData(work, 0, 0);
    } else {
      // Background only: the whiteboard corner of the portrait, stretched
      frameCtx.drawImage(img, 480 / 640 * img.naturalWidth, 0, img.naturalWidth / 4,
        img.naturalHeight / 4, 0, 0, WIDTH, HEIGHT);
    }
    const s = v.motionPx ? v.motionPx * Math.sin(2 * Math.PI * v.motionHz * t) : 0;
    outCtx.fillStyle = '#000';
    outCtx.fillRect(0, 0, WIDTH, HEIGHT);
    outCtx.drawImage(frameCanvas, Math.round(s), Math.round(s));
    const drift = DRIFT * (0.5 - 0.5 * Math.cos(2 * Math.PI * t / DRIFT_PERIOD_S));
    outCtx.fillStyle = `rgba(0,0,0,${drift})`;
    outCtx.fillRect(0, 0, WIDTH, HEIGHT);
  }

  // Draw frame i at t0 + i/fps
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
  const stream = outCanvas.captureStream(fps);
  const timer = setInterval(tick, 1000 / fps / 3);
  tick();

  return {
    stream,
    variant,
    canvas: outCanvas,
    truth: {
      bpm,
      skinPolygon: SKIN_POLYGON,
      motionPx: v.motionPx || 0,
      appearsAt: () => t0 + (v.appearsAtS ?? 0) * 1000,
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
