// Harmony that wanders with the pulse: a key, a mode and four voices that
// always move the shortest way. Pure module; give it a seeded random().
//
// Brightness picks the mode on one tonic, from lydian through ionian,
// mixolydian and dorian to aeolian. Neighbours differ by one note, and the
// mode moves one step per chord, so light changes a note at a time. Chords
// are stacked from the mode: ninths by default, with 6/9, suspended, add9
// and quartal colours. The key moves by a fifth, up when the heart speeds
// up and down when it slows, with a random walk under it so it wanders at
// rest too; a pivot chord both keys share covers the move.
//
// SPDX-License-Identifier: GPL-3.0-only

export const MODES = [
  ['LYDIAN', [0, 2, 4, 6, 7, 9, 11]],
  ['IONIAN', [0, 2, 4, 5, 7, 9, 11]],
  ['MIXOLYDIAN', [0, 2, 4, 5, 7, 9, 10]],
  ['DORIAN', [0, 2, 3, 5, 7, 9, 10]],
  ['AEOLIAN', [0, 2, 3, 5, 7, 8, 10]],
];
const NAMES = ['C', 'DB', 'D', 'EB', 'E', 'F', 'GB', 'G', 'AB', 'A', 'BB', 'B'];
// Upper voices as scale steps above the root; the bass has the root
const STRUCTURES = {
  ninth: [2, 4, 6, 8],
  sixNine: [2, 4, 5, 8],
  add9: [0, 2, 4, 8],
  sus: [3, 4, 6, 8],
  quartal: [0, 3, 6, 2],
};
const DEGREE_WEIGHT = [1, 0.7, 0.55, 0.95, 0.6, 0.85, 0.3];
const LOW = 50, HIGH = 82;       // the voices' range, MIDI
const BASS_LOW = 33;             // to 44: 55–104 Hz
const RECENT = 4;
const VOICE = {move: 0.16, centre: 0.05, width: 0.045};
export const mod = (a, n) => ((a % n) + n) % n;

const PERMS = (function perms(a) {
  return a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p]));
})([0, 1, 2, 3]);

// Minor ninths and low close intervals sound like mistakes in slow pads
function clean(notes) {
  for (let i = 0; i < notes.length; i++) {
    for (let j = i + 1; j < notes.length; j++) {
      const d = notes[j] - notes[i];
      if (d === 0 || (d > 12 && d % 12 === 1)) return false;
      if (d === 1 || (d < 3 && notes[i] < 55)) return false;
    }
  }
  return true;
}

// Four notes with these pitch classes, near the last ones, around `centre`
// and `width` semitones wide; null if none is clean
export function voiceLead(pcs, last, bass, centre, width) {
  let best = null;
  // Where voice i can take pitch class k, nearest first
  const reach = last.map(from => pcs.map(pc => {
    const up = from + mod(pc - from, 12);
    return [up, up - 12, up + 12].filter(n => n >= LOW && n <= HIGH && Math.abs(n - from) <= 14);
  }));
  for (const perm of PERMS) {
    const [A, B, C, D] = perm.map((k, i) => reach[i][k]);
    for (const a of A) for (const b of B) for (const c of C) for (const d of D) {
      const moved = Math.abs(a - last[0]) + Math.abs(b - last[1]) + Math.abs(c - last[2]) + Math.abs(d - last[3]);
      if (best && VOICE.move * moved >= best.cost) continue;
      const v = [a, b, c, d], s = [...v].sort((x, y) => x - y);
      if (!clean([bass, ...s])) continue;
      const mid = (s[0] + s[1] + s[2] + s[3]) / 4;
      const cost = VOICE.move * moved + VOICE.centre * Math.abs(mid - centre) + VOICE.width * Math.abs(s[3] - s[0] - width);
      if (!best || cost < best.cost) best = {voices: v, cost, moved};
    }
  }
  return best;
}

function quality(root, scale, steps, degree) {
  const at = s => mod(scale[mod(degree + s, 7)] - scale[degree], 12), third = at(2), seventh = at(6);
  const minor = third === 3, major7 = seventh === 11;
  const name = steps === STRUCTURES.sixNine ? (minor ? 'MIN6/9' : '6/9') : steps === STRUCTURES.add9 ? (minor ? 'MIN ADD9' : 'ADD9')
    : steps === STRUCTURES.sus ? '9SUS' : steps === STRUCTURES.quartal ? 'QUARTAL'
    : minor ? (major7 ? 'MIN MAJ9' : 'MIN9') : major7 ? 'MAJ9' : '9';
  return `${NAMES[root]}${name.startsWith('MIN ') || name === 'QUARTAL' ? ' ' : ''}${name}`;
}

