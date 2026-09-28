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

// Mean RGB of a rectangle of the video frame. The ROI is read at native
// resolution, so the mean covers every pixel (as cv.mean under a mask
// does); ROIs over 64 px on a side are downscaled with high-quality
// smoothing first. Only the ROI is copied out, never the whole frame.
export class RoiSampler {
  constructor() {
    this.canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', {willReadFrequently: true});
  }
  sample(video, roi) {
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
