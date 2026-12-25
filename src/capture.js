// Camera frame clock: one callback per new camera frame, with its capture
// time in performance.now() milliseconds.
//
// SPDX-License-Identifier: GPL-3.0-only

// Calls onFrame({now, captureTime, clock, presentedFrames, dropped}) once
// per new frame. Uses requestVideoFrameCallback, else requestAnimationFrame
// with a change in currentTime. captureTime falls back to receiveTime, then
// to the callback's now; clock names which it is ('capture', 'receive' or
// 'callback'): the later ones stamp every frame, and so every beat, late by
// the camera's delay. Returns a stop function.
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
        clock: metadata.captureTime ? 'capture' : metadata.receiveTime ? 'receive' : 'callback', presentedFrames: metadata.presentedFrames, dropped});
    };
    video.requestVideoFrameCallback(callback);
  } else {
    const callback = now => {
      if (stopped) return;
      requestAnimationFrame(callback);
      if (video.currentTime === lastTime || video.readyState < 2) return;
      lastTime = video.currentTime;
      onFrame({now, captureTime: now, clock: 'callback', presentedFrames: undefined, dropped: 0});
    };
    requestAnimationFrame(callback);
  }
  return () => { stopped = true; };
}
