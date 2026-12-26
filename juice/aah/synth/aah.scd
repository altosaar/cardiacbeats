// SynthDefs of "aah" (src/sound.js plays them on SuperSonic).
// Build, from the repository root:
//   /Applications/SuperCollider.app/Contents/MacOS/sclang juice/aah/synth/aah.scd
//
// Signal flow, by bus:
//   aa_voice ×3, aa_onset, aa_close, aa_breath, aa_bloom ─► MIX and SEND
//   aa_tick, aa_bell, aa_drone ──────────────────────────► MIX and SEND
//   SEND ─► aa_hall (30 ms predelay, 8-line feedback delay network) ─► MIX
//   MIX ─► aa_master (high-pass, mono low end, compressor, limiter) ─► speakers
//   Each voice also writes its gain to a control bus (60..62), which only
//   the tests read, through aa_probe.
//
// No LocalBuf, LocalIn or LocalOut (SuperSonic ignores them): the hall feeds
// back through private buses.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var send = 20, mix = 24, fb = 32;
var dir = thisProcess.nowExecutingPath.dirname +/+ "defs";
var write = { |name, func| SynthDef(name, func).writeDefFile(dir); ("wrote " ++ name).postln };

// The three vowels, after the soprano tables: centre (Hz), width (Hz) and
// level (dB) of five formants. The widths are 1.4 times the tables', because
// a high note has few harmonics and a narrow formant would fall between
// them; the levels of the third and fourth are raised, for a voice that
// carries on a laptop's speakers
var ah = [[800, 1150, 2900, 3900, 4950], [112, 126, 170, 180, 200], [0, -3, -8, -10, -22]];
var ee = [[270, 2140, 2950, 3900, 4950], [90, 130, 150, 170, 180], [-4, -4, -7, -12, -24]];
var oo = [[325, 700, 2700, 3800, 4950], [90, 100, 230, 250, 280], [-3, 0, -22, -27, -38]];

// Five band-passes in parallel. vowel: −1 "oo", 0 "ah", 1 "ee"; open 0..1
// moves the first formant ±10 %. The first formant never lies under the
// note itself: a singer opens up to keep it there, and without it a high
// "ee" or "oo" would lose its fundamental
var formants = { |src, vowel, open, hz|
  var e = vowel.clip(0, 1), o = vowel.neg.clip(0, 1), a = 1 - e - o;
  5.collect { |i|
    var f = ((ah[0][i].log * a) + (ee[0][i].log * e) + (oo[0][i].log * o)).exp;
    var bw = (ah[1][i] * a) + (ee[1][i] * e) + (oo[1][i] * o);
    var g = ((ah[2][i] * a) + (ee[2][i] * e) + (oo[2][i] * o)).dbamp;
    if(i == 0) { f = (f * open.linlin(0, 1, 0.9, 1.1)).max(hz) };
    // Neighbours in opposite phase, so that they do not cancel between them
    BPF.ar(src, f, bw / f, g * [1, -1, 1, -1, 1][i])
  }.sum
};

// A one-shot's early end, when too many sound at once: 5 ms (sound.js)
var cutoff = { |cut| EnvGen.kr(Env([1, 0], [0.005]), cut, doneAction: 2) };

