// SynthDefs of twang (src/mapping.js says what to play, src/sound.js plays
// it on SuperSonic).
// Build, from the repository's root:
//   /Applications/SuperCollider.app/Contents/MacOS/sclang juice/twang/synth/twang.scd
//
// Signal flow, by bus:
//   every sound ─► MIX (dry) and SEND
//   snap's thump ─► KEY, which ducks the reverb 4 dB for 150 ms
//   SEND ─► tw_verb (25 ms predelay, 8-line feedback delay network) ─► MIX
//   MIX ─► tw_master (30 Hz high-pass, mono low end, compressor,
//     look-ahead limiter at −3 dBFS) ─► speakers
//
// Every one-shot has a gate: 0 fades it out in 5 ms (voice stealing) and
// frees it. The held ones (tw_band, tw_fly) release on it.
//
// No LocalBuf, LocalIn or LocalOut (SuperSonic ignores them): the reverb
// feeds back through private buses.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var send = 20, key = 22, mix = 24, fb = 32;
var dir = thisProcess.nowExecutingPath.dirname +/+ "defs";
var write = { |name, func| SynthDef(name, func).writeDefFile(dir); ("wrote " ++ name).postln };

// Out to the mix and the reverb, through the stealing fade
var out = { |sig, gate, wet|
  sig = sig * EnvGen.ar(Env.cutoff(0.005, 1, \lin), gate, doneAction: 2);
  Out.ar(mix, sig);
  Out.ar(send, sig * wet);
};
var cents = { |c| (c * 0.01).midiratio };

// The band's pitch: E2 to E4 over the pull (0..1), steeper toward the end.
// mapping.js has the same curve (bandHz) for the snap to start from
var bandHz = { |pull| (40 + (24 * (pull ** 1.6))).midicps };

// One small bell: a sine with a fast octave-and-a-bit partial
var bell = { |hz, env, bright|
  (SinOsc.ar(hz) + (SinOsc.ar(hz * 2.76, 0, bright) * env)) * env.squared };

// The pinch: a tick (noise, 1 ms up, 8 ms down), E6 for 30 ms, and a
// rubbery "bip" sweeping up under it
write.(\tw_catch, { |midi = 88, amp = 0.3, pan = 0, tone = 1, gate = 1|
  var hz = midi.midicps;
  var tick = BPF.ar(WhiteNoise.ar, 5200 * tone * Rand(0.9, 1.1), 0.6) * EnvGen.ar(Env.perc(0.001, 0.008, 1, -6)) * 1.6;
  var ping = (SinOsc.ar(hz) + SinOsc.ar(hz * 2.01, 0, 0.3)) * EnvGen.ar(Env.perc(0.001, 0.035, 1, -4)) * 0.7;
  var bip = SinOsc.ar(EnvGen.ar(Env([hz / 8, hz / 2.6], [0.045], \exp)));
  bip = (bip * 1.8).tanh * EnvGen.ar(Env([0, 1, 0], [0.003, 0.06], [0, -2])) * 0.5;
  Line.kr(0, 0, 0.15, doneAction: 2);
  out.(Pan2.ar((tick + ping + bip) * amp, pan), gate, 0.25);
});

