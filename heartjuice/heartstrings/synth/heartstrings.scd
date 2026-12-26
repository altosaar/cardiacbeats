// SynthDefs of heartstrings (src/sound.js plays them on SuperSonic). From
// juice/airharp's, with the heart's own: hs_knock, hs_take, hs_release,
// hs_listen, and hs_string's who.
// Build, from the repository's root (SuperCollider 3.14, writes synth/defs/):
//   /Applications/SuperCollider.app/Contents/MacOS/sclang heartjuice/heartstrings/synth/heartstrings.scd
//
// Signal flow, by bus:
//   hs_string ─► STR ─► hs_body (soundboard) ─► MIX, SEND
//   hs_knock (the soundboard within it, so it stays mono) ─► MIX, a touch to SEND
//   hs_take, hs_release, hs_listen, hs_hover, hs_bow, hs_thud, hs_bloom ─► MIX, SEND
//   SEND ─► hs_verb (8-line feedback delay network, 2.5 s) ─► MIX
//   MIX ─► hs_master (low cut, mono lows, compressor, limiter) ─► speakers
//
// No LocalBuf, LocalIn or LocalOut: SuperSonic ignores them, so the hall
// feeds back through private buses.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var str = 16, send = 20, mix = 24, fb = 32;
var dir = thisProcess.nowExecutingPath.dirname +/+ "defs";
var write = { |name, func| SynthDef(name, func).writeDefFile(dir); ("wrote " ++ name).postln };

// One pluck of one string: a Karplus-Strong loop (Pluck) with a damping
// filter inside it, twice, a few cents apart, as a harp's doubled courses.
//   vel 0..1   the blow's level (17 dB) and its low-pass: soft is dark
//   pos 0..0.5 where along the string, from the nearer end. The output less
//              itself pos of a period ago has no partial at 1/pos, as a
//              string plucked there has none (the loop is linear, so this
//              is the same as the notch on the excitation, but exact)
//   who 0 or 1 a finger, or the heart. The heart has no finger noise: under
//              its attack is a soft low push, from the knock, and the blow is
//              an octave rounder
//   snap 0..1  a string let go from a pull: a slap of its own in front
//   colour     about 1, varied from hit to hit
// gate 0 lets go in rel seconds: a damp, or the next pluck of this string
write.(\hs_string, { |midi = 57, vel = 0.5, pos = 0.3, pan = 0, amp = 0.5, decay = 3, cents = 4, colour = 1, snap = 0, who = 0, rel = 0.03, gate = 1|
  var hz = midi.midicps, trig = Impulse.ar(0);
  var cut = (hz * vel.linexp(0, 1, 1.6, 45) * colour * (1 - (who * 0.5))).clip(250, 15000);
  var coef = hz.linexp(146, 588, 0.3, 0.1) + vel.linlin(0, 1, 0.15, 0);
  var level = vel.linlin(0, 1, -17, 0).dbamp;
  // A pulse for a steady level, noise for the finger
  var blow = (trig * 9) + (WhiteNoise.ar(0.5) * EnvGen.ar(Env.perc(0.001, 0.006)) * (1 - who));
  // The damping filter delays the loop by coef / (1 - coef) samples: taken off, or the strings are flat
  var lag = coef / (1 - coef) * SampleDur.ir;
  var pair, sig, finger, slap, push;
  blow = LPF.ar(LPF.ar(blow, cut), cut);
  // Spread within the first period, or the string is a train of spikes that only the limiter hears
  [0.053, 0.087, 0.131, 0.031].do { |part| blow = AllpassN.ar(blow, 0.005, part / hz, part * 11 / hz) };
  pair = [cents * -0.005, cents * 0.005].collect { |st|
    Pluck.ar(blow, trig, 0.02, (hz * st.midiratio).reciprocal - lag, decay, coef) };
  // Unequal, so their beat swells and never cancels the note
  sig = pair[0] + (pair[1] * 0.55);
  // The loop speaks a period late (7 ms at D3): the blow itself is heard before it
  sig = sig + (blow * 0.9 * EnvGen.ar(Env([1, 1, 0], [0.8, 0.2] / hz)));
  sig = sig - DelayC.ar(sig, 0.01, pos.clip(0.03, 0.5) / hz);
  // Near an end little of the fundamental is left: some of the level back
  sig = sig * pos.linexp(0.05, 0.5, 1.5, 0.8);
  finger = BPF.ar(WhiteNoise.ar, 3000 * colour, 0.7) * EnvGen.ar(Env.perc(0.001, 0.004, 1, -3)) * vel.linexp(0, 1, 0.9, 5) * (1 - who);
  push = (SinOsc.ar(EnvGen.ar(Env([118, 73.4], [0.05], \exp))) * 1.8).tanh * EnvGen.ar(Env.perc(0.004, 0.11, 1, -3)) * who * 0.36;
  slap = (BPF.ar(WhiteNoise.ar, 1900 * colour, 0.9) + BPF.ar(WhiteNoise.ar, 5200, 0.6))
    * EnvGen.ar(Env.perc(0.001, 0.022, 1, -5)) * snap * 4;
  sig = LeakDC.ar(sig + finger + slap + push) * level * amp
    * EnvGen.ar(Env.asr(0.001, 1, 1, -4), gate, timeScale: Select.kr(gate > 0, [rel, 1]), doneAction: 2);
  // 1.3 times the time to fall 60 dB: nothing is left to click
  Line.kr(0, 0, decay * 1.3, doneAction: 2);
  Out.ar(str, Pan2.ar(sig, pan));
});

