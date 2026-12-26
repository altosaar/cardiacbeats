// SynthDefs of heartsling (src/mapping.js says what to play, src/sound.js plays
// it on SuperSonic).
// Build, from the repository's root:
//   /Applications/SuperCollider.app/Contents/MacOS/sclang heartjuice/heartsling/synth/heartsling.scd
//
// Signal flow, by bus:
//   every sound ─► MIX (dry) and SEND
//   snap's thump ─► KEY, which ducks the reverb 4 dB for 150 ms
//   SEND ─► sl_verb (25 ms predelay, 8-line feedback delay network) ─► MIX
//   MIX ─► sl_master (30 Hz high-pass, mono low end, compressor,
//     look-ahead limiter at −3 dBFS) ─► speakers
//
// Every one-shot has a gate: 0 fades it out in 5 ms (voice stealing) and
// frees it. The held ones (sl_band, sl_fly) release on it. sl_ring, sl_hum
// and sl_listen are always there, and silent until told otherwise: what is
// stamped for a coming beat then never speaks to a node that has gone.
//
// No LocalBuf, LocalIn or LocalOut (SuperSonic ignores them): the reverb
// feeds back through private buses.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var send = 20, key = 22, mix = 24, fb = 32;
var hand = 0;   // control bus: 1 while a band is held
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
write.(\sl_catch, { |midi = 88, amp = 0.3, pan = 0, tone = 1, gate = 1|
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
// quiet; strain 0..1 brings a 14 Hz tremolo. t_throb, on every heartbeat:
// the creak swells, brightens and dips by up to two semitones, and comes
// back within half a second; depth 0..1. gate 0 releases it over rel seconds
write.(\sl_band, { |pull = 0, speed = 0, strain = 0, pan = 0, amp = 0.3, rel = 0.015, gate = 1, t_throb = 0, depth = 1|
  var throb = EnvGen.ar(Env([0, 1, 0], [0.012, 0.42], [\sin, -3]), t_throb) * depth;
  var p = Lag.kr(pull.clip(0, 1), 0.035), s = LagUD.kr(speed.clip(0, 1), 0.03, 0.14);
  var st = Lag.kr(strain, 0.05);
  var hz = bandHz.(K2A.ar(p)) * cents.(LFNoise2.kr(7, 14 + (st * 16))) * (throb * -2).midiratio;
  // Stick and slip: held random steps, faster as it tightens, their edges
  // rounded to 2 ms so they rub and do not click
  var rate = p.linexp(0, 1, 8, 40);
  var grain = Lag.ar(LFNoise0.ar(rate * 2).range(0.12, 1) * LFPulse.ar(rate * [1, 1.37], 0, 0.62).range(0.35, 1).mean, 0.002);
  var raw = Saw.ar(hz * [1, 1.006]).mean + Pulse.ar(hz * 0.998, 0.28 + (0.12 * grain), 0.7) + (PinkNoise.ar(0.35) * grain);
  var centre = (hz * p.linlin(0, 1, 3.2, 7) * (0.8 + (0.45 * grain)) * (1 + (0.9 * throb))).clip(150, 9000);
  var sig = BPF.ar(raw, centre, 0.32, 1.6) + (RLPF.ar(raw, (centre * 1.3).clip(150, 12000), 0.3) * 0.45);
  var trem = 1 - (st * 0.75 * SinOsc.kr(14).range(0, 1));
  var level = (0.05 + (0.95 * s) + (0.3 * st) + (0.42 * throb)) * p.linlin(0, 1, 0.75, 1.1);
  sig = (sig * 1.4).tanh * grain.linlin(0, 1, 0.25, 1);
  sig = HPF.ar(sig, 90) * level * trem * amp;
  sig = sig * EnvGen.ar(Env.asr(0.004, 1, 1, \lin), K2A.ar(gate), timeScale: 1)
    * EnvGen.ar(Env.cutoff(1, 1, \lin), gate, timeScale: rel, doneAction: 2);
  sig = Pan2.ar(sig, Lag.kr(pan, 0.05));
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.18);
});

// The release. A crack (1 ms up, 5 ms down); the band going slack: from
// its last pitch two octaves down in 80 ms; and a low thump, scaled by the
// pull, driven so that small speakers play its harmonics.
// shot 0: that. 1, near the beat: a fifth rings over it. 2, on the beat, a
// heartshot: the whip falls longer and wider, a chest-deep thump opens
// under it, and a chord of E and B springs up out of the crack
write.(\sl_snap, { |from = 160, pull = 0.5, shot = 0, amp = 0.8, pan = 0, tone = 1, gate = 1|
  var near = (shot > 0) * (shot < 2), heart = shot > 1;
  var crack = HPF.ar(WhiteNoise.ar, 1800 * tone) * EnvGen.ar(Env([0, 1, 0.16, 0], [0.001, 0.004, 0.022], [0, -4, -4]));
  var fall = EnvGen.ar(Env([from * 2, from / 2], [0.08 + (0.07 * heart)], \exp));
  var whip = LPF.ar(Saw.ar(fall * [1, 1 + (0.012 * heart)]) + Pulse.ar(fall * 1.005, 0.3), (fall * (9 + (6 * heart))).clip(400, 12000));
  var drop = EnvGen.ar(Env([190, 74, 55], [0.03, 0.12], \exp));
  var thump = (SinOsc.ar(drop) * 2.6).tanh + (SinOsc.ar(drop * 2, 0.4) * 0.45) + (SinOsc.ar(drop * 4) * 0.28);
  // The chest: E1's octave, slowly sinking, with the harmonics a small speaker needs
  var deep = EnvGen.ar(Env([150, 62, 41.2], [0.05, 0.3], \exp));
  var chest = (SinOsc.ar(deep) * 3).tanh + (SinOsc.ar(deep * 2, 0.3) * 0.6) + (SinOsc.ar(deep * 3) * 0.35) + (SinOsc.ar(deep * 5) * 0.16);
  var fifth = (SinOsc.ar([494, 496]) + SinOsc.ar(988, 0, 0.3)) * EnvGen.ar(Env.perc(0.002, 0.45, 1, -4)) * near * 0.3;
  var spring = [329.6, 493.9, 659.3, 987.8, 1318.5, 1975.5].collect { |f, i|
    var bend = EnvGen.ar(Env([0.94, 1], [0.03 + (0.008 * i)], \sin));
    Pan2.ar((SinOsc.ar(f * bend * [1, 1.003]).mean + SinOsc.ar(f * bend * 2.76, 0, 0.12)) * (0.8 ** i)
      * EnvGen.ar(Env([0, 0, 1, 0], [0.004 * i, 0.002, 1.1 - (0.12 * i)], [0, 0, -5])), i.linlin(0, 5, -0.5, 0.5)) }.sum * heart * 0.3;
  var k = EnvGen.ar(Env([0, 1, 1, 0], [0.004, 0.09, 0.06], \sin));
  var sig;
  whip = (whip * 1.2).tanh * EnvGen.ar(Env([0, 1, 0.7, 0], [0.001, 0.05, 0.09 + (0.1 * heart)], [0, 0, -3]));
  thump = thump * EnvGen.ar(Env([0, 1, 0], [0.002, 0.24], [0, -4])) * (0.12 + (0.75 * pull)) * (1 - (0.4 * heart));
  chest = chest * EnvGen.ar(Env([0, 1, 0.8, 0], [0.003, 0.07, 0.6], [0, 0, -4])) * heart * (0.75 + (0.25 * pull));
  sig = (crack * (0.55 + (0.45 * pull) + (0.25 * heart))) ! 2 + (whip * (0.42 + (0.1 * heart)));
  Line.kr(0, 0, Select.kr(shot, [0.36, 0.55, 1.25]), doneAction: 2);
  Out.ar(key, k * pull.linlin(0, 1, 0.4, 1).max(heart));
  out.(Balance2.ar(sig[0], sig[1], pan, amp) + (((thump * 0.75) + (chest * 0.62)) * amp ! 2) + ((spring + fifth) * amp), gate, 0.3 + (0.25 * heart));
});

// The spark in the air: noise whose centre and level follow its speed; a
// heartshot's sings an E in it
write.(\sl_fly, { |speed = 0, pan = 0, shot = 0, amp = 0.3, gate = 1|
  var s = Lag.kr(speed.clip(0, 1.2), 0.03), ch = (shot * 0.5).squared;
  var n = PinkNoise.ar, c = s.linexp(0, 1, 380, 3400);
  var sig = BPF.ar(n, c, 0.38, 2.2) + (BPF.ar(n, (c * 2.02).clip(200, 12000), 0.12, 2) * (0.35 + (0.5 * ch)));
  sig = sig + (Resonz.ar(n, 659.3 * [1, 2, 3], 0.006, [26, 18, 10]).sum * (shot > 1) * 0.5);
  sig = sig * (s ** 1.4) * amp * EnvGen.ar(Env.asr(0.012, 1, 0.12, \sin), gate, doneAction: 2);
  sig = Pan2.ar(HPF.ar(sig, 200), Lag.kr(pan, 0.03));
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.3);
});