// The band, held while pulling: a rubber creak. pull 0..1 sets the pitch,
// the grain's rate (8 to 40 Hz) and the brightness; speed 0..1 (how fast
// it is being stretched) sets most of the level, so a still band is nearly
// quiet; strain 0..1 brings a 14 Hz tremolo; charge an octave of shimmer.
// gate 0 releases it over rel seconds
write.(\tw_band, { |pull = 0, speed = 0, strain = 0, charge = 0, pan = 0, amp = 0.3, rel = 0.015, gate = 1|
  var p = Lag.kr(pull.clip(0, 1), 0.035), s = LagUD.kr(speed.clip(0, 1), 0.03, 0.14);
  var st = Lag.kr(strain, 0.05), ch = Lag.kr(charge, 0.06);
  var hz = bandHz.(K2A.ar(p)) * cents.(LFNoise2.kr(7, 14 + (st * 16)));
  // Stick and slip: held random steps, faster as it tightens, their edges
  // rounded to 2 ms so they rub and do not click
  var rate = p.linexp(0, 1, 8, 40);
  var grain = Lag.ar(LFNoise0.ar(rate * 2).range(0.12, 1) * LFPulse.ar(rate * [1, 1.37], 0, 0.62).range(0.35, 1).mean, 0.002);
  var raw = Saw.ar(hz * [1, 1.006]).mean + Pulse.ar(hz * 0.998, 0.28 + (0.12 * grain), 0.7) + (PinkNoise.ar(0.35) * grain);
  var centre = (hz * p.linlin(0, 1, 3.2, 7) * (0.8 + (0.45 * grain))).clip(150, 9000);
  var sig = BPF.ar(raw, centre, 0.32, 1.6) + (RLPF.ar(raw, (centre * 1.3).clip(150, 12000), 0.3) * 0.45);
  var trem = 1 - (st * 0.75 * SinOsc.kr(14).range(0, 1));
  var level = (0.05 + (0.95 * s) + (0.3 * st)) * p.linlin(0, 1, 0.75, 1.1);
  sig = (sig * 1.4).tanh * grain.linlin(0, 1, 0.25, 1);
  sig = sig + (SinOsc.ar(hz * [4, 6.01], 0, [0.35, 0.2]).sum * ch * SinOsc.kr(14).range(0.1, 1) * 0.6);
  sig = HPF.ar(sig, 90) * level * trem * amp;
  sig = sig * EnvGen.ar(Env.asr(0.004, 1, 1, \lin), K2A.ar(gate), timeScale: 1)
    * EnvGen.ar(Env.cutoff(1, 1, \lin), gate, timeScale: rel, doneAction: 2);
  sig = Pan2.ar(sig, Lag.kr(pan, 0.05));
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.18);
});

// The release. A crack (1 ms up, 5 ms down); the band going slack: from
// its last pitch two octaves down in 80 ms; and a low thump, scaled by the
// pull, driven so that small speakers play its harmonics
write.(\tw_snap, { |from = 160, pull = 0.5, charge = 0, amp = 0.8, pan = 0, tone = 1, gate = 1|
  var crack = HPF.ar(WhiteNoise.ar, 1800 * tone) * EnvGen.ar(Env([0, 1, 0.16, 0], [0.001, 0.004, 0.022], [0, -4, -4]));
  var fall = EnvGen.ar(Env([from * 2, from / 2], [0.08], \exp));
  var whip = LPF.ar(Saw.ar(fall) + Pulse.ar(fall * 1.005, 0.3), (fall * 9).clip(400, 11000));
  var drop = EnvGen.ar(Env([190, 74, 55], [0.03, 0.12], \exp)) * (1 + (0.12 * charge));
  var thump = (SinOsc.ar(drop) * 2.6).tanh + (SinOsc.ar(drop * 2, 0.4) * 0.45) + (SinOsc.ar(drop * 4) * 0.28);
  var k = EnvGen.ar(Env([0, 1, 1, 0], [0.004, 0.09, 0.06], \sin));
  var sig;
  whip = (whip * 1.2).tanh * EnvGen.ar(Env([0, 1, 0.7, 0], [0.001, 0.05, 0.09], [0, 0, -3]));
  thump = thump * EnvGen.ar(Env([0, 1, 0], [0.002, 0.24], [0, -4])) * (0.12 + (0.75 * pull));
  sig = (crack * (0.55 + (0.45 * pull))) + (whip * 0.42);
  Line.kr(0, 0, 0.32, doneAction: 2);
  Out.ar(key, k * pull.linlin(0, 1, 0.4, 1));
  out.(Pan2.ar(sig * amp, pan) + (thump * amp * 0.75 ! 2), gate, 0.3);
});