// The soundboard all strings share: five low-Q resonances under the dry string
write.(\hs_body, { |dry = 0.85, wood = 0.42, wet = 0.3|
  var in = HPF.ar(In.ar(str, 2), 70);
  var res = [[110, 0.5, 1], [196, 0.4, 0.9], [290, 0.35, 0.8], [440, 0.35, 0.6], [1100, 0.5, 0.45]].collect { |r|
    BPF.ar(in, r[0], r[1], r[2]) }.sum;
  var sig = (in * dry) + (res * wood);
  Out.ar(mix, sig);
  Out.ar(send, HPF.ar(sig, 160) * wet);
});

// The heartbeat, knocked on the harp's body: a thump that falls to hz, the
// wood's own modes an octave and more above it (what a laptop plays of it),
// and a second, softer knock gap seconds later, a little higher, as a
// heart's. sure 0..1: firm, with a knuckle's click in front, or round and
// from far away. effort -1..1: the rate against rest, tighter and brighter
write.(\hs_knock, { |hz = 73.4, sure = 1, effort = 0, amp = 0.4, colour = 1, second = 0.45, gap = 0.15|
  var firm = sure.clip(0, 1), tight = 2 ** (effort * 0.5);
  var hit = { |at, level, tune|
    var env = { |attack, decay| EnvGen.ar(Env([0, 0, 1, 0], [at, attack, decay], [0, 1, -4])) };
    var f = hz * tune, attack = firm.linexp(0, 1, 0.012, 0.0025);
    var fall = EnvGen.ar(Env([f * 2.1, f * 2.1, f], [at, 0.035], \exp));
    var thump = (SinOsc.ar(fall) * firm.linlin(0, 1, 1.1, 2.2)).tanh * env.(attack, 0.15);
    // The wood: struck modes, D and A above the thump, the higher the shorter
    var wood = [[2, 0.5, 0.13], [3, 0.42, 0.1], [4.02, 0.3, 0.07], [6.05, 0.2, 0.045], [8.9, 0.1, 0.03]].collect { |m, i|
      SinOsc.ar(f * m[0], i) * env.(attack, m[2]) * m[1] * (firm * 0.7 + 0.3 ** (i * 0.5)) }.sum;
    var skin = LPF.ar(BPF.ar(PinkNoise.ar, 420 * colour * tight, 0.9), 1800) * env.(attack, 0.05) * 1.6;
    var click = BPF.ar(WhiteNoise.ar, 1300 * colour * tight, 0.8) * env.(0.001, 0.012) * firm.squared * 0.5;
    ((thump * 0.75) + (wood * tight) + skin + click) * level };
  var sig = hit.(0, 1, 1) + hit.(gap, second, 1.122);
  sig = LPF.ar(sig, firm.linexp(0, 1, 700, 3200)) * firm.linlin(0, 1, 0.5, 1) * amp;
  // hs_body, for this alone: through the hall it would lose its place in the middle
  sig = (sig * 0.85) + ([[110, 0.5, 1], [196, 0.4, 0.9], [290, 0.35, 0.8], [440, 0.35, 0.6], [1100, 0.5, 0.45]].collect { |r|
    BPF.ar(sig, r[0], r[1], r[2]) }.sum * 0.42);
  Line.kr(0, 0, 0.6, doneAction: 2);
  Out.ar(mix, sig ! 2);
  Out.ar(send, HPF.ar(sig, 160) * 0.05 ! 2);
});

