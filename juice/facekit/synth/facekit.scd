// SynthDefs of facekit (src/sound.js plays them on SuperSonic).
// Build: /Applications/SuperCollider.app/Contents/MacOS/sclang synth/facekit.scd
//
// Signal flow, by bus:
//   kick snare hat openhat clap rim ─► DRUMS ─► fk_bus (4:1 glue, parallel
//     saturation, the head's pan) ─► MIX;  each also ─► SEND
//   pocket layers, bell ─► MIX, SEND
//   shaker, bass ─► BED ─► fk_bus (ducked 6 dB by KEY) ─► MIX
//   SEND ─► fk_room (8-line feedback delay network, ducked by KEY) ─► MIX
//   kick's envelope ─► KEY
//   MIX ─► fk_master (tilt, low end mono, harmonics, limiter) ─► speakers
//
// No LocalBuf, LocalIn or LocalOut: SuperSonic has none; the room feeds
// back through private buses.
//
// Every one-shot takes: amp (linear), pan, tune (a ratio, ±1.5 %), color
// (0..1, the transient's and the noise's tint), vel (0..1, brightness),
// and gate: 0 steals the voice with a 5 ms fade.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var drums = 16, bed = 18, send = 20, key = 22, mix = 24, fb = 32;
var dir = thisProcess.nowExecutingPath.dirname +/+ "defs";
var write = { |name, func| SynthDef(name, func).writeDefFile(dir); ("wrote " ++ name).postln };
var cut = { |gate, rel = 0.005| EnvGen.ar(Env.asr(0, 1, rel, 0), gate, doneAction: 2) };
// An 808 cymbal's six oscillators
var metal = { |tune| Mix(Pulse.ar([205.3, 304.4, 369.6, 522.7, 540, 800] * 1.6 * tune, [0.5, 0.48, 0.5, 0.46, 0.5, 0.52])) / 6 };

// "Boh". Transient: a 2 ms click. Body: a sine falling 180 → 48 Hz in
// 60 ms, 250 ms long, driven. For laptop speakers, which play neither:
// its 4th to 6th harmonics (190 to 290 Hz), which follow the same fall
write.(\fk_kick, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.10, gate = 1|
  var hz = EnvGen.ar(Env([180, 48], [0.06], \exp)) * tune;
  var phase = Phasor.ar(0, hz * SampleDur.ir * 2pi, 0, 2pi);
  var env = EnvGen.ar(Env([0, 1, 0.7, 0], [0.0012, 0.06, 0.2], [0, -1, -3]));
  var body = (sin(phase) * env * vel.linlin(0, 1, 1.5, 2.8)).tanh * 0.62;
  var chest = (sin(phase * 4) + (sin(phase * 5) * 0.9) + (sin(phase * 6) * 0.6))
    * EnvGen.ar(Env.perc(0.002, 0.17, 1, -4)) * vel.linlin(0, 1, 0.6, 0.85);
  var click = BPF.ar(WhiteNoise.ar, color.linexp(0, 1, 2200, 4200), 0.8)
    * EnvGen.ar(Env([0, 1, 0], [0.0005, 0.002], [0, -3])) * vel.linlin(0, 1, 0.7, 1.5);
  var k = EnvGen.ar(Env([0, 1, 0], [0.004, 0.27], [1, 2]), doneAction: 2);
  var sig = Pan2.ar((body + chest + click) * amp * cut.(gate), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, HPF.ar(sig, 150) * wet);
  Out.ar(key, k * vel.linlin(0, 1, 0.5, 1));
});