// The spark in the air: noise whose centre and level follow its speed
write.(\tw_fly, { |speed = 0, pan = 0, charge = 0, amp = 0.3, gate = 1|
  var s = Lag.kr(speed.clip(0, 1.2), 0.03), ch = Lag.kr(charge, 0.03);
  var n = PinkNoise.ar, c = s.linexp(0, 1, 380, 3400);
  var sig = BPF.ar(n, c, 0.38, 2.2) + (BPF.ar(n, (c * 2.02).clip(200, 12000), 0.12, 2) * (0.35 + (0.5 * ch)));
  sig = sig * (s ** 1.4) * amp * EnvGen.ar(Env.asr(0.012, 1, 0.12, \sin), gate, doneAction: 2);
  sig = Pan2.ar(HPF.ar(sig, 200), Lag.kr(pan, 0.03));
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.3);
});

// An edge: "boing". The pitch dips, overshoots and settles; a short slap
write.(\tw_bounce, { |midi = 74, amp = 0.3, pan = 0, tone = 1, gate = 1|
  var hz = midi.midicps * cents.(Rand(-5, 5));
  var bend = EnvGen.ar(Env([1.5, 0.78, 1.07, 1], [0.022, 0.045, 0.06], \sin));
  var body = SinOsc.ar(hz * bend / 2) + SinOsc.ar(hz * bend, 0, 0.6) + SinOsc.ar(hz * bend * 2.02, 0, 0.18);
  var slap = BPF.ar(WhiteNoise.ar, 1700 * tone, 0.8) * EnvGen.ar(Env.perc(0.001, 0.014, 1, -5)) * 1.3;
  body = (body * 1.3).tanh * EnvGen.ar(Env.perc(0.002, 0.3, 1, -5));
  Line.kr(0, 0, 0.36, doneAction: 2);
  out.(Pan2.ar((body * 0.7 + slap) * amp, pan), gate, 0.3);
});

// A tubular chime: five inharmonic partials, the upper ones dying first,
// struck by a click. bright 0..1. added, octave, top, crown: 0 or 1, the
// partials a spark's second, third, fourth and fifth chime bring;
// addedRatio: the note of the first of them (a fifth, or a fourth where a
// fifth leaves the scale)
write.(\tw_chime, { |midi = 64, amp = 0.3, pan = 0, bright = 0.5, decay = 3, added = 0, addedRatio = 1.5,
    octave = 0, top = 0, crown = 0, wet = 0.4, gate = 1|
  var hz = midi.midicps;
  var ratios = [1, 2.76, 5.4, 8.93, 13.3], levels = [1, 0.5, 0.32, 0.2, 0.12], times = [1, 0.62, 0.36, 0.2, 0.11];
  var tube = ratios.collect { |r, i|
    var f = hz * r * cents.(Rand(-3, 3));
    SinOsc.ar(f * [1, 1.0011]).mean * levels[i] * (bright.linlin(0, 1, 0.45, 1.25) ** i) * (f < 15000)
      * EnvGen.ar(Env.perc(0.001, decay * times[i], 1, -5)) }.sum;
  // The reward's partials come in behind the strike, as if it opened up
  var more = [[addedRatio, added, 0.5], [2, octave, 0.45], [addedRatio * 2, top, 0.32], [4, crown, 0.28]].collect { |m, i|
    SinOsc.ar(hz * m[0] * [1, 1.0016]).mean * m[1] * m[2]
      * EnvGen.ar(Env([0, 1, 0], [0.004 + (0.012 * i), decay * 0.7], [0, -5])) }.sum;
  var click = BPF.ar(WhiteNoise.ar, (2600 + (3600 * bright)) * Rand(0.9, 1.1), 0.7) * EnvGen.ar(Env.perc(0.001, 0.009, 1, -6));
  Line.kr(0, 0, decay + 0.05, doneAction: 2);
  out.(Pan2.ar(((tube + more) * 0.55 * (1 - (0.09 * (added + octave + top + crown))) + (click * bright.linlin(0, 1, 0.35, 1))) * amp, pan), gate, wet);
});

