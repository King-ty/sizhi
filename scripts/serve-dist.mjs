#!/usr/bin/env node
// Plain zero-dependency local static HTTP server for dist-web (no backend API, no special headers).
// Usage: node scripts/serve-dist.mjs [--port 4179] [--host 127.0.0.1]

import { sendCatalog } from '../adapters/node-send-catalog.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-web');

/**
 * @param {string} flag
 * @param {string} fallback
 */
function argVal(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PORT = Number(process.env.PORT || argVal('--port', '4179'));
const HOST = process.env.HOST || argVal('--host', '127.0.0.1');

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function createPlainStaticServer() {
  return http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath.startsWith('/api/') || urlPath === '/api') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('no backend api');
      return;
    }
    let rel = urlPath.replace(/^\/+/, '');
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const full = path.resolve(DIST, rel);
    if (!full.startsWith(DIST + path.sep) && full !== DIST) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    if (rel === 'model-data/models-index.json') {
      void sendCatalog(req, res, fs.readFileSync(full)).catch(() => res.destroy());
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(fs.readFileSync(full));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createPlainStaticServer();
  server.listen(PORT, HOST, () => {
    console.log(`[serve-dist] 纯静态服务已启动：http://${HOST}:${PORT}/ （目录 dist-web，无后端 API）`);
  });
}
