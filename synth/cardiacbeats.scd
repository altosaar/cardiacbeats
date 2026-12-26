// SynthDefs of the page's sound (src/sound.js plays them on SuperSonic).
// Build: npm run synths   (SuperCollider 3.14, writes synth/defs/)
//
// Signal flow, by bus:
//   voices ─► PAD ─► cb_padfx (mouth filter, vowel, duck) ─► MIX, SEND
//   bells, arp, crash ──────────────────────────────────► MIX, SEND
//   SEND ─► cb_hall (8-line feedback delay network, shimmer) ─► MIX
//   kick ─► MIX, and its envelope ─► KEY, which ducks the pad (10 dB, 17 dB
//     below 220 Hz) and the hall (4 dB)
//   MIX ─► cb_master (compressor, room, tape, limiter) ─► speakers
//
// No LocalBuf, LocalIn or LocalOut: SuperSonic ignores them in SynthDefs
// from released SuperColliders, so the hall feeds back through private buses.
//
// SPDX-License-Identifier: GPL-3.0-only
(
var pad = 16, send = 20, key = 22, mix = 24, fb = 32;
var dir = thisProcess.nowExecutingPath.dirname +/+ "defs";
var write = { |name, func| SynthDef(name, func).writeDefFile(dir); ("wrote " ++ name).postln };

// Gain of a duck: key (0..1) scales a broadband dip and a deeper one below
// 220 Hz, where the kick is. petrograph's ducker (8 dB broadband plus 9 dB
// carved from the key's own band), its band moved from speech to the kick
var duck = { |sig, k, broad, low|
  var lows = LPF.ar(LPF.ar(sig, 220), 220);
  ((sig - lows) * (k * broad.neg).dbamp) + (lows * (k * (broad + low).neg).dbamp)
};

// The heartbeat. The click starts on the beat, within 1 ms; the knock
// comes in over 4 ms and rings for 150 ms, and the body swells in over
// 6 ms while its pitch falls, for weight without a hard edge. freq follows the harmony (sound.js: the chord's root or fifth),
// and the knock lands two and three octaves above it, so what phones and laptops
// play of the kick (nothing below about 200 Hz) is in tune with the chord.
// conf 0..1 is how sure the beat filter is: an unsure kick is rounder and
// a little quieter
write.(\cb_kick, { |freq = 48, amp = 0.8, conf = 1, rel = 0.42|
  var c = conf.clip(0, 1);
  var pitch = EnvGen.ar(Env([freq * 6, freq * 2, freq], [0.018, 0.095], \exp));
  var env = EnvGen.ar(Env([0, 1, 0.75, 0], [0.006, 0.08, 0.33], [2, -2, -4]));
  var body = (SinOsc.ar(pitch) * env * (1.3 + (1.4 * c))).tanh * 0.6;
  var sweep = EnvGen.ar(Env([freq * 7, freq * 4], [0.03], \exp));
  var knock = (SinOsc.ar(sweep) + (SinOsc.ar(sweep * 2) * 0.5))
    * EnvGen.ar(Env.perc(0.004, 0.15, 1, -4)) * (0.38 + (0.32 * c));
  // A little off the knock's top: its edge, not its pitch
  var soft = LPF.ar(knock, 900);
  var click = BPF.ar(WhiteNoise.ar, 2600, 0.7) * EnvGen.ar(Env.perc(0.001, 0.014, 1, -6)) * (0.08 + (0.24 * c));
  var sig = (body + soft + click) * amp * c.linlin(0, 1, 0.62, 1);
  // The duck's envelope: down in 15 ms, back over most of the beat
  var k = EnvGen.ar(Env([0, 1, 0], [0.015, rel.max(0.4)], [1, 2]), doneAction: 2);
  Out.ar(mix, sig ! 2);
  Out.ar(key, k * c.linlin(0, 1, 0.6, 1));
});

// One pad voice, held for the whole session: chords change by gliding each
// voice to its next note, so harmony moves like one body turning
write.(\cb_voice, { |midi = 60, glide = 1.2, amp = 0.1, gate = 1, pan = 0, detune = 6, warm = 0.5|
  var f = VarLag.kr(midi, glide, warp: \sine);
  var d = Lag.kr(detune, 0.3) * 0.01;
  var drift = LFNoise2.kr(0.21 ! 3, d);
  var hz = f.midicps;
  // Full sawtooths: the mouth's filter needs harmonics to uncover
  var saws = Mix(Saw.ar((f + (drift + [d, d.neg, 0])).midicps, [0.42, 0.42, 0.34]));
  var sine = SinOsc.ar(hz, 0, 0.3);
  var sig = LPF.ar(saws, (hz * Lag.kr(warm, 0.25).linexp(0, 1, 14, 50)).clip(200, 15000)) + sine;
  var swell = LFNoise2.kr(0.13).range(0.65, 1);
  sig = sig * swell * Lag.kr(amp, 0.6) * EnvGen.kr(Env.asr(3, 1, 4, \sin), gate, doneAction: 2);
  Out.ar(pad, Pan2.ar(sig, Lag.kr(pan, 1)));
});

// The bass under the pad: a sine with enough drive to be heard on a phone
write.(\cb_bass, { |midi = 36, glide = 0.7, amp = 0.2, gate = 1|
  var hz = VarLag.kr(midi, glide, warp: \sine).midicps;
  var sig = (SinOsc.ar(hz) * 1.7).tanh * 0.6 + (LPF.ar(VarSaw.ar(hz * [1.002, 0.998], 0, 0.3).sum, hz * 5) * 0.22);
  sig = sig * Lag.kr(amp, 0.5) * EnvGen.kr(Env.asr(2, 1, 3, \sin), gate, doneAction: 2);
  Out.ar(pad, sig ! 2);
});

// The pad through your mouth: a resonant low-pass follows its opening, and
// three formants go from "oo" to "ah" with it. The resonance rises while
// the mouth moves, so it squelches rather than just brightening
write.(\cb_padfx, { |mouth = 0, tone = 0.5, near = 0, stereo = 1, wet = 0.4, depth = 10|
  var in = In.ar(pad, 2), k = In.ar(key, 1);
  var m = Lag2.kr(mouth.clip(0, 1), 0.045), t = Lag.kr(tone, 0.2), n = Lag.kr(near, 0.2);
  var moving = LagUD.kr((m - Lag.kr(m, 0.18)).abs * 5, 0.02, 0.35).clip(0, 1);
  var cutoff = (m.linexp(0, 1, 760, 9000) * t.linexp(0, 1, 0.75, 1.7) * n.linlin(0, 1, 1, 0.8)).clip(120, 12000);
  // The ladder loses level as its resonance rises: give it back, and more
  // as the mouth opens
  var res = 0.7 + (m * 0.7) + (moving * 1.5);
  var filt = MoogFF.ar(in * 1.2, cutoff, res) * (1 + (res * 0.45)) * m.linlin(0, 1, 1, 1.25);
  var formants = [[310, 700], [820, 1180], [2300, 2650]].collect { |ends, i|
    BPF.ar(in, m.linexp(0, 1, ends[0], ends[1]), [0.16, 0.12, 0.09][i], [3.2, 2.4, 1.2][i]) }.sum;
  var sig = filt + (formants * (0.12 + (m * 0.5) + (moving * 0.35)));
  var mid = sig.sum * 0.5, side = (sig[0] - sig[1]) * 0.5 * Lag.kr(stereo, 0.2);
  sig = duck.([mid + side, mid - side], k, depth, 7);
  Out.ar(mix, sig * n.linlin(0, 1, 1, 1.12));
  Out.ar(send, HPF.ar(sig, 180) * Lag.kr(wet, 0.25));
});

// A blink: a plucked chime, short and mostly dry, like a pizzicato, with
// 8 ms of attack so it does not click. Its
// overtone is an octave up and gone in a tenth of a second (a harmonic
// pluck, not a glassy clang); the top is rolled off, and a third of it
// goes to the hall
write.(\cb_bell, { |midi = 84, amp = 0.2, pan = 0, dry = 0.7, decay = 0.55, ratio = 2, wet = 0.35|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env.perc(0.008, decay, 1, -6), doneAction: 2);
  var mod = SinOsc.ar(hz * ratio) * hz * EnvGen.ar(Env.perc(0.005, 0.1, 1.1, -6));
  var sig = (SinOsc.ar(hz + mod) + SinOsc.ar(hz * 1.003, 0, 0.5)) * env;
  var pluck = BPF.ar(PinkNoise.ar, 3200, 0.8) * EnvGen.ar(Env.perc(0.004, 0.025)) * 0.4;
  var st = Pan2.ar(LPF.ar(sig + pluck, 5200) * amp, pan);
  Out.ar(mix, st * dry);
  Out.ar(send, st * wet);
});

