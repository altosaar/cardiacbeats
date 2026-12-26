// SynthDefs of pulsekit (src/sound.js plays them on SuperSonic). The drums
// are facekit's; new here: pk_heart, pk_tom, pk_crash, pk_listen, pk_wah.
// Build: /Applications/SuperCollider.app/Contents/MacOS/sclang synth/pulsekit.scd
//
// Signal flow, by bus:
//   snare hat openhat clap rim tom ─► DRUMS ─► pk_bus (4:1 glue, parallel
//     saturation, the head's pan) ─► MIX;  each also ─► SEND
//   pocket layers, bell, crash, the heart's two thumps ─► MIX, SEND
//   shaker, bass, the heart's tail, listen ─► WAH ─► pk_wah (the mouth's
//     filter; ducked 6 dB by KEY) ─► MIX, SEND
//   SEND ─► pk_room (8-line feedback delay network, ducked by KEY) ─► MIX
//   the heart's envelope ─► KEY
//   MIX ─► pk_master (tilt, low end mono, harmonics, limiter) ─► speakers
//
// No LocalBuf, LocalIn or LocalOut: SuperSonic has none; the room feeds
// back through private buses.
//
// Every one-shot of the face takes: amp (linear), pan, tune (a ratio, ±1.5 %), color
// (0..1, the transient's and the noise's tint), vel (0..1, brightness),
// and gate: 0 steals the voice with a 5 ms fade.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var drums = 16, wah = 18, send = 20, key = 22, mix = 24, fb = 32;
var dir = thisProcess.nowExecutingPath.dirname +/+ "defs";
var write = { |name, func| SynthDef(name, func).writeDefFile(dir); ("wrote " ++ name).postln };
var cut = { |gate, rel = 0.005| EnvGen.ar(Env.asr(0, 1, rel, 0), gate, doneAction: 2) };
// An 808 cymbal's six oscillators
var metal = { |tune| Mix(Pulse.ar([205.3, 304.4, 369.6, 522.7, 540, 800] * 1.6 * tune, [0.5, 0.48, 0.5, 0.46, 0.5, 0.52])) / 6 };

// The heartbeat as a kick drum. "Lub": a 2 ms click, a sine falling 180 → 50
// Hz in 60 ms, and its 4th to 6th harmonics for laptop speakers. "Dub": a
// softer, rounder thump gap seconds later (0.3 of a beat), at the level dub.
// The tail: a driven low A that goes through the mouth's filter. conf (0..1,
// how sure the beat is): an unsure beat has no click, less drive, less level.
// Stamped ahead: it lands on the predicted beat
write.(\pk_heart, { |amp = 0.3, conf = 1, gap = 0.25, dub = 0.4, tune = 1, color = 0.5, tail = 0.5, wet = 0.08|
  var c = conf.clip(0, 1);
  var hz = EnvGen.ar(Env([c.linlin(0, 1, 105, 180), 50], [0.06], \exp)) * tune;
  var phase = Phasor.ar(0, hz * SampleDur.ir * 2pi, 0, 2pi);
  var env = EnvGen.ar(Env([0, 1, 0.7, 0], [c.linlin(0, 1, 0.006, 0.0012), 0.06, 0.2], [0, -1, -3]));
  var lub = (sin(phase) * env * c.linlin(0, 1, 1.1, 2.6)).tanh * 0.62;
  var chest = (sin(phase * 4) + (sin(phase * 5) * 0.9) + (sin(phase * 6) * 0.6))
    * EnvGen.ar(Env.perc(c.linlin(0, 1, 0.008, 0.002), 0.17, 1, -4)) * c.linlin(0, 1, 0.3, 0.8);
  var click = BPF.ar(WhiteNoise.ar, color.linexp(0, 1, 2200, 4200), 0.8)
    * EnvGen.ar(Env([0, 1, 0], [0.0005, 0.002], [0, -3])) * c.linlin(0.3, 1, 0, 1.3);
  // The second sound of a heart is higher and shorter
  var dubHz = EnvGen.ar(Env([118, 118, 64], [gap, 0.07], \exp)) * tune;
  var dubPhase = Phasor.ar(0, dubHz * SampleDur.ir * 2pi, 0, 2pi);
  var dubEnv = EnvGen.ar(Env([0, 0, 1, 0], [gap, 0.005, 0.15], [0, 2, -4]));
  var second = ((sin(dubPhase) * 1.5).tanh * 0.6 + (sin(dubPhase * 3) * 0.5) + (sin(dubPhase * 4) * 0.35)) * dubEnv * dub;
  var hum = LPF.ar(Saw.ar([55, 110.3] * tune, [0.6, 0.5]).sum, 3800) * EnvGen.ar(Env([0, 1, 0], [0.02, 0.42], [1, -3])) * tail;
  var k = EnvGen.ar(Env([0, 1, 0], [0.004, 0.27], [1, 2]));
  var life = EnvGen.ar(Env([1, 1], [(gap + 0.2).max(0.46)]), doneAction: 2);
  var sig = (lub + chest + click + second) * amp * c.linlin(0, 1, 0.55, 1) * life;
  sig = LPF.ar(sig, c.linexp(0, 1, 320, 14000));
  Out.ar(mix, sig ! 2);
  Out.ar(send, HPF.ar(sig, 150) * wet ! 2);
  Out.ar(wah, hum * amp * c.linlin(0, 1, 0.5, 1) ! 2);
  Out.ar(key, k * c.linlin(0, 1, 0.5, 1));
});

