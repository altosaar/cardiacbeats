// The mouse or fingers on the glass in place of hands: a pointer that is
// down is a pinch where it is. Each becomes a made-up hand (synthetic.js),
// so everything behind it is what a camera's hand goes through. The
// stage's height is 4 palm widths.
//
// SPDX-License-Identifier: GPL-3.0-only

import {handAt} from './synthetic.js';
import {PULL_MAX} from './hands.js';

const PALM = 1 / 4, CLOSED = 0.12, OPEN = 0.8;

// onFrame({t, hands, aspect}) on every display frame, and at once when a
// pointer goes down or up
export function pointerHands(stage, onFrame) {
  const pointers = new Map();      // id → {x, y, down}, in stage pixels
  let last = 0;
  const emit = () => {
    const r = stage.getBoundingClientRect(), aspect = r.width / r.height;
    // Two frames within a millisecond are still two
    const t = last = Math.max(performance.now(), last + 0.01);
    onFrame({t, aspect, hands: [...pointers.values()].map(p =>
      ({...handAt({x: (p.x - r.left) / r.height, y: (p.y - r.top) / r.height, gap: p.down ? CLOSED : OPEN, palm: PALM, aspect}), reach: PULL_MAX}))});
  };
  const put = (e, down) => pointers.set(e.pointerId, {x: e.clientX, y: e.clientY, down});
  stage.addEventListener('pointerdown', e => {
    if (e.target.closest('button, aside')) return;
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    // A finger on the glass was not seen before it touched: an open hand first
    if (!pointers.has(e.pointerId)) { put(e, false); emit(); }
    put(e, true);
    emit();
  });
  stage.addEventListener('pointermove', e => put(e, pointers.get(e.pointerId)?.down ?? false));
  stage.addEventListener('pointerup', e => {
    if (!pointers.get(e.pointerId)?.down) return;
    put(e, false);
    emit();
    if (e.pointerType !== 'mouse') pointers.delete(e.pointerId);
  });
  for (const gone of ['pointercancel', 'pointerleave']) stage.addEventListener(gone, e => {
    if (!stage.hasPointerCapture(e.pointerId)) pointers.delete(e.pointerId);
  });
  const loop = () => { requestAnimationFrame(loop); if (pointers.size || last) emit(); };
  requestAnimationFrame(loop);
}