export class Harmony {
  constructor({random = Math.random, tonic = Math.floor(random() * 12)} = {}) {
    this.random = random;
    this.tonic = tonic;
    this.mode = 1;               // ionian
    this.drift = 0;              // towards the next key, ±1 moves
    this.recent = [];
    this.voices = [57, 62, 66, 71];
    this.chord = null;
  }

  keyName() { return `${NAMES[this.tonic]} ${MODES[this.mode][0]}`; }

  // Every clean chord of a key: {degree, root, steps, pcs}
  candidates(tonic, mode) {
    const scale = MODES[mode][1], out = [];
    for (let degree = 0; degree < 7; degree++) {
      const pc = s => mod(tonic + scale[mod(degree + s, 7)], 12), root = pc(0);
      // No diminished fifths on the root, no flat ninths above it
      if (mod(pc(4) - root, 12) !== 7) continue;
      for (const [name, steps] of Object.entries(STRUCTURES)) {
        const pcs = steps.map(pc);
        if (pcs.some(p => mod(p - root, 12) === 1)) continue;
        if (name === 'sus' && pcs.some(p => mod(p - root, 12) === 6)) continue;
        out.push({degree, root, name, steps, pcs, scale});
      }
    }
    return out;
  }

  // The next chord. brightness 0..1; trend −1..1 the heart slowing or
  // speeding; spread, lean, raised, energy as in gestures.js; home: resolve
  // to the tonic
  next({brightness = 0.7, trend = 0, spread = 0.3, lean = 0, raised = 0, energy = 0, home = false} = {}) {
    const want = Math.min(4, Math.max(0, (1 - brightness) * 4));
    if (Math.abs(want - this.mode) > 0.6) this.mode += Math.sign(want - this.mode);
    this.drift += 0.3 * trend + 0.65 * (this.random() + this.random() - 1);
    let list = this.candidates(this.tonic, this.mode), modulated = false;
    if (Math.abs(this.drift) >= 1 && !home) {
      const tonic = mod(this.tonic + 7 * Math.sign(this.drift), 12);
      const key = c => `${c.root}:${[...c.pcs].sort().join()}`, theirs = this.candidates(tonic, this.mode);
      const ours = new Set(list.map(key)), pivots = theirs.filter(c => ours.has(key(c)));
      if (pivots.length) { [this.tonic, this.drift, modulated] = [tonic, 0, true]; list = pivots; }
    }
    if (home) list = list.filter(c => c.degree === 0 && ['ninth', 'add9', 'sixNine'].includes(c.name));
    const centre = 63 + 6 * raised - 2 * Math.max(0, lean), width = 13 + 15 * spread;
    const taste = {ninth: 1, sixNine: 0.45 + 0.4 * brightness, add9: 0.4 + 0.3 * brightness,
      sus: 0.45 + 0.4 * energy, quartal: 0.2 + 0.7 * Math.max(0, lean)};
    const scored = [];
    for (const c of list) {
      const bass = BASS_LOW + mod(c.root - BASS_LOW, 12), lead = voiceLead(c.pcs, this.voices, bass, centre, width);
      if (!lead) continue;
      const again = this.recent.lastIndexOf(c.root), step = this.chord ? mod(c.root - this.chord.root, 12) : 0;
      if (this.chord && c.root === this.chord.root && !home && lead.moved === 0) continue;
      const u = Math.log(DEGREE_WEIGHT[c.degree] * taste[c.name]) - lead.cost
        - (again < 0 ? 0 : 0.45 * (again + 1)) + ([5, 7].includes(step) ? 0.35 : [2, 10, 3, 4, 8, 9].includes(step) ? 0.15 : 0);
      scored.push({c, bass, lead, u});
    }
    // Softmax: a little freer with more energy
    const T = 0.35 + 0.35 * energy, top = Math.max(...scored.map(s => s.u));
    const w = scored.map(s => Math.exp((s.u - top) / T));
    let r = this.random() * w.reduce((a, b) => a + b, 0), i = 0;
    while (i < w.length - 1 && (r -= w[i]) > 0) i++;
    const {c, bass, lead} = scored[i];
    this.voices = lead.voices;
    this.recent.push(c.root);
    if (this.recent.length > RECENT) this.recent.shift();
    this.chord = {root: c.root, degree: c.degree, name: quality(c.root, c.scale, c.steps, c.degree), key: this.keyName(),
      voices: lead.voices, bass, pcs: [...new Set([c.root, ...c.pcs])], moved: lead.moved, modulated};
    return this.chord;
  }

  // Chord tones from lo up to hi, for the arpeggio and the bells
  tones(lo, hi) {
    const out = [];
    for (let n = lo; n <= hi; n++) if (this.chord?.pcs.includes(mod(n, 12))) out.push(n);
    return out;
  }
}