// A pinch: a crash cymbal, slow to die away. Six square waves at an 808
// cymbal's ratios plus noise, high-passed. A little crunch: a copy sampled
// and held at 9 kHz is mixed in and the sum is soft-clipped. Smooth: 4 ms
// of attack, and a low-pass that closes from 15 kHz to 5 kHz as it rings,
// so the tail is a soft wash and not a hiss. Half of it goes to the hall
write.(\cb_crash, { |amp = 0.175, pan = 0, decay = 5, crunch = 0.45, wet = 0.5|
  var env = EnvGen.ar(Env([0, 1, 0.5, 0], [0.004, 0.4, decay], [2, -2, -3]), doneAction: 2);
  var metal = Mix(Pulse.ar([205.3, 304.4, 369.6, 522.7, 540, 800] * 3, 0.5)) / 6;
  var sig = HPF.ar(BPF.ar(metal, 9500, 0.8, 2.5) + (metal * 0.4) + WhiteNoise.ar(0.35), 3400);
  sig = ((sig + (Latch.ar(sig, Impulse.ar(9000)) * crunch)) * 1.5).tanh;
  sig = LPF.ar(sig, EnvGen.ar(Env([15000, 10500, 5200], [0.4, decay], \exp)));
  sig = Pan2.ar(sig * env * amp, pan);
  Out.ar(mix, sig);
  Out.ar(send, sig * wet);
});

