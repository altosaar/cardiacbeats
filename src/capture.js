// Camera frame clock: one callback per new camera frame, with its capture
// time in performance.now() milliseconds; and the ticks that stand in for
// the display's while the page is out of sight.
//
// SPDX-License-Identifier: GPL-3.0-only

// In a hidden tab the browser stops requestAnimationFrame and
// requestVideoFrameCallback and slows the page's timers, but not a
// worker's, nor the messages it sends. Calls fn(now) about 60 times a
// second while the page is hidden, and never while it is in sight
const TICKER = 'setInterval(() => postMessage(0), 16)';
export function hiddenTicks(fn) {
  const worker = new Worker(URL.createObjectURL(new Blob([TICKER], {type: 'text/javascript'})));
  worker.onmessage = () => { if (document.hidden) fn(performance.now()); };
}

// Calls onFrame({now, captureTime, clock, presentedFrames, dropped}) once
// per new frame. In sight it uses requestVideoFrameCallback, else
// requestAnimationFrame with a change in currentTime. captureTime falls
// back to receiveTime, then to the callback's now; clock names which it is
// ('capture', 'receive' or 'callback'): the later ones stamp every frame,
// and so every beat, late by the camera's delay. Out of sight it looks for
// a change in currentTime on hiddenTicks, and takes off the delay from
// capture to callback last seen in sight, so the beats do not step when
// the tab is left.
export function frameClock(video, onFrame) {
  let lastFrame, lastTime, delay = 0;
  const changed = now => {
    if (video.currentTime === lastTime || video.readyState < 2) return;
    lastTime = video.currentTime;
    onFrame({now, captureTime: now - delay, clock: 'callback', presentedFrames: undefined, dropped: 0});
  };
  hiddenTicks(changed);
  if ('requestVideoFrameCallback' in video) {
    const callback = (now, metadata) => {
      video.requestVideoFrameCallback(callback);
      if (document.hidden || metadata.presentedFrames === lastFrame) return;
      const dropped = lastFrame === undefined ? 0 : Math.max(0, metadata.presentedFrames - lastFrame - 1);
      lastFrame = metadata.presentedFrames;
      lastTime = video.currentTime;
      const captureTime = metadata.captureTime ?? metadata.receiveTime ?? now;
      delay += 0.1 * (performance.now() - captureTime - delay);
      onFrame({now, captureTime, clock: metadata.captureTime ? 'capture' : metadata.receiveTime ? 'receive' : 'callback',
        presentedFrames: metadata.presentedFrames, dropped});
    };
    video.requestVideoFrameCallback(callback);
  } else {
    const callback = now => {
      requestAnimationFrame(callback);
      if (!document.hidden) changed(now);
    };
    requestAnimationFrame(callback);
  }
}