// An edge: "boing". The pitch dips, overshoots and settles; a short slap
write.(\sl_bounce, { |midi = 74, amp = 0.3, pan = 0, tone = 1, gate = 1|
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
write.(\sl_chime, { |midi = 64, amp = 0.3, pan = 0, bright = 0.5, decay = 3, added = 0, addedRatio = 1.5,
    octave = 0, top = 0, crown = 0, low = 0, wet = 0.4, gate = 1|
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
  // A calm heart puts an octave under them
  var under = (SinOsc.ar(hz / 2) + SinOsc.ar(hz / 2 * 2.76, 0, 0.18)) * low * 0.5 * EnvGen.ar(Env([0, 1, 0], [0.006, decay], [0, -4]));
  var click = BPF.ar(WhiteNoise.ar, (2600 + (3600 * bright)) * Rand(0.9, 1.1), 0.7) * EnvGen.ar(Env.perc(0.001, 0.009, 1, -6));
  Line.kr(0, 0, decay + 0.05, doneAction: 2);
  out.(Pan2.ar(((tube + more + under) * 0.55 * (1 - (0.09 * (added + octave + top + crown))) + (click * bright.linlin(0, 1, 0.35, 1))) * amp, pan), gate, wet);
});

// The end of a spark: n (up to 10) very short high bells from the scale
// over 250 ms, panned around the place
write.(\sl_burst, { |n = 6, amp = 0.2, pan = 0, bright = 0.5, gate = 1|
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
write.(\sl_run, { |n = 3, amp = 0.25, pan = 0, shift = 0, gate = 1|
  var sig = [76, 79, 81, 83, 86].collect { |m, i|
    var env = EnvGen.ar(Env([0, 0, 1, 0], [0.07 + (i * 0.085), 0.001, 0.55 + (0.1 * i)], [0, 0, -5]));
    Pan2.ar(bell.((m + 12 + shift).midicps, env, 0.5) * (i < n) * (0.7 + (0.09 * i)), (pan + (i * 0.12) - 0.24).clip(-0.7, 0.7)) }.sum;
  Line.kr(0, 0, 1.6, doneAction: 2);
  out.(sig * 0.6 * amp, gate, 0.7);
});

// Let go without a pull: a droplet
write.(\sl_plip, { |amp = 0.2, pan = 0, tone = 1, gate = 1|
  var sweep = EnvGen.ar(Env([520, 400, 1319], [0.012, 0.05], \exp)) * tone;
  var sig = SinOsc.ar(sweep) * EnvGen.ar(Env.perc(0.002, 0.085, 1, -3));
  sig = sig + (HPF.ar(WhiteNoise.ar, 3000) * EnvGen.ar(Env.perc(0.001, 0.004)) * 0.3);
  Line.kr(0, 0, 0.13, doneAction: 2);
  out.(Pan2.ar(sig * amp, pan), gate, 0.5);
});

// The hand is gone: the band slackens, a sigh falling from its pitch
write.(\sl_sigh, { |from = 160, amp = 0.2, pan = 0, gate = 1|
  var fall = EnvGen.ar(Env([from * 2, from * 0.6], [0.7], -2)) * (1 + SinOsc.kr(5.5, 0, 0.012));
  var env = EnvGen.ar(Env([0, 1, 0], [0.015, 0.7], [\sin, -2]), doneAction: 2);
  var puff = HPF.ar(PinkNoise.ar, 1200) * EnvGen.ar(Env.perc(0.001, 0.03, 1, -4)) * 0.9;
  var sig = LPF.ar(VarSaw.ar(fall, 0, 0.4), (fall * 4).clip(300, 6000)) + BPF.ar(PinkNoise.ar, (fall * 5).clip(300, 6000), 0.5, 1.4);
  out.(Pan2.ar((HPF.ar(sig, 100) * env + puff) * amp, pan), gate, 0.45);
});

// All five chimes from one spark: the whole scale, strummed slowly over a
// low E that swells in with harmonics
write.(\sl_chord, { |amp = 0.25, shift = 0, gate = 1|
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

// The heartbeat, this scenario's: two soft low thumps, lub and dub, gap
// seconds apart, each with a knock and harmonics that a small speaker can
// play. Louder while a band is held. conf 0..1, how sure the beat is:
// lower is softer and rounder. tone and Rand vary it from beat to beat
write.(\sl_heart, { |amp = 0.3, conf = 1, gap = 0.28, pan = 0, tone = 1, gate = 1|
  var held = Latch.kr(In.kr(hand), Impulse.kr(0));
  var rise = conf.linlin(0, 1, 0.006, 0.0015), top = conf.linexp(0, 1, 260, 950) * tone;
  var beat = { |at, hz, level, len|
    var f = hz * EnvGen.ar(Env([2.3, 2.3, 1.08, 1], [at, 0.035, 0.12], [0, \exp, \exp])) * tone;
    var body = (SinOsc.ar(f) * 2.2).tanh + (SinOsc.ar(f * 2, 0.5) * 0.5) + (SinOsc.ar(f * 3.02) * 0.3) + (SinOsc.ar(f * 4.98) * 0.18);
    var skin = BPF.ar(PinkNoise.ar, 330 * tone * Rand(0.9, 1.12), 0.7) * EnvGen.ar(Env([0, 0, 1, 0], [at, 0.001, 0.05], [0, 0, -5])) * 2.4;
    (body * EnvGen.ar(Env([0, 0, 1, 0], [at, rise, len], [0, 0, -4.5])) + (skin * conf.linlin(0, 1, 0.25, 1))) * level }.value(0, 54, 1, 0.3);
  var dub = { |at, hz, level, len|
    var f = hz * EnvGen.ar(Env([1.9, 1.9, 1.05, 1], [at, 0.028, 0.08], [0, \exp, \exp])) * tone;
    var body = (SinOsc.ar(f) * 1.8).tanh + (SinOsc.ar(f * 2, 0.5) * 0.5) + (SinOsc.ar(f * 3.02) * 0.22);
    body * EnvGen.ar(Env([0, 0, 1, 0], [at, rise * 2, len], [0, 0, -5])) * level }.value(gap, 68, Rand(0.42, 0.6), 0.2);
  var sig = LPF.ar(LPF.ar(beat + dub, top), top * 2.5) * held.linlin(0, 1, 0.35, 1) * amp;
  Line.kr(0, 0, gap + 0.4, doneAction: 2);
  out.(Pan2.ar(sig, pan), gate, 0.12);
});

// The aim by ear, always there and heard only while a band is held: over
// each beat interval a breath of noise with a thread of tone in it rises
// a fifth and swells, to its top on the beat. rate: 1 / the seconds a
// whole interval takes; t_zero on each beat
write.(\sl_ring, { |t_zero = 0, rate = 1, held = 0, pan = 0, amp = 0.1|
  var u = Sweep.ar(K2A.ar(t_zero), rate).clip(0, 1), on = LagUD.kr(held, 0.05, 0.03);
  var hz = 329.6 * (u * 7).midiratio;
  var sig = (BPF.ar(PinkNoise.ar, hz * 4, 0.8, 1.2) * 0.8) + (SinOsc.ar(hz * [1, 1.0008]).mean * 0.5) + (SinOsc.ar(hz * 2) * 0.2);
  sig = sig * (u ** 3) * LagUD.ar((u < 1) * 1.0, 0.002, 0.012) * on * amp;
  sig = Pan2.ar(sig, Lag.kr(pan, 0.05));
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.3);
});

// Three heartshots in a row and more: the chimes hum on each beat, all
// five of them, until the row ends
write.(\sl_hum, { |t_beat = 0, on = 0, amp = 0.1|
  var env = EnvGen.ar(Env([0, 1, 0.25, 0], [0.05, 0.4, 1.2], [\sin, -2, -2]), t_beat), lit = LagUD.kr(on, 0.1, 0.9);
  var sig = [64, 67, 69, 71, 74].collect { |m, i|
    var hz = (m - 12).midicps;
    Pan2.ar(LPF.ar(VarSaw.ar(hz * [0.998, 1.003], 0, 0.45).mean, hz * (2 + (3 * env))) + SinOsc.ar(hz * 2, 0, 0.3), i.linlin(0, 4, -0.7, 0.7))
      * [1, 0.6, 0.5, 0.8, 0.5][i] }.sum;
  sig = HPF.ar(sig * env * lit * amp, 90);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.5);
});

// The page is reading the face: a faint breath on two tones that rise by
// an octave as the ten seconds fill (0..1). on 0 lets it go
write.(\sl_listen, { |on = 0, fill = 0, amp = 0.03|
  var lit = LagUD.kr(on, 0.8, 0.5), f = Lag.kr(fill, 0.4), hz = 164.8 * (f * 12).midiratio;
  var sway = SinOsc.kr(0.45 + (0.5 * f), [0, 1.2]).range(0.35, 1);
  var sig = (SinOsc.ar(hz * [1, 1.003]) + SinOsc.ar(hz * [1.5, 1.496], 0, 0.6) + SinOsc.ar(hz * 3, 0, 0.18 * f)) * sway;
  sig = (sig + BPF.ar(PinkNoise.ar ! 2, hz * 5, 0.3, 1.6)) * lit * amp * f.linlin(0, 1, 0.55, 1);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.8);
});

// The first heartbeat of all: a bright tick, and a chord that opens out of
// it like a light coming on
write.(\sl_first, { |amp = 0.3, gate = 1|
  var tick = (BPF.ar(WhiteNoise.ar, 5200, 0.6) * EnvGen.ar(Env.perc(0.001, 0.01, 1, -6))) + (SinOsc.ar(1318.5) * EnvGen.ar(Env.perc(0.001, 0.12, 1, -5)) * 0.7);
  var sig = [52, 59, 64, 71, 76, 79, 83].collect { |m, i|
    var hz = m.midicps;
    Pan2.ar((SinOsc.ar(hz * [1, 1.0025]).mean + SinOsc.ar(hz * 2, 0, 0.25)) * EnvGen.ar(Env([0, 1, 0], [0.03 + (0.05 * i), 2.6], [\sin, -4])), (i.odd.if(1, -1)) * i * 0.09) * (0.86 ** i) }.sum;
  Line.kr(0, 0, 3.1, doneAction: 2);
  out.(((tick ! 2) + (sig * 0.35)) * amp, gate, 0.7);
});

// One spark becomes two at the wall: a zip that parts, up and down
write.(\sl_split, { |amp = 0.25, pan = 0, gate = 1|
  var env = EnvGen.ar(Env.perc(0.001, 0.16, 1, -4));
  var up = SinOsc.ar(EnvGen.ar(Env([659, 1319], [0.07], \exp))), down = SinOsc.ar(EnvGen.ar(Env([659, 988], [0.07], \exp)));
  var tick = HPF.ar(WhiteNoise.ar, 3500) * EnvGen.ar(Env.perc(0.001, 0.012, 1, -5));
  Line.kr(0, 0, 0.2, doneAction: 2);
  out.((Pan2.ar(up * env, (pan - 0.3).clip(-0.7, 0.7)) + Pan2.ar(down * env, (pan + 0.3).clip(-0.7, 0.7)) + Pan2.ar(tick, pan)) * amp, gate, 0.5);
});

// The room changes: a soft chord. level -2 (calm: low, open, dark) .. 2
// (quick: high, close, bright)
write.(\sl_level, { |level = 0, amp = 0.2, gate = 1|
  // Five voicings of E, G, A, B and D, each higher and closer than the last
  var sig = [[40, 47, 52, 55, 62], [45, 52, 57, 59, 64], [52, 57, 59, 62, 67], [59, 62, 64, 69, 71], [64, 67, 71, 74, 76]].flop.collect { |v, i|
    var hz = Select.kr(level + 2, v).midicps;
    Pan2.ar(LPF.ar(Saw.ar(hz * [1, 1.004]).mean, hz * level.linlin(-2, 2, 2, 5)) + SinOsc.ar(hz, 0, 0.6), i.linlin(0, 4, -0.6, 0.6)) }.sum;
  sig = HPF.ar(sig, 80) * EnvGen.ar(Env([0, 1, 0], [0.35, 2.6], [\sin, -3]));
  Line.kr(0, 0, 3, doneAction: 2);
  out.(sig * 0.4 * amp, gate, 0.8);
});

// The hall, wide and plate-like: 25 ms of predelay, four allpass
// diffusers, eight modulated delay lines mixed by a Hadamard matrix.
// t_bloom opens it to its longest for a few seconds (all five chimes)
write.(\sl_verb, { |t60 = 3, long = 7, damp = 0.25, amp = 0.85, depth = 4, t_bloom = 0|
  var k = In.ar(key, 1);
  var times = [0.0317, 0.0389, 0.0461, 0.0547, 0.0631, 0.0739, 0.0853, 0.0967];
  var bloom = EnvGen.kr(Env([0, 1, 1, 0], [0.05, 4, 3]), t_bloom);
  var t = VarLag.kr(t60, 0.6) + ((long - t60).max(0) * bloom), lines, h, sig;
  var in = DelayN.ar(HPF.ar(LeakDC.ar(In.ar(send, 2)), 180), 0.03, 0.025);
  [0.0041, 0.0073, 0.0113, 0.0177].do { |a, i|
    in = AllpassC.ar(in, 0.03, [a, a * 1.07] + SinOsc.kr(0.31 + (i * 0.13), [0, 1.3], 0.0002), 0.08) };
  lines = InFeedback.ar(fb, 8).collect { |x, i|
    // The bus itself delays by one block
    var y = DelayC.ar(x, 0.11, times[i] - ControlDur.ir + SinOsc.kr(0.13 + (i * 0.061), i, 0.0003));
    HPF.ar(LPF.ar(y, Lag.kr(damp, 0.6).linexp(0, 1, 12000, 2500)), 120) * (0.001 ** (times[i] / t)) };
  h = lines;
  [1, 2, 4].do { |s| h = 8.collect { |i| if((i & s) == 0) { h[i] + h[i + s] } { h[i - s] - h[i] } } };
  Out.ar(fb, ((h * 8.sqrt.reciprocal) + in.wrapExtend(8)).softclip);
  sig = [lines[0] + lines[2] + lines[4] + lines[6], lines[1] + lines[3] + lines[5] + lines[7]] * 0.4;
  Out.ar(mix, sig * (k * depth.neg).dbamp * amp);
});

// The master: one centred low end, a compressor that glues (−16 dB,
// 2.5:1, soft knee), a gentle saturator, and the limiter
write.(\sl_master, { |gain = 1.7, amp = 1, ceiling = -3|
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
