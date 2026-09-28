// Tone.js adapter: the rate drives the transport, and each beat triggers
// an instrument. The engine never imports Tone.js; pass the namespace in.
//
//   await Tone.start();
//   const disconnect = connectTone(hr, Tone);

const RAMP_S = 0.5;
const LOOK_AHEAD_S = 0.02;

// rate: 'ibi' (fast, from beat intervals) or 'spectral' (stable)
// schedule: 'predicted' (on the next beat, needs A12) or 'arrival' (when
//   each beat is detected, beat_latency_ms late)
export function connectTone(hr, Tone, {instrument, rate = 'ibi', schedule = 'predicted', note = 'C1'} = {}) {
  const context = Tone.getContext();
  context.lookAhead = LOOK_AHEAD_S;
  hr.setAudioContext(context.rawContext);
  const synth = instrument ?? new Tone.MembraneSynth().toDestination();

  // Continuous: ramp the transport (or any Param) to the heart rate
  const onBpm = ({detail: d}) => {
    if (!d.reliable) return;
    const bpm = rate === 'ibi' && d.bpmIbi ? d.bpmIbi : d.bpm;
    Tone.getTransport().bpm.rampTo(bpm, RAMP_S);
  };

  // Discrete: one note per pulse, at the predicted time of the next beat
  const onBeat = ({detail: d}) => {
    if (!d.reliable) return;
    const now = Tone.now();
    let at = schedule === 'predicted' && d.tNextPredicted ? hr.toAudioTime(d.tNextPredicted) : now;
    if (at < now) {
      hr.perf.count('beat_late_count');
      at = now;
    }
    synth.triggerAttackRelease(note, '16n', at);
  };

  hr.perf.count('beat_late_count', 0);
  hr.addEventListener('bpm', onBpm);
  hr.addEventListener('beat', onBeat);
  return () => {
    hr.removeEventListener('bpm', onBpm);
    hr.removeEventListener('beat', onBeat);
  };
}