// One singer, held for the whole session: sing (0 or 1) opens and shuts it.
// open 0..1 is the mouth: level (24 dB), brightness and the first formant.
// Every control arrives as a 40 ms ramp, a little longer than the time
// between two camera frames, so the frames are not heard
write.(\aa_voice, { |midi = 64, sing = 0, open = 0, vowel = 0, vib = 0, pan = 0, amp = 0.5, detune = 0,
  glide = 0.06, rate = 5.5, attack = 0.03, release = 0.12, wet = 0.45, air = 0, probe = 60|
  var o = Lag.kr(VarLag.kr(open.clip(0, 1), 0.04, warp: \lin), 0.02);
  var v = Lag.kr(VarLag.kr(vowel.clip(-1, 1), 0.04, warp: \lin), 0.02);
  var env = EnvGen.kr(Env.asr(attack, 1, release, \sin), sing);
  var gain = o.linlin(0, 1, -24, 0).dbamp * env;
  // Vibrato waits for the note to settle, then fades in over 300 ms
  var settle = EnvGen.kr(Env([0, 0, 1], [0.05, 0.3], \sin), Changed.kr(midi) + Changed.kr(sing));
  var sway = SinOsc.kr(rate * LFNoise2.kr(0.7).range(0.96, 1.04), Rand(0, 6.28)) * settle * Lag.kr(vib, 0.05).clip(0, 1) * 0.4;
  // Jitter: half a percent of the pitch, fast and slow
  var jitter = (LFNoise2.kr(28) * 0.035) + (LFNoise2.kr(4) * 0.045);
  var hz = (VarLag.kr(midi, glide, warp: \sin) + sway + jitter + (detune * 0.01)).midicps;
  // Twenty harmonics, level up to the corner and falling 12 dB per octave
  // over it; the corner is about 1 kHz, higher the wider the mouth
  var glottis = LPF.ar(Blip.ar(hz, 20, 4), o.linexp(0, 1, 750, 2200));
  // Breath comes in puffs, with the note; more of it in a soft voice
  var breath = HPF.ar(PinkNoise.ar, 500) * LFTri.ar(hz).range(0.4, 1) * o.linexp(0, 1, 0.16, 0.05);
  var src = XFade2.ar((glottis * (1 + LFNoise2.kr(35, 0.005))) + breath, PinkNoise.ar, (air * 2) - 1);
  // The vowels evened out in level (test/sound.mjs measures them)
  var even = (v.clip(0, 1) * 0) + (v.neg.clip(0, 1) * 0);
  // And some of the note itself, whatever the formants leave of it
  var sig = formants.(src, v, o, hz) + (LPF.ar(glottis, hz * 1.5) * (1 - air) * 0.25);
  sig = HPF.ar(sig, 110) * even.dbamp * gain * Lag.kr(amp, 0.05);
  sig = Pan2.ar(sig, Lag.kr(VarLag.kr(pan, 0.04, warp: \lin), 0.05).clip(-0.7, 0.7));
  Out.ar(mix, sig);
  Out.ar(send, sig * wet);
  Out.kr(probe, gain);
});

// The mouth opens: "h". 25 ms of noise in the vowel's own formants with a
// little air above, and 60 ms of the note itself growing out of it, so the
// ear has the pitch before the voice has swollen in
write.(\aa_onset, { |midi = 64, amp = 0.4, vowel = 0, pan = 0, air = 3400, wet = 0.4, cut = 0|
  var hz = midi.midicps;
  var h = EnvGen.ar(Env([0, 1, 0.55, 0], [0.001, 0.008, 0.024], [0, -3, -3]));
  var body = EnvGen.ar(Env([0, 1, 0], [0.012, 0.07], [2, -3]), doneAction: 2);
  var noise = formants.(WhiteNoise.ar(3), vowel, 0.5, hz) + BPF.ar(WhiteNoise.ar, air, 0.7, 0.35);
  var tone = formants.(LPF.ar(Saw.ar(hz), 2600), vowel, 0.5, hz);
  var sig = Pan2.ar(HPF.ar((noise * h) + (tone * body * 0.8), 180) * amp * cutoff.(cut), pan);
  Out.ar(mix, sig);
  Out.ar(send, sig * wet);
});

// The mouth shuts: "m". 80 ms of the voice's source through the nose: one
// low formant at 250 Hz (or at the note, if that is higher), and a trace of
// a second at 1.1 kHz for speakers that have no lows
write.(\aa_close, { |midi = 64, amp = 0.3, pan = 0, wet = 0.7, cut = 0|
  var hz = midi.midicps * XLine.kr(1, 0.985, 0.08);
  var env = EnvGen.ar(Env([0, 1, 0.8, 0], [0.002, 0.03, 0.05], [0, 0, -2]), doneAction: 2);
  var src = LPF.ar(Saw.ar(hz), 1200);
  var sig = BPF.ar(src, hz.max(250), 0.5, 1.2) + BPF.ar(src, 1100, 0.2, 0.35);
  // The lips meeting
  sig = sig + (BPF.ar(WhiteNoise.ar, 700, 0.8) * EnvGen.ar(Env.perc(0.001, 0.012)) * 0.5);
  sig = Pan2.ar(HPF.ar(sig, 110) * env * amp * cutoff.(cut), pan);
  Out.ar(mix, sig);
  Out.ar(send, sig * wet);
});