// The end of a spark: n (up to 10) very short high bells from the scale
// over 250 ms, panned around the place
write.(\tw_burst, { |n = 6, amp = 0.2, pan = 0, bright = 0.5, gate = 1|
  var scale = [88, 91, 93, 95, 98, 100, 103];
  var sig = 10.collect { |i|
    var at = (i * 0.0255) + Rand(0, 0.012);
    var hz = Select.kr(IRand(0, 6), scale).midicps * cents.(Rand(-6, 6));
    var env = EnvGen.ar(Env([0, 0, 1, 0], [at, 0.001, Rand(0.09, 0.2)], [0, 0, -4]));
    Pan2.ar(bell.(hz, env, bright * 0.5) * (i < n) * Rand(0.6, 1), (pan + Rand(-0.35, 0.35)).clip(-0.7, 0.7)) }.sum;
  var pop = BPF.ar(WhiteNoise.ar, 3000, 0.9) * EnvGen.ar(Env.perc(0.001, 0.02, 1, -5));
  Line.kr(0, 0, 0.55, doneAction: 2);
  out.((sig * 0.5 + Pan2.ar(pop * 0.6, pan)) * amp, gate, 0.55);
});

// Three chimes or more: as many bells, rising through the scale
write.(\tw_run, { |n = 3, amp = 0.25, pan = 0, shift = 0, gate = 1|
  var sig = [76, 79, 81, 83, 86].collect { |m, i|
    var env = EnvGen.ar(Env([0, 0, 1, 0], [0.07 + (i * 0.085), 0.001, 0.55 + (0.1 * i)], [0, 0, -5]));
    Pan2.ar(bell.((m + 12 + shift).midicps, env, 0.5) * (i < n) * (0.7 + (0.09 * i)), (pan + (i * 0.12) - 0.24).clip(-0.7, 0.7)) }.sum;
  Line.kr(0, 0, 1.6, doneAction: 2);
  out.(sig * 0.6 * amp, gate, 0.7);
});

// Let go without a pull: a droplet
write.(\tw_plip, { |amp = 0.2, pan = 0, tone = 1, gate = 1|
  var sweep = EnvGen.ar(Env([520, 400, 1319], [0.012, 0.05], \exp)) * tone;
  var sig = SinOsc.ar(sweep) * EnvGen.ar(Env.perc(0.002, 0.085, 1, -3));
  sig = sig + (HPF.ar(WhiteNoise.ar, 3000) * EnvGen.ar(Env.perc(0.001, 0.004)) * 0.3);
  Line.kr(0, 0, 0.13, doneAction: 2);
  out.(Pan2.ar(sig * amp, pan), gate, 0.5);
});

// The hand is gone: the band slackens, a sigh falling from its pitch
write.(\tw_sigh, { |from = 160, amp = 0.2, pan = 0, gate = 1|
  var fall = EnvGen.ar(Env([from * 2, from * 0.6], [0.7], -2)) * (1 + SinOsc.kr(5.5, 0, 0.012));
  var env = EnvGen.ar(Env([0, 1, 0], [0.015, 0.7], [\sin, -2]), doneAction: 2);
  var puff = HPF.ar(PinkNoise.ar, 1200) * EnvGen.ar(Env.perc(0.001, 0.03, 1, -4)) * 0.9;
  var sig = LPF.ar(VarSaw.ar(fall, 0, 0.4), (fall * 4).clip(300, 6000)) + BPF.ar(PinkNoise.ar, (fall * 5).clip(300, 6000), 0.5, 1.4);
  out.(Pan2.ar((HPF.ar(sig, 100) * env + puff) * amp, pan), gate, 0.45);
});

// All five chimes from one spark: the whole scale, strummed slowly over a
// low E that swells in with harmonics
write.(\tw_chord, { |amp = 0.25, shift = 0, gate = 1|
  var strum = [64, 67, 69, 71, 74, 76, 88].collect { |m, i|
    var hz = (m + shift).midicps, at = i * 0.11;
    var env = { |t| EnvGen.ar(Env([0, 0, 1, 0], [at, 0.001, t], [0, 0, -5])) };
    var sig = (SinOsc.ar(hz * [1, 1.0015]).mean * env.(5.5)) + (SinOsc.ar(hz * 2, 0, 0.4) * env.(3.5))
      + (SinOsc.ar(hz * 2.76, 0, 0.25) * env.(1.8)) + (SinOsc.ar(hz * 5.4, 0, 0.12) * env.(0.7))
      + (BPF.ar(WhiteNoise.ar, 4200, 0.7) * env.(0.012) * 0.5);
    Pan2.ar(sig, i.linlin(0, 6, -0.6, 0.6)) }.sum;
  var pad = LPF.ar(Saw.ar([40, 52, 52.07, 59].midicps).sum, XLine.kr(300, 1500, 1.2)) * EnvGen.ar(Env([0, 1, 0], [0.5, 5], [\sin, -3]));
  Line.kr(0, 0, 6.4, doneAction: 2);
  out.((strum * 0.4 + (HPF.ar(pad, 70) * 0.12 ! 2)) * amp, gate, 0.9);
});

