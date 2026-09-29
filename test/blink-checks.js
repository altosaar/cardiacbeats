// Blink detector checks (A16), shared by tier 1 (the synthetic eye traces)
// and tier 2 (painted blinks on the synthetic face). Pure.

// events: blink events ({type, eyes, t, tEmit}); truth: [{eyes, t0,
// tOpen}]; fps: the frame rate. A close is a hit if it is sent (tEmit, or
// the time named by `at`) within `frames` frames of the true onset (the
// first frame after the onset often shows too little of it), plus
// `holdFrames` for a wink (held a frame to tell it from a blink). Closes
// outside [from, to] are not scored. Returns the latencies, the wrong
// labels and the unmatched closes.
export function scoreBlinks(events, truth, fps, {at = 'tEmit', frames = 2, holdFrames = 1, slackMs = 5, from = -Infinity, to = Infinity} = {}) {
  events = events.map(e => ({...e, tEmit: e[at]}));
  const closes = events.filter(e => e.type === 'close' && e.t >= from && e.t <= to);
  const opens = events.filter(e => e.type === 'open');
  const used = new Set();
  const latency = [], openLatency = [], wrongEyes = [];
  let missed = 0, missedWinks = 0;
  for (const b of truth) {
    const lateMs = (b.eyes === 'both' ? frames : frames + holdFrames) * 1000 / fps + slackMs;
    const e = closes.find(c => !used.has(c) && c.tEmit >= b.t0 && c.tEmit <= b.t0 + lateMs);
    if (!e) {
      missed++;
      if (b.eyes !== 'both') missedWinks++;
      continue;
    }
    used.add(e);
    latency.push(e.tEmit - b.t0);
    if (e.eyes !== b.eyes) wrongEyes.push(`${b.eyes} as ${e.eyes} at ${(b.t0 / 1000).toFixed(1)} s`);
    const o = opens.find(o => o.t > e.t);
    if (o) openLatency.push(o.tEmit - b.tOpen);
  }
  const false_ = closes.filter(c => !used.has(c));
  return {n: truth.length, frames, holdFrames, latency, openLatency, missed, missedWinks, wrongEyes, falseAt: false_.map(c => c.tEmit), closes: closes.length, opens: opens.length};
}

const pct = (v, p) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN;
};

// Assertions: every blink found (or `minHit`), no false closes per minute
// over `maxFalsePerMin`, the right eyes, every close reopened
// known(check, score): the reason a failure is expected, if it is
export function checkBlinks(name, score, check, {minHit = 1, maxFalsePerMin = 0, minutes = 1, fps = 30, known = () => undefined} = {}) {
  const {n, frames, holdFrames, latency, openLatency, missed, wrongEyes, falseAt, closes, opens} = score;
  const hit = n ? (n - missed) / n : 1;
  check(`${name}: found ≥ ${Math.round(minHit * 100)} % of blinks within ${frames} frames${holdFrames ? ` (winks ${frames + holdFrames})` : ''}`, hit >= minHit,
    `${n - missed} of ${n}; latency p50 ${pct(latency, 0.5)?.toFixed(0)} ms, max ${Math.max(...latency, 0).toFixed(0)} ms at ${fps} Hz`, known('found', score));
  check(`${name}: false closes ≤ ${maxFalsePerMin} per minute`, falseAt.length / minutes <= maxFalsePerMin,
    `${falseAt.length}${falseAt.length ? ` at ${falseAt.slice(0, 5).map(t => (t / 1000).toFixed(1)).join(', ')} s` : ''} in ${minutes.toFixed(1)} min`, known('false', score));
  check(`${name}: blinks and winks name the right eyes`, wrongEyes.length === 0, wrongEyes.slice(0, 3).join('; ') || 'all', known('eyes', score));
  check(`${name}: every close reopens`, opens === closes, `${closes} closes, ${opens} opens; reopen p50 ${pct(openLatency, 0.5)?.toFixed(0)} ms after the true reopening`, known('reopens', score));
}
