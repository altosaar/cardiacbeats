// Camera frame clock: one callback per new camera frame, with its capture
// time in performance.now() milliseconds.

// Calls onFrame({now, captureTime, presentedFrames, dropped}) once per new
// frame. Uses requestVideoFrameCallback, else requestAnimationFrame with a
// change in currentTime. captureTime falls back to receiveTime, then to the
// callback's now. Returns a stop function.
export function frameClock(video, onFrame) {
  let stopped = false, lastFrame, lastTime;
  if ('requestVideoFrameCallback' in video) {
    const callback = (now, metadata) => {
      if (stopped) return;
      video.requestVideoFrameCallback(callback);
      if (metadata.presentedFrames === lastFrame) return;
      const dropped = lastFrame === undefined ? 0 : Math.max(0, metadata.presentedFrames - lastFrame - 1);
      lastFrame = metadata.presentedFrames;
      onFrame({now, captureTime: metadata.captureTime ?? metadata.receiveTime ?? now,
        presentedFrames: metadata.presentedFrames, dropped});
    };
    video.requestVideoFrameCallback(callback);
  } else {
    const callback = now => {
      if (stopped) return;
      requestAnimationFrame(callback);
      if (video.currentTime === lastTime || video.readyState < 2) return;
      lastTime = video.currentTime;
      onFrame({now, captureTime: now, presentedFrames: undefined, dropped: 0});
    };
    requestAnimationFrame(callback);
  }
  return () => { stopped = true; };
}

const MAX_SIDE = 64;

// Y'CbCr to R'G'B' for the matrices cameras report: [Kr, Kb]
const MATRICES = {bt709: [0.2126, 0.0722], bt470bg: [0.299, 0.114], smpte170m: [0.299, 0.114]};

// Mean RGB over rectangles of the current video frame, weighted by their
// pixel counts, reading only those rectangles. With WebCodecs,
// VideoFrame.copyTo copies each rectangle's planes (0.1 ms, against 1.5 ms
// for a canvas read of a camera frame in Chrome), and the mean Y'CbCr
// converts to RGB exactly because the conversion is affine. Elsewhere
// (Firefox for Android) each rectangle is drawn into a small canvas at
// native resolution, up to 64 x 64 px.
export class RoiSampler {
  constructor() {
    this.webcodecs = typeof VideoFrame === 'function';
    this.canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', {willReadFrequently: true});
    this.buffers = [];
  }

  // The frame is taken synchronously; the pixels arrive a moment later
  async sample(video, rois) {
    if (this.webcodecs) {
      try {
        return await this.sampleFrame(video, rois);
      } catch {
        this.webcodecs = false;
      }
    }
    return weighted(rois.map(roi => [this.sampleCanvas(video, roi), roi.width * roi.height]));
  }

  async sampleFrame(video, rois) {
    const frame = new VideoFrame(video);
    try {
      return weighted(await Promise.all(rois.map(async (roi, k) => {
        // 4:2:0 planes need an even rectangle
        const x = roi.x & ~1, y = roi.y & ~1;
        const rect = {x, y, width: Math.max(2, (roi.x + roi.width - x) & ~1), height: Math.max(2, (roi.y + roi.height - y) & ~1)};
        const size = frame.allocationSize({rect});
        if (!(this.buffers[k]?.length >= size)) this.buffers[k] = new Uint8Array(size);
        const layout = await frame.copyTo(this.buffers[k], {rect});
        return [planeMeans(frame.format, this.buffers[k], layout, rect, frame.colorSpace), rect.width * rect.height];
      })));
    } finally {
      frame.close();
    }
  }

  sampleCanvas(video, roi) {
    const w = Math.max(1, Math.min(roi.width, MAX_SIDE)), h = Math.max(1, Math.min(roi.height, MAX_SIDE));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx.imageSmoothingQuality = 'high';
    }
    this.ctx.drawImage(video, roi.x, roi.y, roi.width, roi.height, 0, 0, w, h);
    const d = this.ctx.getImageData(0, 0, w, h).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
    }
    const n = d.length / 4;
    return [r / n, g / n, b / n];
  }
}

// Pixel-weighted mean of [rgb, pixels] pairs
function weighted(parts) {
  const total = parts.reduce((a, [, n]) => a + n, 0);
  return [0, 1, 2].map(c => parts.reduce((a, [rgb, n]) => a + rgb[c] * n, 0) / total);
}

// Mean of plane p over w x h samples, every `step` bytes from `first`
function planeMean(buf, {offset, stride}, w, h, step = 1, first = 0) {
  let s = 0;
  for (let r = 0; r < h; r++) {
    const row = offset + r * stride + first;
    for (let c = 0; c < w; c++) s += buf[row + c * step];
  }
  return s / (w * h);
}

function planeMeans(format, buf, layout, {width: w, height: h}, colorSpace) {
  let yy, cb, cr;
  switch (format) {
    case 'I420':
    case 'I420A':
      [yy, cb, cr] = [planeMean(buf, layout[0], w, h), planeMean(buf, layout[1], w / 2, h / 2), planeMean(buf, layout[2], w / 2, h / 2)];
      break;
    case 'NV12':
      [yy, cb, cr] = [planeMean(buf, layout[0], w, h), planeMean(buf, layout[1], w / 2, h / 2, 2, 0), planeMean(buf, layout[1], w / 2, h / 2, 2, 1)];
      break;
    case 'RGBA':
    case 'RGBX':
      return [0, 1, 2].map(c => planeMean(buf, layout[0], w, h, 4, c));
    case 'BGRA':
    case 'BGRX':
      return [2, 1, 0].map(c => planeMean(buf, layout[0], w, h, 4, c));
    default:
      throw new Error(`unsupported VideoFrame format ${format}`);
  }
  const [kr, kb] = MATRICES[colorSpace?.matrix] || MATRICES.smpte170m;
  const kg = 1 - kr - kb;
  // Limited range unless the frame says full: Y' 16-235, Cb/Cr 16-240
  const full = colorSpace?.fullRange;
  const Y = full ? yy : (yy - 16) * 255 / 219;
  const Cb = full ? cb - 128 : (cb - 128) * 255 / 224, Cr = full ? cr - 128 : (cr - 128) * 255 / 224;
  const r = Y + 2 * (1 - kr) * Cr, b = Y + 2 * (1 - kb) * Cb;
  return [r, (Y - kr * r - kb * b) / kg, b];
}