// The hall, wide and plate-like: 25 ms of predelay, four allpass
// diffusers, eight modulated delay lines mixed by a Hadamard matrix.
// t_bloom opens it to its longest for a few seconds (all five chimes)
write.(\tw_verb, { |t60 = 3, long = 7, damp = 0.25, amp = 0.85, depth = 4, t_bloom = 0|
  var k = In.ar(key, 1);
  var times = [0.0317, 0.0389, 0.0461, 0.0547, 0.0631, 0.0739, 0.0853, 0.0967];
  var bloom = EnvGen.kr(Env([0, 1, 1, 0], [0.05, 4, 3]), t_bloom);
  var t = t60 + ((long - t60) * bloom), lines, h, sig;
  var in = DelayN.ar(HPF.ar(LeakDC.ar(In.ar(send, 2)), 180), 0.03, 0.025);
  [0.0041, 0.0073, 0.0113, 0.0177].do { |a, i|
    in = AllpassC.ar(in, 0.03, [a, a * 1.07] + SinOsc.kr(0.31 + (i * 0.13), [0, 1.3], 0.0002), 0.08) };
  lines = InFeedback.ar(fb, 8).collect { |x, i|
    // The bus itself delays by one block
    var y = DelayC.ar(x, 0.11, times[i] - ControlDur.ir + SinOsc.kr(0.13 + (i * 0.061), i, 0.0003));
    HPF.ar(LPF.ar(y, damp.linexp(0, 1, 12000, 2500)), 120) * (0.001 ** (times[i] / t)) };
  h = lines;
  [1, 2, 4].do { |s| h = 8.collect { |i| if((i & s) == 0) { h[i] + h[i + s] } { h[i - s] - h[i] } } };
  Out.ar(fb, ((h * 8.sqrt.reciprocal) + in.wrapExtend(8)).softclip);
  sig = [lines[0] + lines[2] + lines[4] + lines[6], lines[1] + lines[3] + lines[5] + lines[7]] * 0.4;
  Out.ar(mix, sig * (k * depth.neg).dbamp * amp);
});

// The master: one centred low end, a compressor that glues (−16 dB,
// 2.5:1, soft knee), a gentle saturator, and the limiter
write.(\tw_master, { |gain = 2, amp = 1, ceiling = -3|
  var sig = HPF.ar(HPF.ar(In.ar(mix, 2), 30), 30) * gain;
  var mid = sig.sum * 0.5, side = HPF.ar((sig[0] - sig[1]) * 0.5, 150);
  var lvl = (LPF.ar(HPF.ar(mid, 90).squared + side.squared, 25).max(1e-10).sqrt).ampdb;
  var over = lvl + 16, slope = 1 - 2.5.reciprocal, knee = 12;
  var gr = Select.ar((over > (knee / -2)) + (over > (knee / 2)),
    [DC.ar(0), slope * (over + (knee / 2)).squared / (2 * knee), slope * over]);
  gr = LagUD.ar(gr, 0.006, 0.16);
  sig = [mid + side, mid - side] * gr.neg.dbamp;
  // Straight up to about −8 dB, then bending: peaks round off here before
  // the limiter has to catch them
  sig = (sig * 0.9).tanh / 0.9;
  // Little above 14 kHz: steep edges there are what overshoots between samples
  sig = LPF.ar(sig, 14000);
  sig = Limiter.ar(LeakDC.ar(sig), ceiling.dbamp, 0.001);
  Out.ar(0, sig * VarLag.kr(amp, 0.25) * EnvGen.kr(Env([0, 1], [0.2])));
});

0.exit;
)
