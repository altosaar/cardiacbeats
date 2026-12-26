// Camera frame clock: onFrame(captureTime) once per new frame, in
// performance.now() milliseconds. requestVideoFrameCallback, else a change
// of currentTime on requestAnimationFrame.
//
// SPDX-License-Identifier: GPL-3.0-only

export function frameClock(video, onFrame) {
  if ('requestVideoFrameCallback' in video) {
    let last;
    const callback = (now, meta) => {
      video.requestVideoFrameCallback(callback);
      if (meta.presentedFrames === last) return;
      last = meta.presentedFrames;
      onFrame(meta.captureTime ?? meta.receiveTime ?? now);
    };
    video.requestVideoFrameCallback(callback);
  } else {
    let last;
    const callback = now => {
      requestAnimationFrame(callback);
      if (video.currentTime === last || video.readyState < 2) return;
      last = video.currentTime;
      onFrame(now);
    };
    requestAnimationFrame(callback);
  }
}
