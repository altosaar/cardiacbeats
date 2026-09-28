// Load the vendored OpenCV.js 3.4.20 (a UMD script) under Node.

import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'opencv.js@3.4.20', 'opencv.js');

export async function loadOpenCv() {
  const module = {exports: {}};
  new Function('module', 'exports', 'require', '__dirname', await readFile(PATH, 'utf8'))(
    module, module.exports, createRequire(PATH), dirname(PATH));
  const cv = module.exports;
  await new Promise(resolve => { if (cv.Mat) resolve(); else cv.onRuntimeInitialized = resolve; });
  // cv is a thenable that never settles to a plain value; hide it from await
  delete cv.then;
  globalThis.cv = cv;
  return cv;
}