// A string joins the heart's sequence, or leaves it: two of its harmonics,
// quietly, rising or falling
{ |name, ratios|
  write.(name, { |midi = 62, pan = 0, amp = 0.07|
    var hz = midi.midicps;
    var sig = ratios.collect { |r, i|
      SinOsc.ar(hz * r) * EnvGen.ar(Env([0, 0, 1, 0], [i * 0.085, 0.004, 0.35], [0, 0, -5])) }.sum;
    sig = sig + (BPF.ar(WhiteNoise.ar, 4200, 0.4) * EnvGen.ar(Env.perc(0.001, 0.015)) * 0.3);
    Line.kr(0, 0, 0.5, doneAction: 2);
    sig = Pan2.ar(sig * amp, pan);
    Out.ar(mix, sig);
    Out.ar(send, sig * 0.7);
  });
}.valueArray([\hs_take, [2, 3]]);
{ |name, ratios|
  write.(name, { |midi = 62, pan = 0, amp = 0.07|
    var hz = midi.midicps;
    var sig = ratios.collect { |r, i|
      SinOsc.ar(hz * r) * EnvGen.ar(Env([0, 0, 1, 0], [i * 0.085, 0.004, 0.3], [0, 0, -5])) }.sum;
    sig = sig + (BPF.ar(WhiteNoise.ar, 2400, 0.4) * EnvGen.ar(Env.perc(0.001, 0.015)) * 0.3);
    Line.kr(0, 0, 0.5, doneAction: 2);
    sig = Pan2.ar(sig * amp, pan);
    Out.ar(mix, sig);
    Out.ar(send, sig * 0.5);
  });
}.valueArray([\hs_release, [3, 2]]);

// The page is listening for a heart: breath that climbs from D3 to D4 as
// far as the reading has come (0..1), and is gone at the first beat
write.(\hs_listen, { |far = 0, amp = 0.05, gate = 1|
  var p = Lag.kr(far, 0.6), hz = (50 + (12 * p)).midicps;
  var air = Resonz.ar(PinkNoise.ar ! 2, hz * [2, 2.01], 0.02, 5) + Resonz.ar(PinkNoise.ar ! 2, hz * [4.01, 4], 0.015, 3);
  var tone = SinOsc.ar(hz * [2, 2.004]) * 0.16 + (SinOsc.ar(hz * [3.003, 3]) * 0.07 * p);
  var sig = (air + tone) * LFNoise2.kr(0.7 ! 2).range(0.6, 1) * p.linlin(0, 1, 0.45, 1) * amp
    * EnvGen.kr(Env.asr(1.2, 1, 0.5, \sin), gate, doneAction: 2);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.8);
});

// A finger is near: breath through a narrow resonance two octaves above
// the string, about -40 dBFS at the string. near 0..1
write.(\hs_hover, { |midi = 57, near = 0, pan = 0, amp = 0.5, gate = 1|
  var hz = (midi + 24).midicps;
  var air = Resonz.ar(PinkNoise.ar, hz * [1, 1.004, 2.003], [0.012, 0.012, 0.01], [1, 1, 0.35]).sum;
  var sig = air * LFNoise2.kr(7).range(0.5, 1) * Lag.kr(near, 0.05).squared * amp
    * EnvGen.kr(Env.asr(0.04, 1, 0.12, \sin), gate, doneAction: 2);
  sig = Pan2.ar(sig, pan);
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.5);
});