// The choir breathes in: a short swell of air, 150 ms, falling away
write.(\aa_breath, { |midi = 67, amp = 0.2, pan = 0, vowel = 0, wet = 0.6, cut = 0|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env([0, 0.35, 1, 0], [0.002, 0.15, 0.2], [0, 2, -3]), doneAction: 2);
  var sig = formants.(PinkNoise.ar(6), vowel, 0.5, hz) + BPF.ar(PinkNoise.ar, 4200, 0.6, 0.8);
  sig = Pan2.ar(HPF.ar(sig, 250) * env * amp * cutoff.(cut), pan);
  Out.ar(mix, sig);
  Out.ar(send, sig * wet);
});

// The ladder's detent: a small woodblock at the new note, an octave up
write.(\aa_tick, { |midi = 76, amp = 0.1, pan = 0, bright = 0.5, cut = 0|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env.perc(0.001, 0.07, 1, -6), doneAction: 2);
  var knock = EnvGen.ar(Env.perc(0.001, 0.012, 1, -5));
  var sig = SinOsc.ar(hz * (1 + (knock * 0.06))) + (SinOsc.ar(hz * 2.76) * knock * 0.5)
    + (BPF.ar(WhiteNoise.ar, hz * 3, 0.5) * knock * bright);
  sig = Pan2.ar(sig * env * amp * cutoff.(cut), pan);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.25);
});

// A note held for two seconds blooms: an octave above fades in over 1.5 s,
// sung with a round mouth, and a slow shimmer rises over it. gate 0 lets it
// ring out
write.(\aa_bloom, { |midi = 64, amp = 0.12, pan = 0, gate = 1, wet = 0.9|
  var env = EnvGen.kr(Env.asr(1.5, 1, 2.8, \sin), gate, doneAction: 2);
  var rise = EnvGen.kr(Env([0, 0, 1], [0.8, 4], \sin));
  var hz = (midi + 12 + LFNoise2.kr([3, 3.3], 0.05) + SinOsc.kr([5.1, 5.6], [0, 2], 0.08)).midicps;
  var air = formants.(LPF.ar(Saw.ar(hz), 2400), -0.35, 0.6, hz);
  // Two, three and four octaves up, each beating against itself
  var shimmer = [2, 3, 4].collect { |k, i|
    SinOsc.ar(hz * k * [1.0015, 0.9985]) * LFNoise2.kr(0.8 + (0.37 * i)).range(0, 1) * [0.2, 0.13, 0.09][i] }.sum;
  var sig = (air * 0.9) + (SinOsc.ar(hz) * 0.25) + (shimmer * rise);
  sig = Balance2.ar(sig[0], sig[1], pan) * env * amp;
  Out.ar(mix, sig * 0.7);
  Out.ar(send, sig * wet);
});

// Every further second: a soft bell, the next note up
write.(\aa_bell, { |midi = 76, amp = 0.1, pan = 0, wet = 0.8, cut = 0|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env.perc(0.002, 2.6, 1, -5), doneAction: 2);
  var mod = SinOsc.ar(hz * 2) * hz * 0.9 * EnvGen.ar(Env.perc(0.001, 0.25, 1, -5));
  var tap = BPF.ar(WhiteNoise.ar, 4200, 0.6) * EnvGen.ar(Env.perc(0.001, 0.01)) * 0.25;
  var sig = SinOsc.ar(hz + mod) + SinOsc.ar(hz * 1.002, 0, 0.4) + tap;
  sig = Pan2.ar(LPF.ar(sig, 7000) * env * amp * cutoff.(cut), pan);
  Out.ar(mix, sig * 0.7);
  Out.ar(send, sig * wet);
});

