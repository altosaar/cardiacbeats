// The heart's job: each beat plucks the next chosen string. Joins heart.js
// and sequence.js. A beat is known up to 0.4 s ahead, but what it plucks is
// settled only just before it must be sent, so a string let go at the last
// moment is not played. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

const DECIDE_MS = 120;           // before the sound must leave: room for some display frames that come late

export class Player {
  constructor(heart, sequence) {
    Object.assign(this, {heart, sequence, queue: []});
  }

  // Per display frame. delayMs: from the engine to the ear. Returns the
  // beats to send now: heart.js's, with sequence.js's {string, double, bloom}
  step(now, delayMs = 0) {
    this.queue.push(...this.heart.advance(now, delayMs));
    const out = [];
    while (this.queue.length && this.queue[0].t - now <= delayMs + DECIDE_MS) {
      const beat = this.queue.shift(), turn = this.sequence.beat();
      // The first beat of all is an event of its own
      out.push({...beat, ...turn, bloom: beat.first ? 0 : turn.bloom, strings: [...this.sequence.order]});
    }
    return out;
  }

  // The next beat not yet sent, for the light on its way to it: {string, t,
  // periodMs} or null. Half a slow beat is longer than beats are known
  // ahead, so until the next one is certain it is taken from the last
  get coming() {
    const last = this.heart.lastBeat, sure = this.queue[0];
    if (!last) return null;
    const periodMs = 60000 / last.bpm;
    return {t: sure?.t ?? last.t + periodMs, periodMs, string: this.sequence.next};
  }
}
