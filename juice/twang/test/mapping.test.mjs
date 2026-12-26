import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Mapping, bandHz, reward, MAX_VOICES} from '../src/mapping.js';
import {Game} from '../src/game.js';
import {CHIMES} from '../src/flight.js';
import {ASPECT, shot, frame, random} from './script.js';

const mapping = () => new Mapping({random: random(), aspect: ASPECT});
const args = p => Object.fromEntries(Array.from({length: (p.length - 5) / 2}, (_, i) => [p[5 + 2 * i], p[6 + 2 * i]]));
const news = (packets, def) => packets.filter(p => p[0] === '/s_new' && p[1] === def);

test('the band rises two octaves, E2 to E4, steeper toward the end', () => {
  assert.ok(Math.abs(bandHz(0) - 82.41) < 0.01 && Math.abs(bandHz(1) - 329.63) < 0.01);
  const st = p => 12 * Math.log2(bandHz(p));
  assert.ok(st(1) - st(0.9) > 2 * (st(0.2) - st(0.1)));
});

test('a shot: tick and band; the band driven every frame; its end, the snap and the whoosh together', () => {
  const game = new Game(ASPECT), m = mapping();
  let band = null, last = -1, bundle = null;
  for (const p of shot({dy: 2})) {
    const events = game.frame(p.t, frame([p])), packets = events.flatMap(e => m.packets(e, p.t));
    if (events.some(e => e.type === 'catch')) {
      assert.equal(news(packets, 'tw_catch').length, 1);
      band = news(packets, 'tw_band')[0][2];
    } else if (events.some(e => e.type === 'pull')) {
      assert.equal(packets.length, 1);
      assert.deepEqual(packets[0].slice(0, 3), ['/n_set', band, 'pull']);
      assert.ok(packets[0][3] > last);
      last = packets[0][3];
    } else if (events.length) bundle = packets;
  }
  assert.deepEqual(bundle.map(p => p[0] === '/n_set' ? p.slice(1) : p[1]), [[band, 'rel', 0.015, 'gate', 0], 'tw_snap', 'tw_fly']);
  assert.ok(Math.abs(args(bundle[1]).from - bandHz(last)) < 1e-9, 'the snap falls from the band’s last pitch');
});

test('a harder pull snaps louder, a faster spark rings louder and brighter', () => {
  const snap = pull => args(news(mapping().packets({type: 'launch', hand: 0, spark: 0, pull, speed: 1, x: 1}, 0), 'tw_snap')[0]);
  assert.ok(snap(4).amp > 1.5 * snap(0.5).amp && snap(4).pull > snap(0.5).pull);
  const ring = speed => args(news(mapping().packets({type: 'chime', spark: 0, index: 2, count: 1, speed, x: 0.9}, 0), 'tw_chime')[0]);
  assert.ok(ring(1).amp > 1.4 * ring(0.1).amp && ring(1).bright > ring(0.1).bright);
});

test('the reward counts up, stays in the scale and brightens', () => {
  const E_MINOR_PENTA = new Set([4, 7, 9, 11, 2]);
  assert.deepEqual([1, 2, 3, 4, 5].map(n => { const r = reward(n, 64); return r.added + r.octave + r.top + r.crown; }), [0, 1, 2, 3, 4]);
  for (const c of CHIMES) {
    const midi = c.midi + 12 * Math.log2(reward(2, c.midi).addedRatio);
    assert.ok(E_MINOR_PENTA.has(Math.round(midi) % 12) && Math.abs(midi - Math.round(midi)) < 0.03);
  }
  const m = mapping(), bright = [1, 2, 3, 4].map(count => args(news(m.packets({type: 'chime', spark: 0, index: count - 1, count, speed: 0.6, x: 0.9}, 0), 'tw_chime')[0]).bright);
  bright.slice(1).forEach((b, i) => assert.ok(b > bright[i]));
});

test('three chimes end in a run of three, two in none, five also bring the chord and the long hall', () => {
  const m = mapping();
  assert.equal(args(news(m.packets({type: 'burst', spark: 0, hits: 3, bounces: 4, x: 1}, 0), 'tw_run')[0]).n, 3);
  assert.equal(news(m.packets({type: 'burst', spark: 0, hits: 2, bounces: 4, x: 1}, 0), 'tw_run').length, 0);
  const five = m.packets({type: 'chime', spark: 0, index: 4, count: 5, five: true, speed: 0.6, x: 0.9}, 0);
  assert.equal(news(five, 'tw_chord').length, 1);
  assert.ok(five.some(p => p.includes('t_bloom')));
});

test('an overcharged shot rings an octave higher and longer', () => {
  const ring = charged => args(news(mapping().packets({type: 'chime', spark: 0, index: 0, count: 1, speed: 1, x: 0.2, charged}, 0), 'tw_chime')[0]);
  assert.ok(Math.abs(ring(true).midi - ring(false).midi - 12) < 1e-9 && ring(true).decay > ring(false).decay);
});

test('bounces step down the scale; pan follows the picture, 0.7 at most', () => {
  const m = mapping(), midi = [1, 2, 3, 4, 5, 6].map(n => args(news(m.packets({type: 'bounce', spark: 0, n, speed: 0.6, x: 0}, 0), 'tw_bounce')[0]).midi);
  assert.deepEqual(midi, [76, 74, 71, 69, 67, 64]);
  assert.equal(m.pan(0), -0.7);
  assert.equal(m.pan(ASPECT), 0.7);
});

test('voices are capped: the oldest is faded out for a new one', () => {
  const m = mapping();
  let on = 0;
  for (let i = 0; i < 100; i++) for (const p of m.packets({type: 'burst', spark: i, hits: 5, bounces: 0, x: 1}, i)) on += p[0] === '/s_new' ? 1 : -1;
  assert.equal(on, MAX_VOICES);
});

test('lost: the band slackens into a sigh from its pitch, and is gone', () => {
  const m = mapping();
  m.packets({type: 'catch', hand: 3, x: 1}, 0);
  m.packets({type: 'pull', hand: 3, pull: 2, speed: 0, x: 1}, 10);
  const out = m.packets({type: 'sigh', hand: 3, pull: 2, x: 1}, 20);
  assert.equal(out[0][0], '/n_set');
  assert.ok(Math.abs(args(news(out, 'tw_sigh')[0]).from - bandHz(0.5)) < 1e-9);
  assert.equal(m.bands.size, 0);
});
