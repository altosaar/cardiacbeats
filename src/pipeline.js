// The page's signal path without the browser: per-frame samples in, kicks
// out. main.js drives it live; test/replay.mjs drives it from a recorded
// session, so a session can be replayed offline through exactly this code.
//
//   sample() per camera frame, with ME-rPPG's output for it (model-worker)
//     ─► window.js (30 Hz grid, last 300 samples)
//     ├─ every grid sample ─► beats.js ─► fusion: a stream beat
//     └─ every 1 s once full: the window ─► signal.js ─► fusion: window
//   advance() per display frame ─► beatfilter.js ─► ticks (kicks), each
//     played the calibration's offset from the filter's beat (taps.js).
//     The first kick waits for the first window that passes the gate;
//     from then on they never stop
//
// With record: true every input is logged with its arrival time (`now`),
// for session().
//
// SPDX-License-Identifier: GPL-3.0-only

import {BeatDetector} from './beats.js';
import {SampleWindow} from './window.js';
import {FS, analyse} from './signal.js';
import {createBeatFilter} from './beatfilter.js';
import {createFusion} from './fusion.js';
import {TapScore, Calibration} from './taps.js';

const UPDATE_MS = 1000;
const KEEP_MS = 9000;             // marks kept for the timeline
// Sessions: version 1 (the BeatFormer page) holds mean colours and cannot
// be replayed here; version 2 (ME-rPPG + POS) also holds POS's skin means,
// which replay ignores; version 3 holds ME-rPPG's output only (and, since
// the pinch, pinches 'p' and the offsets they set 'o'; meta.offset is the
// offset at the start)
export const SESSION_VERSION = 3;

export class Pipeline {
  constructor({record = false, filter: filterOptions = {}, offset = 0} = {}) {
    this.win = new SampleWindow();
    this.filter = createBeatFilter(filterOptions);
    this.fusion = createFusion(this.filter);
    this.beats = new BeatDetector();
    this.taps = new TapScore();
    this.calibration = new Calibration(offset);
    this.marks = {model: [], stream: [], kicks: [], taps: [], modelPeaks: [], streamBeats: []};
    this.lastUpdate = -Infinity;
    this.last = null;             // latest window: {model, gate, tEnd}
    this.face = false;
    this.solid = false;           // a window has passed the gate: the kicks have started
    this.log = record ? [] : null;
  }

  // One camera frame: capture time t; ME-rPPG's output for it, or null (no
  // face). Returns true when the window started over.
  sample(t, rppg, now) {
    this.log?.push(rppg === null ? {k: 's', now, t} : {k: 's', now, t, r: rppg});
    this.face = rppg !== null;
    const {added, restarted} = this.win.push(t, rppg);
    if (restarted) {
      this.beats.reset();
      this.fusion.restart();
    }
    for (const s of added) {
      const beat = this.beats.push(s.t, s.v);
      this.marks.stream.push([s.t, this.beats.y1]);
      if (beat) {
        this.marks.streamBeats.push(beat.tPeak);
        this.fusion.onStreamBeat(beat);
      }
    }
    if (this.win.full && t - this.lastUpdate >= UPDATE_MS) {
      this.lastUpdate = t;
      this.update();
    }
    return restarted;
  }

  // The window, into the fusion
  update() {
    const t0 = this.win.t[0], tEnd = this.win.t.at(-1);
    const model = analyse(this.win.modelSignal());
    const {gate, peaks} = this.fusion.onWindow({t0, tEnd, model});
    if (gate.good) this.beats.setRate(model.bpm);
    this.last = {model, gate, tEnd};
    this.solid ||= gate.good;
    this.marks.model = Array.from(model.filtered, (y, i) => [t0 + i * 1000 / FS, y]);
    this.marks.modelPeaks = peaks;
  }

  // Per display frame: the kicks to schedule. The filter runs on a clock
  // the offset behind, so a kick moved earlier is still committed in time
  advance(now) {
    const offset = this.calibration.offset, ticks = this.solid ? this.filter.advance(now - offset) : [];
    for (const tick of ticks) {
      this.calibration.beat(tick.tTick);
      tick.tPlay = tick.tTick + offset;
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

  tap(t, kind = 't') {
    this.log?.push({k: kind, now: t, t});
    this.taps.tap(t);
    this.marks.taps.push(t);
  }

  // A pinch at t: a tap that also calibrates. Returns the calibration's
  // {n, of, set}
  pinch(t) {
    this.tap(t, 'p');
    const run = this.calibration.pinch(t);
    if (run.set) this.log?.push({k: 'o', now: t, ms: this.calibration.offset});
    return run;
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