// A tom, tuned: wide (0..1, how far the mouth is open) lowers it from D4 to
// D3 (hz to hz / 2) while it still rings, so the pitch follows the mouth
write.(\pk_tom, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.2, gate = 1, hz = 293.7, wide = 0.5|
  var f = hz * (2 ** Lag.kr(wide, 0.03).neg) * tune * EnvGen.ar(Env([1.7, 1], [0.045], \exp));
  var env = EnvGen.ar(Env.perc(0.0015, 0.38, 1, -4), doneAction: 2);
  var skin = (SinOsc.ar(f) * vel.linlin(0, 1, 1.1, 1.9)).tanh + (SinOsc.ar(f * 1.59, 0.3) * 0.3 * env) + (SinOsc.ar(f * 2.14) * 0.16 * env);
  var stick = BPF.ar(WhiteNoise.ar, color.linexp(0, 1, 1500, 3000), 0.8) * EnvGen.ar(Env.perc(0.0005, 0.006)) * vel.linlin(0, 1, 0.5, 1.2);
  var sig = Pan2.ar(((skin * env * 0.8) + stick) * amp * cut.(gate), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// The first beat, and a streak's start
write.(\pk_crash, { |amp = 0.12, pan = 0, tune = 1, decay = 2.4|
  var env = EnvGen.ar(Env([0, 1, 0.45, 0], [0.001, 0.25, decay], [0, -2, -4]), doneAction: 2);
  var bright = EnvGen.ar(Env([13000, 9000, 4200], [0.3, decay], \exp));
  var side = { HPF.ar(BPF.ar(metal.(tune * 1.5), 9000, 0.8, 2) + (metal.(tune * 2.03) * 0.4) + WhiteNoise.ar(0.4), 2600) };
  var sig = Balance2.ar(LPF.ar(side.(), bright), LPF.ar(side.(), bright), pan, 1.414) * env * amp;
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.4);
});

// Two drum modes, the wires, and a 1 ms crack
write.(\pk_snare, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.22, gate = 1|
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
write.(\pk_hat, { |amp = 0.4, pan = 0, tune = 1, color = 0.5, vel = 0.6, wet = 0.07, gate = 1|
  var sig = HPF.ar(BPF.ar(metal.(tune), color.linexp(0, 1, 8200, 10500), 0.5, 3) + WhiteNoise.ar(0.22), vel.linexp(0, 1, 7600, 5600));
  var tick = HPF.ar(WhiteNoise.ar, 5000) * EnvGen.ar(Env.perc(0.0005, 0.003)) * 0.6;
  sig = (sig * EnvGen.ar(Env.perc(0.001, 0.045, 1, -4), doneAction: 2)) + tick;
  sig = Pan2.ar(sig * amp * cut.(gate), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// "Tss": rings for 600 ms, until the eye opens (gate 0: choked in 25 ms)
write.(\pk_openhat, { |amp = 0.4, pan = 0, tune = 1, color = 0.5, vel = 0.6, wet = 0.12, gate = 1|
  var sig = HPF.ar(BPF.ar(metal.(tune), color.linexp(0, 1, 8000, 10000), 0.5, 3) + WhiteNoise.ar(0.25), vel.linexp(0, 1, 7000, 5200));
  var tick = HPF.ar(WhiteNoise.ar, 5000) * EnvGen.ar(Env.perc(0.0005, 0.004)) * 0.6;
  sig = (sig * EnvGen.ar(Env([0, 1, 0.55, 0], [0.001, 0.08, 0.52], [0, -2, -2]), doneAction: 2)) + tick;
  sig = Pan2.ar(sig * amp * cut.(gate, 0.025), pan, 1.414);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// Four pairs of hands: bursts gap seconds apart (each a little off: f1..f3,
// from the page), then the tail
write.(\pk_clap, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.4, gate = 1,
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
write.(\pk_rim, { |amp = 0.5, pan = 0, tune = 1, color = 0.5, vel = 0.7, wet = 0.16, gate = 1|
  var env = EnvGen.ar(Env.perc(0.001, 0.06, 1, -5), doneAction: 2);
  var hit = EnvGen.ar(Env.perc(0.0004, 0.002)) * WhiteNoise.ar;
  var sig = (SinOsc.ar(1700 * tune, 0.3) * env * vel.linlin(0, 1, 0.5, 0.8)) + (SinOsc.ar(480 * tune, 0.3) * env * 0.65)
    + (BPF.ar(hit, color.linexp(0, 1, 2600, 4200), 0.7) * 1.6);
  sig = Pan2.ar((sig * 1.4).tanh * amp * cut.(gate), pan, 1.414);
  sig = HPF.ar(sig, 250);
  Out.ar(drums, sig);
  Out.ar(send, sig * wet);
});

// In the pocket: what a hit gains. The tom: a sub drop with a longer tail,
// and two octaves up a quiet copy that small speakers play
write.(\pk_pocket_tom, { |amp = 0.3, pan = 0, tune = 1, gate = 1|
  var hz = EnvGen.ar(Env([98, 41.2], [0.45], \exp)) * tune;
  var env = EnvGen.ar(Env([0, 1, 0.6, 0], [0.012, 0.15, 0.55], [2, -1, -3]), doneAction: 2);
  var sig = (SinOsc.ar(hz) * 1.6).tanh + (SinOsc.ar(hz * 4) * 0.22 * env) + (SinOsc.ar(hz * 6) * 0.1 * env);
  sig = Pan2.ar(sig * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig);
  Out.ar(send, HPF.ar(sig, 150) * 0.3);
});

// The snare and the clap: a bright burst, nearly all of it into the room
write.(\pk_pocket_snare, { |amp = 0.3, pan = 0, tune = 1, gate = 1|
  var env = EnvGen.ar(Env.perc(0.002, 0.16, 1, -3), doneAction: 2);
  var sig = Pan2.ar(HPF.ar(BPF.ar([PinkNoise.ar, PinkNoise.ar].sum, 4200 * tune, 0.9, 2), 1500) * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig * 0.25);
  Out.ar(send, sig * 1.6);
});

// The hats and the rim: a shimmer, high partials in A that flicker as they fade
write.(\pk_pocket_hat, { |amp = 0.3, pan = 0, tune = 1, gate = 1|
  var env = EnvGen.ar(Env.perc(0.004, 0.5, 1, -4), doneAction: 2);
  var hz = [3520, 5274, 7040, 7902] * (tune - 1 * 0.2 + 1);
  var sig = Mix(SinOsc.ar(hz) * LFNoise2.kr([13, 17, 19, 23]).range(0.2, 1) * [0.5, 0.4, 0.3, 0.2]);
  sig = Pan2.ar(sig * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig * 0.7);
  Out.ar(send, sig * 0.6);
});

// The streak's rising note: a small struck bell
write.(\pk_bell, { |midi = 69, amp = 0.2, pan = 0, gate = 1|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env.perc(0.0015, 0.6, 1, -5), doneAction: 2);
  var sig = SinOsc.ar(hz + (SinOsc.ar(hz * 3) * hz * EnvGen.ar(Env.perc(0.001, 0.09, 1.2, -5)))) + (SinOsc.ar(hz * 2.003) * 0.3 * env);
  sig = Pan2.ar(sig * env * amp * cut.(gate), pan, 1.414);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.5);
});

// The bed. sharp: the tight feel's shorter, brighter stroke
write.(\pk_shaker, { |amp = 0.05, pan = 0.25, color = 0.5, sharp = 0|
  var env = EnvGen.ar(Env([0, 1, 0], [sharp.linlin(0, 1, 0.018, 0.008), sharp.linlin(0, 1, 0.06, 0.04)], [2, -3]), doneAction: 2);
  var sig = BPF.ar(WhiteNoise.ar, color.linexp(0, 1, 5600, 7200), 0.6) * env * amp;
  Out.ar(wah, Pan2.ar(sig, pan, 1.414));
});

// Round when the mouth is shut; its saws are what the open mouth uncovers
write.(\pk_bass, { |midi = 33, amp = 0.1, fifth = 0, dur = 1.9|
  var env = EnvGen.ar(Env([0, 1, 0.65, 0], [0.012, 0.25, dur], [2, -2, -3]), doneAction: 2);
  var note = { |hz| (SinOsc.ar(hz) * 1.9).tanh + (SinOsc.ar(hz * 2) * 0.35) + (LPF.ar(Saw.ar(hz * [0.997, 2.004], [0.65, 0.5]).sum, 5000) * env) };
  var sig = note.(midi.midicps) + (note.((midi + 7.02).midicps) * fifth * 0.6);
  Out.ar(wah, (sig * env * amp) ! 2);
});

// While the heart is being read: a held fifth that climbs an octave as the
// window fills (progress 0..1), with a slow flutter. It goes through the
// mouth's filter, so the mouth has something to shape before the first beat
write.(\pk_listen, { |amp = 0.03, progress = 0, gate = 1|
  var p = Lag.kr(progress, 0.6), f = 110 * (2 ** p);
  var env = EnvGen.kr(Env.asr(1.2, 1, 0.5, [2, -3]), gate, doneAction: 2);
  var flutter = SinOsc.kr(p.linexp(0, 1, 2, 6)).range(0.45, 1);
  var sig = [Saw.ar(f * [1, 1.502, 2.003], [0.5, 0.35, 0.2]).sum, Saw.ar(f * [1.004, 1.498, 1.997], [0.5, 0.35, 0.2]).sum];
  sig = sig + (BPF.ar(PinkNoise.ar ! 2, f * 8, 0.3) * 1.2);
  Out.ar(wah, sig * flutter * env * Lag.kr(amp, 0.4));
});

// The mouth's filter over the bed and the heart's tail. mouth 0: only what is
// under 250 Hz, and the shaker's hiss kept small; 1: open to 7 kHz, two
// formants going from "oo" to "ah" with a resonant edge
write.(\pk_wah, { |mouth = 0|
  var m = Lag.kr(mouth, 0.025), k = In.ar(key, 1), in = In.ar(wah, 2);
  var body = RLPF.ar(in, m.linexp(0, 1, 250, 6500), m.linlin(0, 1, 0.9, 0.55));
  var vowel = BPF.ar(in, m.linexp(0, 1, 330, 820), 0.22, 2) + BPF.ar(in, m.linexp(0, 1, 760, 1350), 0.16, 1.7);
  var hiss = HPF.ar(in, 4500) * m.linlin(0, 1, 0.75, 1.1);
  var sig = (body * m.linlin(0, 1, 1, 1.1)) + (vowel * m.linlin(0, 1, 0.12, 2)) + hiss;
  sig = sig * (k * -6).dbamp;
  Out.ar(mix, sig);
  Out.ar(send, HPF.ar(sig, 200) * 0.12);
});

// A small bright drum room. long (0..1): 0.6 s to 1.9 s and larger, for the
// half-time feel; amp: near nothing until there is a heartbeat
write.(\pk_room, { |long = 0, amp = 0.9|
  var n = Lag.kr(long, 0.5), size = Lag2.kr(long, 0.8).linlin(0, 1, 1, 1.4);
  var times = [0.0113, 0.0137, 0.0161, 0.0191, 0.0223, 0.0251, 0.0283, 0.0317];
  var t60 = n.linexp(0, 1, 0.6, 1.9);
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
  Out.ar(mix, out * (k * -6).dbamp * n.linlin(0, 1, 0.62, 0.8) * Lag.kr(amp, 0.05));
});

// The drum bus: 4:1 with 10 ms of attack, so transients pass; a driven copy
// beside it; the head's turn as the pan
write.(\pk_bus, { |pan = 0|
  var p = Lag.kr(pan, 0.04), in = In.ar(drums, 2), sig = in;
  var level = LagUD.ar(in.abs.sum * 0.5, 0.01, 0.12).max(1e-5).ampdb;
  sig = sig * ((level + 13).max(0) * -0.75).dbamp * 1.5;
  sig = sig + (HPF.ar((in * 5).tanh, 160) * 0.09);
  Out.ar(mix, Balance2.ar(sig[0], sig[1], p, 1.414));
});

// Tilt (the head's turn, −1 dark left, 1 bright right); one centred low
// end; harmonics of what small speakers cannot play; soft clip; limiter.
// The limiter looks ahead 1 ms and so delays all by 2 ms
write.(\pk_master, { |tilt = 0, gain = 1.15, amp = 1, ceiling = -3|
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