// Two drum modes, the wires, and a 1 ms crack
write.(\fk_snare, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.22, gate = 1|
  var bend = EnvGen.ar(Env([1.35, 1], [0.018], \exp));
  var skin = (SinOsc.ar(185 * tune * bend) + (SinOsc.ar(330 * tune * 1.007 * bend, 0.4) * 0.7))
    * EnvGen.ar(Env.perc(0.001, 0.12, 1, -4)) * 0.62;
  var wires = LPF.ar(HPF.ar(WhiteNoise.ar, color.linexp(0, 1, 1200, 1900)), vel.linexp(0, 1, 5200, 12500))
    * EnvGen.ar(Env([0, 1, 0.45, 0], [0.001, 0.05, 0.13], [0, -2, -3])) * vel.linlin(0, 1, 0.42, 0.72);
  var crack = HPF.ar(WhiteNoise.ar, 2500) * EnvGen.ar(Env([0, 1, 0], [0.0004, 0.001])) * vel.linlin(0, 1, 0.4, 0.9);
  var life = EnvGen.ar(Env([1, 1], [0.2]), doneAction: 2);
  var sig = Pan2.ar(((skin + wires) * 1.3).tanh + crack * amp * life * cut.(gate), pan, 1.414);
  sig = HPF.ar(sig, 110);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// "Ts"
write.(\fk_hat, { |amp = 0.4, pan = 0, tune = 1, color = 0.5, vel = 0.6, wet = 0.07, gate = 1|
  var sig = HPF.ar(BPF.ar(metal.(tune), color.linexp(0, 1, 8200, 10500), 0.5, 3) + WhiteNoise.ar(0.22), vel.linexp(0, 1, 7600, 5600));
  var tick = HPF.ar(WhiteNoise.ar, 5000) * EnvGen.ar(Env.perc(0.0005, 0.003)) * 0.6;
  sig = (sig * EnvGen.ar(Env.perc(0.001, 0.045, 1, -4), doneAction: 2)) + tick;
  sig = Pan2.ar(sig * amp * cut.(gate), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// "Tss": rings for 600 ms, until the eye opens (gate 0: choked in 25 ms)
write.(\fk_openhat, { |amp = 0.4, pan = 0, tune = 1, color = 0.5, vel = 0.6, wet = 0.12, gate = 1|
  var sig = HPF.ar(BPF.ar(metal.(tune), color.linexp(0, 1, 8000, 10000), 0.5, 3) + WhiteNoise.ar(0.25), vel.linexp(0, 1, 7000, 5200));
  var tick = HPF.ar(WhiteNoise.ar, 5000) * EnvGen.ar(Env.perc(0.0005, 0.004)) * 0.6;
  sig = (sig * EnvGen.ar(Env([0, 1, 0.55, 0], [0.001, 0.08, 0.52], [0, -2, -2]), doneAction: 2)) + tick;
  sig = Pan2.ar(sig * amp * cut.(gate, 0.025), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// Four pairs of hands: bursts gap seconds apart (each a little off: f1..f3,
// from the page), then the tail
write.(\fk_clap, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.4, gate = 1,
    f1 = 0.009, f2 = 0.018, f3 = 0.027|
  var burst = { |at, level| EnvGen.ar(Env([0, 0, 1, 0], [at, 0.0008, 0.008], [0, 0, -4])) * level };
  var env = burst.(0, 1) + burst.(f1, 0.8) + burst.(f2, 0.9)
    + EnvGen.ar(Env([0, 0, 1, 0], [f3, 0.0008, 0.2], [0, 0, -6]), doneAction: 2);
  var noise = WhiteNoise.ar;
  var sig = BPF.ar(noise, color.linexp(0, 1, 1080, 1330) * tune, 0.55, 2.4)
    + (HPF.ar(noise, 3500) * vel.linlin(0, 1, 0.06, 0.3));
  sig = Pan2.ar((sig * env).tanh * amp * cut.(gate), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// "Tok": two resonances struck by a click
write.(\fk_rim, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.16, gate = 1|
  var env = EnvGen.ar(Env.perc(0.001, 0.06, 1, -5), doneAction: 2);
  var hit = EnvGen.ar(Env.perc(0.0004, 0.002)) * WhiteNoise.ar;
  var sig = (SinOsc.ar(1700 * tune, 0.3) * env * vel.linlin(0, 1, 0.5, 0.8)) + (SinOsc.ar(480 * tune, 0.3) * env * 0.65)
    + (BPF.ar(hit, color.linexp(0, 1, 2600, 4200), 0.7) * 1.6);
  sig = Pan2.ar((sig * 1.4).tanh * amp * cut.(gate), pan, 1.414);
  sig = HPF.ar(sig, 250);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// In the pocket: what a hit gains. The kick: a sub drop with a longer tail,
// and two octaves up a quiet copy that small speakers play
write.(\fk_pocket_kick, { |amp = 0.3, pan = 0, tune = 1, gate = 1|
  var hz = EnvGen.ar(Env([98, 41.2], [0.45], \exp)) * tune;
  var env = EnvGen.ar(Env([0, 1, 0.6, 0], [0.012, 0.15, 0.55], [2, -1, -3]), doneAction: 2);
  var sig = (SinOsc.ar(hz) * 1.6).tanh + (SinOsc.ar(hz * 4) * 0.22 * env) + (SinOsc.ar(hz * 6) * 0.1 * env);
  sig = Pan2.ar(sig * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig);
  Out.ar(send, HPF.ar(sig, 150) * 0.3);
});

// The snare and the clap: a bright burst, nearly all of it into the room
write.(\fk_pocket_snare, { |amp = 0.3, pan = 0, tune = 1, gate = 1|
  var env = EnvGen.ar(Env.perc(0.002, 0.16, 1, -3), doneAction: 2);
  var sig = Pan2.ar(HPF.ar(BPF.ar([PinkNoise.ar, PinkNoise.ar].sum, 4200 * tune, 0.9, 2), 1500) * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig * 0.25);
  Out.ar(send, sig * 1.6);
});

// The hats and the rim: a shimmer, high partials in A that flicker as they fade
write.(\fk_pocket_hat, { |amp = 0.3, pan = 0, tune = 1, gate = 1|
  var env = EnvGen.ar(Env.perc(0.004, 0.5, 1, -4), doneAction: 2);
  var hz = [3520, 5274, 7040, 7902] * (tune - 1 * 0.2 + 1);
  var sig = Mix(SinOsc.ar(hz) * LFNoise2.kr([13, 17, 19, 23]).range(0.2, 1) * [0.5, 0.4, 0.3, 0.2]);
  sig = Pan2.ar(sig * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig * 0.7);
  Out.ar(send, sig * 0.6);
});

// The streak's rising note: a small struck bell
write.(\fk_bell, { |midi = 69, amp = 0.2, pan = 0, gate = 1|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env.perc(0.0015, 0.6, 1, -5), doneAction: 2);
  var sig = SinOsc.ar(hz + (SinOsc.ar(hz * 3) * hz * EnvGen.ar(Env.perc(0.001, 0.09, 1.2, -5)))) + (SinOsc.ar(hz * 2.003) * 0.3 * env);
  sig = Pan2.ar(sig * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.5);
});

// The bed
write.(\fk_shaker, { |amp = 0.05, pan = 0.25, color = 0.5|
  var env = EnvGen.ar(Env([0, 1, 0], [0.018, 0.06], [2, -3]), doneAction: 2);
  var sig = BPF.ar(WhiteNoise.ar, color.linexp(0, 1, 5600, 7200), 0.6) * env * amp;
  Out.ar(bed, Pan2.ar(sig, pan, 1.414));
  Out.ar(send, Pan2.ar(sig, pan, 1.414) * 0.1);
});

write.(\fk_bass, { |midi = 33, amp = 0.1, fifth = 0, dur = 1.9|
  var env = EnvGen.ar(Env([0, 1, 0.65, 0], [0.012, 0.25, dur], [2, -2, -3]), doneAction: 2);
  var note = { |hz| (SinOsc.ar(hz) * 1.9).tanh + (SinOsc.ar(hz * 2) * 0.35) + (SinOsc.ar(hz * 4) * 0.16 * env) + (SinOsc.ar(hz * 5) * 0.07 * env) };
  var sig = note.(midi.midicps) + (note.((midi + 7.02).midicps) * fifth * 0.6);
  Out.ar(bed, (sig * env * amp) ! 2);
});

// A small bright drum room, 0.6 s. near (0..1, the lean) makes it smaller,
// shorter and quieter
write.(\fk_room, { |near = 0.3, amp = 0.9|
  var n = Lag.kr(near, 0.12), size = Lag2.kr(near, 0.5).linlin(0, 1, 1.15, 0.55);
  var times = [0.0113, 0.0137, 0.0161, 0.0191, 0.0223, 0.0251, 0.0283, 0.0317];
  var t60 = n.linexp(0, 1, 0.8, 0.22);
  var in = DelayN.ar(LeakDC.ar(In.ar(send, 2)), 0.02, 0.008), k = In.ar(key, 1), lines, h, out;
  [0.0031, 0.0053, 0.0079].do { |a| in = AllpassN.ar(in, 0.02, [a, a * 1.09], 0.04) };
  lines = InFeedback.ar(fb, 8).collect { |x, i|
    // The bus itself delays by one block
    var time = (times[i] * size) - ControlDur.ir;
    HPF.ar(LPF.ar(DelayC.ar(x, 0.05, time), 8500), 120) * (0.001 ** (times[i] * size / t60)) };
  h = lines;
  [1, 2, 4].do { |s| h = 8.collect { |i| if((i & s) == 0) { h[i] + h[i + s] } { h[i - s] - h[i] } } };
  Out.ar(fb, ((h * 8.sqrt.reciprocal) + in.wrapExtend(8)).softclip);
  out = [lines[0] + lines[2] + lines[4] + lines[6], lines[1] + lines[3] + lines[5] + lines[7]] * 0.45;
  Out.ar(mix, out * (k * -6).dbamp * n.linexp(0, 1, 1, 0.3) * amp);
});

// The drum bus: 4:1 with 10 ms of attack, so transients pass; a driven copy
// beside it, more of it the nearer you lean; the head's turn as the pan
write.(\fk_bus, { |pan = 0, near = 0.3|
  var n = Lag.kr(near, 0.06), p = Lag.kr(pan, 0.04), k = In.ar(key, 1);
  var in = In.ar(drums, 2), sig = in;
  var level = LagUD.ar(in.abs.sum * 0.5, 0.01, 0.12).max(1e-5).ampdb;
  sig = sig * ((level + 13).max(0) * -0.75).dbamp * 1.5;
  sig = sig + (HPF.ar((in * 5).tanh, 160) * n.linlin(0, 1, 0.05, 0.16));
  sig = sig * n.linlin(0, 1, 0.92, 1.15);
  Out.ar(mix, Balance2.ar(sig[0], sig[1], p, 1.414) + (In.ar(bed, 2) * (k * -6).dbamp));
});

// Tilt (the head's turn, −1 dark left, 1 bright right); one centred low
// end; harmonics of what small speakers cannot play; soft clip; limiter.
// The limiter looks ahead 1 ms and so delays all by 2 ms
write.(\fk_master, { |tilt = 0, gain = 1, amp = 1, ceiling = -3|
  var t = Lag.kr(tilt, 0.05);
  var sig = HPF.ar(In.ar(mix, 2), 30) * gain, mid, side, low;
  sig = BHiShelf.ar(BLowShelf.ar(sig, 260, 1, t * -3), 2400, 1, t * 8);
  mid = sig.sum * 0.5;
  side = HPF.ar((sig[0] - sig[1]) * 0.5, 150);
  low = LPF.ar(mid, 110);
  mid = mid + (LPF.ar(HPF.ar((low * 4).tanh, 200), 1200) * 0.3);
  sig = [mid + side, mid - side];
  // The air above 15 kHz, clipped, would peak between the samples
  sig = LPF.ar((sig * 0.9).tanh / 0.9, 15000);
  sig = Limiter.ar(LeakDC.ar(sig), ceiling.dbamp, 0.001).clip2(ceiling.dbamp);
  Out.ar(0, sig * Lag.kr(amp, 0.1));
});

0.exit;
)
