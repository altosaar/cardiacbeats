import {test} from 'node:test';
import assert from 'node:assert/strict';
import {faceOnStage, covers} from '../src/face.js';
import {readHand} from '../src/hands.js';
import {handAt} from '../src/synthetic.js';
import {ASPECT} from './script.js';

const sample = {frame: {w: 1280, h: 720}, faceHeight: 0.5, points: {eyes: {left: {x: 0.34, y: 0.4}, right: {x: 0.26, y: 0.4}}, mouth: {x: 0.3, y: 0.58}}};

test('the face is mirrored onto the stage; none is none', () => {
  const f = faceOnStage(sample, ASPECT);
  assert.ok(Math.abs(f.x - 0.7 * ASPECT) < 1e-9 && f.h === 0.5 && f.y > 0.4 && f.y < 0.58);
  assert.equal(faceOnStage({points: null}, ASPECT), null);
});

test('a hand over the face covers it, one beside it does not', () => {
  const f = faceOnStage(sample, ASPECT), hand = x => readHand(handAt({x, y: f.y, palm: 0.12}), ASPECT, ASPECT);
  assert.equal(covers(f, [hand(f.x)]), true);
  assert.equal(covers(f, [hand(0.45)]), false);
  assert.equal(covers(null, [hand(f.x)]), false);
});
