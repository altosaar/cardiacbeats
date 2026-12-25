// node --test test/*.test.mjs
//
// The blink detector on seeded eye traces (fixtures/eyes.js): blinks,
// winks, looking down, glasses, 15 Hz, a lost face and the landmarker's
// blink scores, one frame at a time as the page feeds it.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BlinkDetector} from '../src/blinks.js';
import {EYE_TRACES, eyeTrace} from './fixtures/eyes.js';
import {scoreBlinks, checkBlinks} from './blink-checks.js';

// Where the two eyes' falls are uneven (noise behind glasses, an eye that
// narrows with the other's wink), a close is held a frame to tell a blink
// from a wink: one frame more
const HELD = ['eyes_glasses', 'shape_winks_squint'];

for (const name of EYE_TRACES) {
  test(`blinks ${name}`, () => {
    const f = eyeTrace(name), detector = new BlinkDetector(), events = [];
    f.t.forEach((t, i) => {
      for (const e of detector.push(t, f.samples[i])) events.push({...e, tEmit: t});
    });
    const failures = [];
    checkBlinks(name, scoreBlinks(events, f.truth.blinks, f.fps, {frames: HELD.includes(name) ? 3 : 2}), (what, pass, value) => {
      if (!pass) failures.push(`${what} (${value})`);
    }, {fps: f.fps});
    assert.deepEqual(failures, []);
  });
}
