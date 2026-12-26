// The instrument without its looks and sounds: hands and beats in, sparks
// flying, events out. main.js gives every event to the sound (mapping.js)
// and the picture (view.js) in the task it happens in. Pure module.
//
// SPDX-License-Identifier: GPL-3.0-only

import {Hands} from './hands.js';
import {Flight, CHIMES} from './flight.js';
import {Heart} from './heart.js';

export class Game {
  constructor(aspect = 16 / 9) { this.hands = new Hands(); this.flight = new Flight(aspect); this.heart = new Heart(); }

  get aspect() { return this.flight.aspect; }
  set aspect(a) { this.flight.aspect = a; }
  get held() { return this.hands.hands.filter(h => h.band); }

  // A camera frame's hands (hands.js). A launch is judged against the
  // heart (heart.js) and carries the id of its spark
  frame(t, frame) { return this.#launch(this.hands.push(t, frame, this.aspect)); }

  drop() { return this.hands.drop(); }

  // A beat known ahead (pulse.js), for the moment it lands
  beat(tick, now) {
    const events = this.heart.commit(tick, now);
    this.flight.settle = this.heart.settle;
    return events;
  }

  // A display frame, dt seconds after the last: what the sparks hit, then
  // one 'fly' {spark, speed, x, shot} for each still in the air
  step(dt) {
    const events = this.flight.step(dt);
    for (const s of this.flight.sparks) events.push({type: 'fly', spark: s.id, speed: this.flight.speed(s), x: s.x, shot: s.shot});
    return events;
  }

  #launch(events) {
    return events.flatMap(e => {
      if (e.type !== 'launch') return [e];
      const judged = this.heart.shoot(e.at), early = this.flight.launch({...e, ...judged}), s = this.flight.last;
      return [{...e, ...judged, spark: s.id, speed: this.flight.speed(s)}, ...early];
    });
  }
}

export {CHIMES};