// Home: C3 and G3, very quiet, from the first face on. Its second to fifth
// harmonics are what a laptop plays of it
write.(\aa_drone, { |gate = 0, amp = 0.018|
  var env = EnvGen.kr(Env.asr(4, 1, 4, \sin), gate);
  var sig = [48, 55].collect { |m, i|
    var hz = (m + LFNoise2.kr([0.2, 0.23], 0.04) + [0.03, -0.03]).midicps;
    LPF.ar(VarSaw.ar(hz, 0, 0.3), LFNoise2.kr(0.11 + (0.04 * i)).range(500, 950))
      * LFNoise2.kr(0.13 + (0.05 * i)).range(0.65, 1) * [1, 0.7][i] }.sum;
  sig = HPF.ar(sig, 70) * env * amp;
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.5);
});

// The hall: 30 ms predelay, then eight modulated delay lines mixed by a
// Hadamard matrix, with damping and a low cut in the loop. t60 in seconds;
// two lines are fed back an octave up when it shimmers (the bloom)
write.(\aa_hall, { |t60 = 4, damp = 0.4, shimmer = 0, amp = 0.75|
  var times = [0.0431, 0.0533, 0.0617, 0.0719, 0.0811, 0.0923, 0.1039, 0.1151];
  var t = Lag.kr(t60, 1.5).clip(0.5, 12), lines, h, shim, out;
  var in = DelayN.ar(LeakDC.ar(In.ar(send, 2)), 0.05, 0.03);
  [0.0047, 0.0083, 0.0127, 0.0191].do { |a, i|
    in = AllpassC.ar(in, 0.03, [a, a * 1.07] + SinOsc.kr(0.31 + (i * 0.13), [0, 1.3], 0.0002), 0.09) };
  lines = InFeedback.ar(fb, 8);
  lines = lines.collect { |x, i|
    // The bus itself delays by one block
    var time = times[i] - ControlDur.ir + SinOsc.kr(0.11 + (i * 0.057), i, 0.00035);
    var y = LPF.ar(DelayC.ar(x, 0.13, time), Lag.kr(damp, 0.4).linexp(0, 1, 11000, 2200));
    HPF.ar(y, 120) * (0.001 ** (times[i] / t)) };
  h = lines;
  [1, 2, 4].do { |s| h = 8.collect { |i|
    if((i & s) == 0) { h[i] + h[i + s] } { h[i - s] - h[i] } } };
  h = h * 8.sqrt.reciprocal;
  shim = PitchShift.ar([lines[0], lines[3]], 0.19, 2, 0.002, 0.02) * Lag.kr(shimmer, 1).clip(0, 0.3);
  h = h.collect { |x, i| if(i < 2) { x + shim[i] } { x } };
  Out.ar(fb, (h + in.wrapExtend(8)).softclip);
  out = [lines[0] + lines[2] + lines[4] + lines[6], lines[1] + lines[3] + lines[5] + lines[7]] * 0.4;
  Out.ar(mix, out * Lag.kr(amp, 0.5));
});

// High-pass at 30 Hz, one centred low end, a gentle compressor (3:1 over
// −20 dB, 10 / 180 ms) and a limiter that looks ahead by
// 2 ms, which delays everything by 4 ms
write.(\aa_master, { |gain = 1, amp = 1, ceiling = -2|
  var sig = HPF.ar(In.ar(mix, 2), 30) * gain;
  var mid = sig.sum * 0.5, side = HPF.ar((sig[0] - sig[1]) * 0.5, 160);
  var lvl = LPF.ar((sig[0].squared + sig[1].squared) * 0.5, 25).max(1e-10).sqrt.ampdb;
  var gr = LagUD.ar((lvl + 20).max(0) * (1 - 3.reciprocal), 0.01, 0.18);
  sig = [mid + side, mid - side] * (6 - gr).dbamp;
  sig = Limiter.ar(LeakDC.ar(sig), ceiling.dbamp, 0.002);
  Out.ar(0, sig * Lag.kr(amp, 0.3));
});

// For the tests only: a voice's gain, as sound, in place of the output
write.(\aa_probe, { |bus = 60| ReplaceOut.ar(0, K2A.ar(In.kr(bus)) ! 2) });

0.exit;
)
