// Static server for the repo with cross-origin isolation headers, so
// performance.now() keeps microsecond precision in Chrome and Firefox.
//
// Usage: node test/serve.mjs [--port 8080] [--root <dir>] [--mbps 20]
// mbps: a slow connection

import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, join, normalize, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.xml': 'text/xml', '.md': 'text/plain; charset=utf-8',
  '.tflite': 'application/octet-stream', '.webm': 'video/webm', '.y4m': 'application/octet-stream',
};

const CHUNK = 262144;

export function serve(root, port = 0, mbps = Infinity) {
  // One response after the other, as Cloudflare sends them: a small file
  // waits behind the large ones asked for before it
  let line = Promise.resolve();
  const send = (res, body) => line = line.then(async () => {
    for (let at = 0; at < body.length && !res.destroyed; at += CHUNK) {
      res.write(body.subarray(at, at + CHUNK));
      await new Promise(ok => setTimeout(ok, 8 * CHUNK / (mbps * 1000)));
    }
    res.end();
  });
  const server = createServer(async (req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (path.endsWith('/')) path += 'index.html';
    const headers = {
      'Content-Type': TYPES[extname(path)] || 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
      // As _headers does on the site
      'Cache-Control': /^\/vendor\//.test(path) ? 'public, max-age=31536000, immutable' : 'no-store',
    };
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, headers);
      if (mbps < Infinity) await send(res, body);
      else res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise(ok => server.listen(port, () => ok(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const root = resolve(arg('root', join(dirname(fileURLToPath(import.meta.url)), '..')));
  const server = await serve(root, Number(arg('port', 8080)), Number(arg('mbps', Infinity)));
  console.log(`Serving ${root} at http://localhost:${server.address().port}/ (COOP/COEP on)`);
}