// A string drawn aside: a slow sawtooth, each of its teeth a slip that
// rings resonances at the string's pitch, which climbs a semitone over the
// pull (0..1), as the slips come faster
write.(\hs_bow, { |midi = 57, pull = 0, pan = 0, amp = 0.3, gate = 1|
  var p = Lag.kr(pull, 0.05), hz = (midi + p).midicps;
  var rate = p.linexp(0, 1, 13, 46) * LFNoise1.kr(9).range(0.8, 1.2);
  var slips = HPF.ar(LFSaw.ar(rate), 60) + (Saw.ar(hz * 0.5) * 0.12);
  var sig = BPF.ar(slips, (hz * [1, 2, 3.01, 5.02]).clip(60, 9000), 0.05, [1, 0.8, 0.6, 0.4]).sum;
  sig = (sig * 3).tanh * p.linlin(0, 1, 0.25, 1);
  // The fingers closing on the string
  sig = sig + (BPF.ar(WhiteNoise.ar, 2400, 0.6) * EnvGen.ar(Env.perc(0.001, 0.02, 1, -5)) * 0.6);
  sig = sig * amp * EnvGen.kr(Env.asr(0.03, 1, 0.04), gate, doneAction: 2);
  sig = Pan2.ar(HPF.ar(sig, 120), Lag.kr(pan, 0.05));
  Out.ar(mix, sig);
  Out.ar(send, sig * 0.2);
});

// A palm that lets everything go: felt, and a thump at 120 Hz with harmonics a
// laptop can play. Over within 80 ms, and dry, so silence follows
write.(\hs_thud, { |amp = 0.4, pan = 0, colour = 1|
  var thump = (SinOsc.ar(EnvGen.ar(Env([190, 120], [0.02], \exp))) * 2.2).tanh + SinOsc.ar(240, 0, 0.6) + SinOsc.ar(361, 0, 0.45);
  var felt = LPF.ar(BrownNoise.ar(2) + WhiteNoise.ar(1.2), 900 * colour) * EnvGen.ar(Env.perc(0.001, 0.04, 1, -4));
  var env = EnvGen.ar(Env([0, 1, 0], [0.002, 0.08], [0, -3.5]), doneAction: 2);
  Out.ar(mix, Pan2.ar(((thump * 0.5) + felt) * env * amp, pan));
});

// A sweep's reward. The swept strings (n0..n7, midi; count of them) swell
// for 400 ms an octave up (sound.js adds it, and the level's lift), soft
// sines that beat slowly; then five sparks (s0..s4) climb the scale,
// 70 ms apart, from the middle outward. dir: which way the sweep went
write.(\hs_bloom, { |amp = 0.2, count = 5, dir = 1, bright = 0.5|
  var notes = 8.collect { |i| ("n" ++ i).asSymbol.kr(74) };
  var sparks = 5.collect { |i| ("s" ++ i).asSymbol.kr(86) };
  var env = EnvGen.ar(Env([0, 1, 0.55, 0], [0.4, 0.6, 2.4], [0.5, -2, -3]), doneAction: 2);
  var swell = notes.collect { |m, i|
    var hz = m.midicps, on = (i < count);
    var beat = SinOsc.kr(2.3 + (i * 0.37), i).range(0.45, 1);
    Pan2.ar((SinOsc.ar(hz) + SinOsc.ar(hz * 1.003) + SinOsc.ar(hz * 2, 0, 0.25 * bright)) * beat * on, i.linlin(0, 7, -0.5, 0.5)) }.sum;
  var glitter = sparks.collect { |m, i|
    var hz = m.midicps, at = 0.4 + (i * 0.07);
    var e = EnvGen.ar(Env([0, 0, 1, 0], [at, 0.002, 0.9], [0, 0, -6]));
    var tick = EnvGen.ar(Env([0, 0, 1, 0], [at, 0.001, 0.03], [0, 0, -5]));
    Pan2.ar((SinOsc.ar(hz) * e) + (SinOsc.ar(hz * 3.01) * tick * (0.3 + (0.5 * bright))), [0, -0.25, 0.35, -0.5, 0.65][i] * dir) }.sum;
  var sig = (swell * env * 0.16 * (5 / count.max(1)).sqrt) + (glitter * 0.55);
  // A breath in front, so the answer is there at once and the swell grows out of it
  sig = sig + (BPF.ar(PinkNoise.ar, 3600, 0.5) * EnvGen.ar(Env.perc(0.002, 0.12, 1, -5)) * 0.5);
  sig = sig * amp;
  Out.ar(mix, sig * 0.7);
  Out.ar(send, sig * 0.8);
});

