// Static server for the repo with cross-origin isolation headers, so
// performance.now() keeps microsecond precision in Chrome and Firefox.
//
// Usage: node test/serve.mjs [--port 8080] [--root <dir>]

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

export function serve(root, port = 0) {
  const server = createServer(async (req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (path.endsWith('/')) path += 'index.html';
    const headers = {
      'Content-Type': TYPES[extname(path)] || 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    };
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, headers);
      res.end(body);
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
  const server = await serve(root, Number(arg('port', 8080)));
  console.log(`Serving ${root} at http://localhost:${server.address().port}/ (COOP/COEP on)`);
}
