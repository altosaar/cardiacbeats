// Import ME-rPPG (github.com/KegangWangCCNU/ME-rPPG, MIT) into models/merppg/:
// model.onnx as is, and its initial state (state.json, 36 tensors, 7 MB of
// JSON) as float32 little-endian state.bin plus state-layout.json (names and
// shapes, in the model's input order). Checks the upstream files' hashes.
//
// Usage: node tools/import-merppg.mjs ~/projects/ME-rPPG
//
// SPDX-License-Identifier: GPL-3.0-only

import {readFile, writeFile, mkdir, copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const SRC = process.argv[2];
if (!SRC) throw new Error('usage: node tools/import-merppg.mjs <ME-rPPG checkout>');
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'merppg');
// Upstream commit 3241df8
const SHA256 = {
  'model.onnx': '9e0277fa4c0fb486c52818775fc83450901fc4d76e0ff98da64124443211e093',
  'state.json': 'dfdc891f5485e497a0f6cfb5e68ae41e061f0588a83802bebe71a037c4ceb59c',
};

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
for (const [name, want] of Object.entries(SHA256)) {
  const got = sha256(await readFile(join(SRC, name)));
  if (got !== want) throw new Error(`${name}: sha256 ${got}, expected ${want}`);
}

const shapeOf = a => Array.isArray(a) ? [a.length, ...shapeOf(a[0])] : [];
const state = JSON.parse(await readFile(join(SRC, 'state.json'), 'utf8'));
const layout = [], parts = [];
for (const [name, value] of Object.entries(state)) {
  const data = Float32Array.from(value.flat(Infinity));
  const shape = shapeOf(value);
  if (data.length !== shape.reduce((a, b) => a * b, 1)) throw new Error(`${name}: ragged`);
  layout.push({name, shape});
  parts.push(data);
}
const total = parts.reduce((n, p) => n + p.length, 0), bin = new Float32Array(total);
let at = 0;
for (const p of parts) { bin.set(p, at); at += p.length; }

await mkdir(OUT, {recursive: true});
await copyFile(join(SRC, 'model.onnx'), join(OUT, 'model.onnx'));
await copyFile(join(SRC, 'LICENSE'), join(OUT, 'LICENSE'));
await writeFile(join(OUT, 'state.bin'), new Uint8Array(bin.buffer));    // little-endian on every supported host
await writeFile(join(OUT, 'state-layout.json'), JSON.stringify(layout) + '\n');
console.log(`models/merppg: ${layout.length} state tensors, ${total} floats (${(4 * total / 1e6).toFixed(2)} MB)`);