// The hall: eight modulated delay lines mixed by a Hadamard matrix, damped
// and cut low in the loop, after 20 ms of predelay. t_hush empties it: a
// palm that stops every ringing string stops the room too
write.(\hs_verb, { |t60 = 2.5, damp = 0.45, amp = 0.9, t_hush = 0|
  var times = [0.0431, 0.0533, 0.0617, 0.0719, 0.0811, 0.0923, 0.1039, 0.1151];
  // Shut in 30 ms, for longer than the longest line, then open again
  var open = 1 - EnvGen.kr(Env([0, 1, 1, 0], [0.03, 0.17, 0.03]), t_hush);
  var lines, h, in = DelayN.ar(LeakDC.ar(In.ar(send, 2)), 0.03, 0.02);
  [0.0047, 0.0083, 0.0127, 0.0191].do { |a, i|
    in = AllpassC.ar(in, 0.03, [a, a * 1.07] + SinOsc.kr(0.31 + (i * 0.13), [0, 1.3], 0.0002), 0.09) };
  lines = InFeedback.ar(fb, 8);
  lines = lines.collect { |x, i|
    // The bus itself delays by one block
    var y = DelayC.ar(x, 0.13, times[i] - ControlDur.ir + SinOsc.kr(0.11 + (i * 0.057), i, 0.0003));
    y = LPF.ar(y, damp.linexp(0, 1, 11000, 2200));
    HPF.ar(y, 120) * (0.001 ** (times[i] / t60)) * open };
  h = lines;
  [1, 2, 4].do { |s| h = 8.collect { |i|
    if((i & s) == 0) { h[i] + h[i + s] } { h[i - s] - h[i] } } };
  h = h * 8.sqrt.reciprocal;
  Out.ar(fb, (h + in.wrapExtend(8)).softclip);
  Out.ar(mix, [lines[0] + lines[2] + lines[4] + lines[6], lines[1] + lines[3] + lines[5] + lines[7]] * 0.4 * amp * open);
});

// Mastering: low cut at 30 Hz, the sides cut below 140 Hz (one centred low
// end), a soft-kneed 2.5:1 compressor, then a limiter that looks 3 ms ahead
write.(\hs_master, { |gain = 2.6, amp = 1, ceiling = -3|
  var sig = HPF.ar(In.ar(mix, 2), 30) * gain;
  var mid = sig.sum * 0.5, side = HPF.ar((sig[0] - sig[1]) * 0.5, 140);
  var lvl = (LPF.ar(mid.squared + side.squared, 25).max(1e-10).sqrt).ampdb;
  var over = lvl + 17, slope = 1 - 2.5.reciprocal, knee = 12;
  var gr = Select.ar((over > (knee / -2)) + (over > (knee / 2)),
    [DC.ar(0), slope * (over + (knee / 2)).squared / (2 * knee), slope * over]);
  gr = LagUD.ar(gr, 0.006, 0.18);
  sig = [mid + side, mid - side] * gr.neg.dbamp;
  sig = Limiter.ar(LeakDC.ar(sig), ceiling.dbamp, 0.003);
  Out.ar(0, sig * Lag.kr(amp, 0.1) * EnvGen.kr(Env([0, 1], [0.1])));
});

0.exit;
)