// The arpeggio: a soft kalimba-like pluck. attack (s) and cut (a low pass
// at cut times the note's pitch) set it back: the notes that answer the
// body's movement come in slower and duller than the bells, the cymbals
// and the kick (src/conductor.js SOFT); the defaults leave it as struck
write.(\cb_pluck, { |midi = 72, amp = 0.12, pan = 0, tone = 0.5, decay = 0.7, wet = 0.35, attack = 0.002, cut = 40|
  var hz = midi.midicps;
  var env = EnvGen.ar(Env.perc(attack, decay, 1, -5), doneAction: 2);
  var tine = SinOsc.ar(hz * 4.02) * EnvGen.ar(Env.perc(attack / 2, 0.05 + (0.12 * tone), 1, -5)) * tone.linlin(0, 1, 0.12, 0.6);
  var sig = SinOsc.ar(hz + (SinOsc.ar(hz * 2) * hz * tone * env.squared)) + tine;
  var st = Pan2.ar(LPF.ar(sig, (hz * cut).clip(200, 18000)) * env * amp, pan);
  Out.ar(mix, st);
  Out.ar(send, st * wet);
});

// The hall: eight modulated delay lines mixed by a Hadamard matrix, with
// damping, a low cut in the loop, and two lines fed back an octave up
// (shimmer). t60 in seconds
write.(\cb_hall, { |t60 = 5, damp = 0.45, shimmer = 0.1, amp = 0.8, depth = 4|
  var k = In.ar(key, 1);
  var times = [0.0431, 0.0533, 0.0617, 0.0719, 0.0811, 0.0923, 0.1039, 0.1151];
  var t = Lag.kr(t60, 1.5).clip(0.5, 20), lines, h, shim, out;
  var in = DelayN.ar(LeakDC.ar(In.ar(send, 2)), 0.03, 0.03);
  [0.0047, 0.0083, 0.0127, 0.0191].do { |a, i|
    in = AllpassC.ar(in, 0.03, [a, a * 1.07] + SinOsc.kr(0.31 + (i * 0.13), [0, 1.3], 0.0002), 0.09) };
  lines = InFeedback.ar(fb, 8);
  lines = lines.collect { |x, i|
    // The bus itself delays by one block
    var time = times[i] - ControlDur.ir + SinOsc.kr(0.11 + (i * 0.057), i, 0.00035);
    var y = DelayC.ar(x, 0.13, time);
    y = LPF.ar(y, Lag.kr(damp, 0.4).linexp(0, 1, 11000, 2200));
    HPF.ar(y, 90) * (0.001 ** (times[i] / t)) };
  h = lines;
  [1, 2, 4].do { |s| h = 8.collect { |i|
    if((i & s) == 0) { h[i] + h[i + s] } { h[i - s] - h[i] } } };
  h = h * 8.sqrt.reciprocal;
  // Octave up, quietly, so it blooms over seconds and cannot run away
  shim = PitchShift.ar([lines[0], lines[3]], 0.19, 2, 0.002, 0.02) * Lag.kr(shimmer, 0.4).clip(0, 0.4);
  h = h.collect { |x, i| if(i < 2) { x + shim[i] } { x } };
  Out.ar(fb, (h + in.wrapExtend(8)).softclip);
  out = [lines[0] + lines[2] + lines[4] + lines[6], lines[1] + lines[3] + lines[5] + lines[7]] * 0.4;
  Out.ar(mix, duck.(out, k, depth, 4) * Lag.kr(amp, 0.5));
});

