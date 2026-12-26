// The instrument without its looks and sounds: hands in, sparks flying,
// events out. main.js gives every event to the sound (mapping.js) and the
// picture (view.js) in the task it happens in. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {Hands} from './hands.js';
import {Flight, CHIMES} from './flight.js';

export class Game {
  constructor(aspect = 16 / 9) { this.hands = new Hands(); this.flight = new Flight(aspect); }

  get aspect() { return this.flight.aspect; }
  set aspect(a) { this.flight.aspect = a; }

  // A camera frame's hands (hands.js). A launch event carries the id of its spark
  frame(t, frame) { return this.#launch(this.hands.push(t, frame, this.aspect)); }

  drop() { return this.hands.drop(); }

  // A display frame, dt seconds after the last: what the sparks hit, then
  // one 'fly' {spark, speed, x, charged} for each still in the air
  step(dt) {
    const events = this.flight.step(dt);
    for (const s of this.flight.sparks) events.push({type: 'fly', spark: s.id, speed: this.flight.speed(s), x: s.x, charged: s.charged});
    return events;
  }

  #launch(events) {
    return events.flatMap(e => {
      if (e.type !== 'launch') return [e];
      const early = this.flight.launch(e), s = this.flight.last;
      return [{...e, spark: s.id, speed: this.flight.speed(s)}, ...early];
    });
  }
}

export {CHIMES};
