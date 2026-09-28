// Check every vendored file against vendor/manifest.json (SRI sha384), and
// that nothing under vendor/ is missing from the manifest.
//
// Usage: node test/verify-vendor.mjs [--update]

import {readFile, writeFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, dirname, relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const VENDOR = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor');
const MANIFEST = join(VENDOR, 'manifest.json');

async function files(dir) {
  const out = [];
  for (const e of await readdir(dir, {withFileTypes: true})) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await files(p));
    else if (p !== MANIFEST) out.push(p);
  }
  return out;
}

const sri = async p => 'sha384-' + createHash('sha384').update(await readFile(p)).digest('base64');
const manifest = JSON.parse(await readFile(MANIFEST, 'utf8'));
let failed = 0;
for (const path of await files(VENDOR)) {
  const key = relative(VENDOR, path);
  const hash = await sri(path);
  if (process.argv.includes('--update')) {
    manifest[key] = {...manifest[key], integrity: hash};
  } else if (manifest[key]?.integrity !== hash) {
    console.log(`FAIL ${key}: ${manifest[key] ? 'hash mismatch' : 'not in manifest'}`);
    failed++;
  }
}
if (process.argv.includes('--update')) await writeFile(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
else console.log(failed ? `${failed} vendored files failed` : 'vendor OK');
process.exit(failed ? 1 : 0);
