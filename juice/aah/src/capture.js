// Calls onFrame(captureTime) once per new camera frame, with its time in
// performance.now() milliseconds.
//
// SPDX-License-Identifier: GPL-3.0-only

export function frameClock(video, onFrame) {
  if ('requestVideoFrameCallback' in video) {
    const callback = (now, meta) => {
      video.requestVideoFrameCallback(callback);
      onFrame(meta.captureTime ?? meta.receiveTime ?? now);
    };
    video.requestVideoFrameCallback(callback);
    return;
  }
  let last;
  const callback = now => {
    requestAnimationFrame(callback);
    if (video.readyState < 2 || video.currentTime === last) return;
    last = video.currentTime;
    onFrame(now);
  };
  requestAnimationFrame(callback);
}
