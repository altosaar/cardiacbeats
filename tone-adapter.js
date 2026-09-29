// Tone.js adapter: the rate drives the transport, and each tick of the beat
// clock triggers an instrument; with ?blink, blinks play a hi-hat. The
// engine never imports Tone.js; pass the namespace in.
//
//   await Tone.start();
//   const disconnect = connectTone(hr, Tone);
//   const disconnectHat = connectBlinks(hr, Tone);

const RAMP_S = 0.5;
const RAMP_EVERY_MS = 1000;
const MIN_CHANGE_BPM = 0.5;
const LOOK_AHEAD_S = 0.02;

// rate: 'ibi' (fast, from beat intervals) or 'spectral' (stable)
// schedule: 'predicted' (on the next beat, needs A12) or 'arrival' (when
//   each beat is detected, beat_latency_ms late); for clock=raw only. The
//   other clocks play their ticks at tPlay (Track Delay included).
export function connectTone(hr, Tone, {instrument, rate = 'ibi', schedule = 'predicted', note = 'C1'} = {}) {
  const context = Tone.getContext();
  context.lookAhead = LOOK_AHEAD_S;
  hr.setAudioContext(context.rawContext);
  const synth = instrument ?? new Tone.MembraneSynth().toDestination();

  // Continuous: ramp the transport (or any Param) to the heart rate. At
  // most once a second and only on a real change: the transport keeps every
  // automation event to count ticks, so 30 ramps a second grow the heap
  let lastRamp = -Infinity, lastBpm = 0;
  const onBpm = ({detail: d}) => {
    if (!d.reliable) return;
    const bpm = rate === 'ibi' && d.bpmIbi ? d.bpmIbi : d.bpm;
    if (d.tEmit - lastRamp < RAMP_EVERY_MS || Math.abs(bpm - lastBpm) < MIN_CHANGE_BPM) return;
    [lastRamp, lastBpm] = [d.tEmit, bpm];
    Tone.getTransport().bpm.rampTo(bpm, RAMP_S);
  };

  // Discrete: one note per pulse. raw (v2): at the predicted time of the
  // next beat, from each reliable beat
  const onBeat = ({detail: d}) => {
    if (!d.reliable || hr.flags.clock !== 'raw') return;
    const now = Tone.now();
    let at = schedule === 'predicted' && d.tNextPredicted ? hr.toAudioTime(d.tNextPredicted + hr.flags.trackDelayMs) : now;
    if (at < now) {
      hr.perf.count('beat_late_count');
      at = now;
    }
    synth.triggerAttackRelease(note, '16n', at);
  };
  // Other clocks: every tick, committed ahead of its time. One already due
  // is played now and counted
  const onTick = ({detail: d}) => {
    if (hr.flags.clock === 'raw') return;
    const now = context.rawContext.currentTime;
    const at = hr.toAudioTime(d.tPlay);
    if (at < now) hr.perf.count('tick_late_count');
    synth.triggerAttackRelease(note, '16n', Math.max(at, now));
  };

  hr.perf.count('beat_late_count', 0);
  hr.perf.count('tick_late_count', 0);
  hr.addEventListener('bpm', onBpm);
  hr.addEventListener('beat', onBeat);
  hr.addEventListener('tick', onTick);
  return () => {
    hr.removeEventListener('bpm', onBpm);
    hr.removeEventListener('beat', onBeat);
    hr.removeEventListener('tick', onTick);
  };
}

// Blinks (A16) as a closed hi-hat, played as soon as each close arrives (a
// blink cannot be predicted). A wink is pitched by side, so each eye is
// its own sound.
const HAT = {harmonicity: 5.1, modulationIndex: 32, resonance: 7000, octaves: 1.5,
  envelope: {attack: 0.001, decay: 0.04, release: 0.01}};
const HAT_HZ = {both: 600, left: 800, right: 450};

export function connectBlinks(hr, Tone, {hat} = {}) {
  hat ??= new Tone.MetalSynth(HAT).toDestination();
  hat.volume.value = -12;
  // A held wink and a new close can arrive together; the synth takes one
  // note at a time, so the second waits 10 ms
  let last = 0;
  const onBlink = ({detail: d}) => {
    if (d.type !== 'close') return;
    last = Math.max(Tone.now(), last + 0.01);
    hat.triggerAttackRelease(HAT_HZ[d.eyes], 0.04, last);
  };
  hr.addEventListener('blink', onBlink);
  return () => hr.removeEventListener('blink', onBlink);
}