// Light mastering, after petrograph's chain (tools/mix_chain_oss.py):
// compressor −14 dB, 3.5:1, 20 dB soft knee, 3.8 / 180 ms; a small room
// with 17.4 ms predelay, −6 dB at 1409 Hz and a 10.6 kHz roll-off; tape:
// +1.2 dB head bump at 55 Hz, tanh, −1 dB shelf at 12 kHz; then a
// limiter in place of its loudnorm. Added for small speakers: harmonics of
// the band they cannot play, and one centred low end
write.(\cb_master, { |gain = 0.62, amp = 1, room = 0.1, ceiling = -2, bass = 0.55|
  var sig = HPF.ar(In.ar(mix, 2), 28) * gain;
  var mid = sig.sum * 0.5, side = HPF.ar((sig[0] - sig[1]) * 0.5, 140);
  var low = LPF.ar(LPF.ar(mid, 120), 120);
  var harm = LPF.ar(HPF.ar((low * 5).tanh, 200), 1100) * bass;
  // Keyed above 90 Hz, so the kick does not pump the whole mix twice
  var lvl = (LPF.ar(HPF.ar(mid, 90).squared, 25).max(1e-10).sqrt).ampdb;
  var over = lvl + 14, slope = 1 - 3.5.reciprocal, knee = 20;
  var gr = Select.ar((over > (knee / -2)) + (over > (knee / 2)),
    [DC.ar(0), slope * (over + (knee / 2)).squared / (2 * knee), slope * over]);
  var wet;
  gr = LagUD.ar(gr, 0.0038, 0.18);
  mid = mid + harm;
  sig = [mid + side, mid - side] * (3 - gr).dbamp;
  wet = FreeVerb2.ar(DelayN.ar(sig[0], 0.02, 0.01736), DelayN.ar(sig[1], 0.02, 0.01736), 1, 0.3, 0.673);
  wet = LPF.ar(BPeakEQ.ar(HPF.ar(wet, 150), 1409, 1, -6), 10633);
  sig = sig + (wet * room);
  sig = BHiShelf.ar(BPeakEQ.ar(sig, 55, 1, 1.2).tanh, 12000, 1, -1);
  sig = Limiter.ar(LeakDC.ar(sig), ceiling.dbamp, 0.005);
  Out.ar(0, sig * Lag.kr(amp, 0.3) * EnvGen.kr(Env([0, 1], [0.5])));
});

0.exit;
)
