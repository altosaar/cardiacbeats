// The page's signal path without the browser: per-frame samples in, kicks
// out. main.js drives it live; test/replay.mjs drives it from a recorded
// session, so a session can be replayed offline through exactly this code.
//
//   sample() per camera frame, with ME-rPPG's output for it (model-worker)
//     and POS's skin means ─► window.js (30 Hz grid, last 300 samples)
//     ├─ every grid sample: POS (dsp.js) ─► beats.js ─► fusion: POS beat
//     └─ every 1 s once full: ME-rPPG's and POS's windows ─► signal.js
//        ─► fusion: window
//   advance() per display frame ─► beatfilter.js ─► ticks (kicks)
//
// With record: true every input is logged with its arrival time (`now`),
// for session().
//
// SPDX-License-Identifier: GPL-3.0-only

import {BeatDetector} from './beats.js';
import {posLatest} from './dsp.js';
import {SampleWindow} from './window.js';
import {FS, analyse, posSignal} from './signal.js';
import {createBeatFilter} from './beatfilter.js';
import {createFusion} from './fusion.js';
import {TapScore} from './taps.js';

const UPDATE_MS = 1000;
const POS_HISTORY = 2 * FS;       // samples for the streaming POS projection
const KEEP_MS = 9000;             // marks kept for the timeline
// Sessions recorded by the BeatFormer page (version 1) hold mean colours,
// not ME-rPPG's output, and cannot be replayed through this pipeline
export const SESSION_VERSION = 2;

export class Pipeline {
  constructor({record = false, filter: filterOptions = {}} = {}) {
    this.win = new SampleWindow();
    this.filter = createBeatFilter(filterOptions);
    this.fusion = createFusion(this.filter);
    this.beats = new BeatDetector();
    this.taps = new TapScore();
    this.posHistory = [];
    this.marks = {model: [], pos: [], kicks: [], taps: [], modelPeaks: [], posBeats: []};
    this.lastUpdate = -Infinity;
    this.last = null;             // latest window: {model, pos, gate, tEnd}
    this.face = false;
    this.log = record ? [] : null;
  }

  // One camera frame: capture time t; sample {rppg, pos: [r, g, b]} (ME-rPPG's
  // output and POS's skin means) or null (no face). Returns true when the
  // window started over.
  sample(t, sample, now) {
    this.log?.push(sample ? {k: 's', now, t, r: sample.rppg, p: sample.pos} : {k: 's', now, t});
    this.face = !!sample;
    const {added, restarted} = this.win.push(t, sample && {model: [sample.rppg], pos: sample.pos});
    if (restarted) {
      this.beats.reset();
      this.posHistory.length = 0;
      this.fusion.restart();
    }
    for (const s of added) {
      this.posHistory.push(s.pos);
      if (this.posHistory.length > POS_HISTORY) this.posHistory.shift();
      if (this.posHistory.length < 2) continue;
      const beat = this.beats.push(s.t, posLatest(this.posHistory, FS));
      this.marks.pos.push([s.t, this.beats.y1]);
      if (beat) {
        this.marks.posBeats.push(beat.tPeak);
        this.fusion.onPosBeat(beat);
      }
    }
    if (this.win.full && t - this.lastUpdate >= UPDATE_MS) {
      this.lastUpdate = t;
      this.update();
    }
    return restarted;
  }

  // Both signals over the window, into the fusion
  update() {
    const t0 = this.win.t[0], tEnd = this.win.t.at(-1);
    const model = analyse(this.win.modelSignal()), pos = analyse(posSignal(this.win.pos));
    const {gate, peaks} = this.fusion.onWindow({t0, tEnd, model, pos});
    if (gate.good) this.beats.setRate(model.bpm);
    this.last = {model, pos, gate, tEnd};
    this.marks.model = Array.from(model.filtered, (y, i) => [t0 + i * 1000 / FS, y]);
    this.marks.modelPeaks = peaks;
  }

  // Per display frame: the kicks to schedule
  advance(now) {
    const ticks = this.filter.advance(now);
    for (const tick of ticks) {
      this.taps.tick(tick.tPlay);
      this.marks.kicks.push(tick.tPlay);
      this.log?.push({k: 'k', now, t: tick.tPlay});
    }
    for (const list of Object.values(this.marks)) {
      if (list === this.marks.model) continue;
      while (list.length && (Array.isArray(list[0]) ? list[0][0] : list[0]) < now - KEEP_MS) list.shift();
    }
    return ticks;
  }

  tap(t) {
    this.log?.push({k: 't', now: t, t});
    this.taps.tap(t);
    this.marks.taps.push(t);
  }

  resetTaps() {
    this.taps.reset();
    this.marks.taps.length = 0;
  }

  // The recorded session, for test/replay.mjs
  session(meta = {}) {
    return {version: SESSION_VERSION, meta, events: this.log ?? []};
  }
}
