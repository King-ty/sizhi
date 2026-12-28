// `sizhi serve`: local loopback-only HTTP server combining static Web UI, JSON API and MCP Streamable HTTP.
// All /api/* and /mcp endpoints require token auth (401 without); static assets served from dist-web.

import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createVerifierMcpServer } from './mcp-server.mjs';
import { getNodeRuntimeDeps, resolveNodeResourceSource, REPO_ROOT } from './node-runtime.mjs';
import { createSearchGraphRuntime } from './search-graph-runtime.mjs';
import {
  getModelSpecUseCase, listModelsUseCase, runModelUseCase, selfCheckUseCase, verifyQuoteUseCase,
} from '../lib/app/usecases.ts';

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
  '.map': 'application/json; charset=utf-8',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(body);
}

function readRawBody(req, maxBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('请求体过大（超过 32MB 上限）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function extractToken(req, urlObj) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const xToken = req.headers['x-sizhi-token'];
  if (typeof xToken === 'string' && xToken) return xToken;
  const q = urlObj.searchParams.get('token');
  return q || '';
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export async function startSizhiServe(opts = {}) {
  const host = opts.host || process.env.SIZHI_SERVE_HOST || '127.0.0.1';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`安全约束：sizhi serve 仅允许绑定本机回环地址（127.0.0.1 / localhost），收到：${host}`);
  }
  const port = opts.port !== undefined ? Number(opts.port) : Number(process.env.SIZHI_SERVE_PORT || 4321);
  const root = path.resolve(opts.root || REPO_ROOT);
  const exeDir = path.dirname(process.execPath);
  const distCandidates = opts.distDir
    ? [path.resolve(opts.distDir)]
    : [
        path.join(exeDir, 'web-ui'),
        path.join(exeDir, 'dist-web'),
        path.join(root, 'dist-web'),
        path.join(process.cwd(), 'dist-web'),
      ];
  const distDir = distCandidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) || distCandidates[0];
  const hasWebIndex = fs.existsSync(path.join(distDir, 'index.html'));
  const exeResourcesDir = path.join(exeDir, 'resources');
  const resourcesDir = opts.resourcesDir
    ? path.resolve(opts.resourcesDir)
    : (fs.existsSync(path.join(exeResourcesDir, 'model-data', 'models-index.json')) ? exeResourcesDir : null);
  let resourceSourcePromise = null;
  const getResourceSource = () => {
    if (!resourceSourcePromise) {
      resourceSourcePromise = Promise.resolve(resolveNodeResourceSource(root, {
        ...opts.bridgeOpts,
        ...(resourcesDir ? { resourcesDir } : {}),
      }));
    }
    return resourceSourcePromise;
  };
  const isForbiddenDataFile = (r) => {
    const base = path.basename(r);
    return base === 'manifest.json' || base === 'catalog.json' || base === 'summary.json'
      || base === 'verification-vectors.json' || base.startsWith('precompute-');
  };

  let searchGraphRtPromise = null;
  const getSearchGraphRt = () => {
    if (!searchGraphRtPromise) {
      searchGraphRtPromise = Promise.resolve(getResourceSource()).then((resources) => createSearchGraphRuntime({
        root,
        resources,
        bridgeOpts: opts.bridgeOpts || {},
        ...(opts.installDir ? { installDir: opts.installDir } : {}),
      }));
    }
    return searchGraphRtPromise;
  };

  const token = opts.token || process.env.SIZHI_SERVE_TOKEN || crypto.randomBytes(24).toString('hex');
  const getDeps = opts.getDeps || (() => {
    let p = getDeps._cache;
    if (!p) {
      p = getNodeRuntimeDeps('wasm', root, opts.bridgeOpts || {});
      getDeps._cache = p;
    }
    return p;
  });

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${host}:${port}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      if (pathname === '/mcp' || pathname.startsWith('/api/') || pathname === '/api') {
        if (!safeEqual(extractToken(req, urlObj), token)) {
          sendJson(res, 401, { ok: false, error: '未授权：请携带 sizhi serve 启动时生成的 token（Authorization: Bearer <token>）' }, { 'WWW-Authenticate': 'Bearer' });
          return;
        }
      }

      if (pathname === '/mcp') {
        const method = req.method || 'GET';
        let parsedBody;
        if (method === 'POST') {
          const raw = await readRawBody(req);
          try { parsedBody = raw ? JSON.parse(raw) : undefined; } catch {
            sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'JSON 解析失败' }, id: null });
            return;
          }
        }
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        const mcpServer = createVerifierMcpServer('wasm', { root, getDeps, getSearchGraphRuntime: getSearchGraphRt });
        res.on('close', () => {
          Promise.resolve(transport.close()).catch(() => {});
          Promise.resolve(mcpServer.close()).catch(() => {});
        });
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
        return;
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const method = req.method || 'GET';
        if (pathname === '/api/selfcheck' && method === 'POST') {
          let body;
          try { body = JSON.parse(await readRawBody(req) || '{}'); } catch {
            sendJson(res, 400, new SelfCheckFailure('input', 'request', [], new Error('请求体不是合法 JSON')).toJSON());
            return;
          }
          const request = body && typeof body === 'object' && body.request && typeof body.request === 'object' ? body.request : body;
          try {
            const report = await selfCheckUseCase(getDeps, request);
            // rejected 也是正常核验结论（HTTP 200 + overall=rejected），格式错误才 400
            sendJson(res, 200, report);
          } catch (e) {
            if (!(e instanceof SelfCheckFailure)) throw e;
            sendJson(res, e.stage === 'input' ? 400 : 503, e.toJSON());
          }
          return;
        }
        const deps = await getDeps();
        if (pathname === '/api/health' && method === 'GET') {
          sendJson(res, 200, { ok: true, upstreamCommit: deps.upstreamCommit || deps.corpus.upstreamCommit, tokenRequired: true });
          return;
        }
        if (pathname === '/api/models' && method === 'GET') {
          const list = await listModelsUseCase(deps, {
            text: urlObj.searchParams.get('query') || urlObj.searchParams.get('text') || undefined,
            lawId: urlObj.searchParams.get('lawId') || undefined,
            includeUnsupported: urlObj.searchParams.get('includeUnsupported') === 'true',
          });
          sendJson(res, 200, { total: list.length, models: list });
          return;
        }
        if (pathname === '/api/spec' && method === 'GET') {
          const modelId = urlObj.searchParams.get('modelId') || '';
          const spec = await getModelSpecUseCase(deps, modelId);
          sendJson(res, 200, spec);
          return;
        }
        if (pathname === '/api/run' && method === 'POST') {
          let body;
          try { body = JSON.parse(await readRawBody(req) || '{}'); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return; }
          if (typeof body.modelId !== 'string' || !Array.isArray(body.args)) {
            sendJson(res, 400, { ok: false, error: 'run 接口需要 { modelId: string, args: array }' });
            return;
          }
          const r = await runModelUseCase(deps, body.modelId, body.args);
          sendJson(res, 200, r);
          return;
        }
        if (pathname === '/api/quotes/verify' && method === 'POST') {
          let body;
          try { body = JSON.parse(await readRawBody(req) || '{}'); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return; }
          const quotes = Array.isArray(body.quotes) ? body.quotes : (Array.isArray(body) ? body : null);
          if (!quotes) { sendJson(res, 400, { ok: false, error: 'quotes 必须为数组' }); return; }
          const r = await verifyQuoteUseCase(deps, quotes);
          sendJson(res, 200, r);
          return;
        }
        if (pathname === '/api/search' && (method === 'GET' || method === 'POST')) {
          let params = {};
          if (method === 'POST') {
            try { params = JSON.parse(await readRawBody(req) || '{}'); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return; }
          } else {
            params = {
              query: urlObj.searchParams.get('query') || urlObj.searchParams.get('q') || '',
              engine: urlObj.searchParams.get('engine') || undefined,
              scope: urlObj.searchParams.get('scope') || undefined,
              lawTitle: urlObj.searchParams.get('lawTitle') || undefined,
              exactLawTitle: urlObj.searchParams.get('exactLawTitle') === 'true' ? true : undefined,
              includeGuidance: urlObj.searchParams.get('includeGuidance') === 'false' ? false : undefined,
              limit: urlObj.searchParams.get('limit') ? Number(urlObj.searchParams.get('limit')) : undefined,
              offset: urlObj.searchParams.get('offset') ? Number(urlObj.searchParams.get('offset')) : undefined,
            };
          }
          const engineKind = params.engine || 'scan';
          if (engineKind !== 'scan' && engineKind !== 'sqlite-fts5') { sendJson(res, 400, { ok: false, error: 'engine 仅支持 scan 或 sqlite-fts5' }); return; }
          const scope = params.scope || 'all';
          if (!['all', 'models', 'articles'].includes(scope)) { sendJson(res, 400, { ok: false, error: 'scope 仅支持 all、models、articles' }); return; }
          try {
            const rt = await getSearchGraphRt();
            const searchRes = await rt.runSearch({
              query: String(params.query ?? ''),
              scope,
              ...(params.lawTitle ? { lawTitle: String(params.lawTitle) } : {}),
              ...(params.exactLawTitle !== undefined ? { exactLawTitle: Boolean(params.exactLawTitle) } : {}),
              ...(params.includeGuidance !== undefined ? { includeGuidance: Boolean(params.includeGuidance) } : {}),
              limit: params.limit !== undefined ? Number(params.limit) : 20,
              offset: params.offset !== undefined ? Number(params.offset) : 0,
            }, engineKind);
            sendJson(res, 200, { ok: true, ...searchRes });
          } catch (e) {
            sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
          }
          return;
        }
        if (pathname === '/api/gaps' && method === 'POST') {
          let body;
          try { body = JSON.parse(await readRawBody(req) || '{}'); } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return; }
          const ids = new Set();
          if (Array.isArray(body.modelIds)) for (const x of body.modelIds) if (typeof x === 'string' && x.trim()) ids.add(x.trim());
          if (body.bundle && typeof body.bundle === 'object' && Array.isArray(body.bundle.claims)) {
            for (const c of body.bundle.claims) if (c && typeof c.modelId === 'string' && c.modelId.trim()) ids.add(c.modelId.trim());
          }
          try {
            const rt = await getSearchGraphRt();
            const gapsRes = await rt.runCheckGaps({
              modelIds: [...ids],
              strict: Boolean(body.strict),
              maxDepth: body.maxDepth !== undefined ? Number(body.maxDepth) : 1,
              limit: body.limit !== undefined ? Number(body.limit) : 30,
              perGapModelLimit: body.perGapModelLimit !== undefined ? Number(body.perGapModelLimit) : 5,
            });
            sendJson(res, 200, gapsRes);
          } catch (e) {
            sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
          }
          return;
        }
        sendJson(res, 404, { ok: false, error: `未知 API 路径：${pathname}` });
        return;
      }

      // Static files: web-ui/dist-web + local resources, then hash-verified ResourceSource for model-data/wasm
      let rel = pathname.replace(/^\/+/, '');
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      if (rel.split('/').includes('..')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('bad path');
        return;
      }
      if (rel.startsWith('model-data/') && isForbiddenDataFile(rel)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      const tryCandidates = [];
      const distFull = path.resolve(distDir, rel);
      if (distFull === distDir || distFull.startsWith(distDir + path.sep)) tryCandidates.push(distFull);
      if (resourcesDir && (rel.startsWith('wasm/') || rel.startsWith('model-data/') || rel.startsWith('wasm-z3/'))) {
        const resFull = path.resolve(resourcesDir, rel);
        if (resFull.startsWith(resourcesDir + path.sep)) tryCandidates.push(resFull);
      }
      let filePath = tryCandidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!filePath && !path.extname(rel) && hasWebIndex) {
        const idx = path.join(distDir, 'index.html');
        if (fs.existsSync(idx)) filePath = idx;
      }
      if (filePath) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
        return;
      }
      if (rel.startsWith('model-data/') || rel.startsWith('wasm/')) {
        try {
          const src = await getResourceSource();
          const bytes = await src.readBytes(rel);
          res.writeHead(200, { 'Content-Type': MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
          res.end(Buffer.from(bytes));
        } catch (e) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`模型运行资源暂不可得（未缓存且无法从资源源读取）：${rel}（${e instanceof Error ? e.message : String(e)}）`);
        }
        return;
      }
      if (rel === 'index.html' && !hasWebIndex) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><meta charset="utf-8"><title>sizhi serve</title><body style="font-family:sans-serif;padding:24px"><h1>司直 sizhi 本地服务运行中</h1><p>当前未找到网页静态界面（web-ui/index.html），但 API 与 MCP 服务正常可用。</p><ul><li>HTTP API：<code>/api/*</code>（需携带 token）</li><li>MCP Streamable HTTP：<code>/mcp</code>（需携带 token）</li></ul></body></html>');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    } catch (e) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  });

  await new Promise((resolve, reject) => {
    const onErr = (e) => reject(e);
    server.once('error', onErr);
    server.listen(port, host, () => {
      server.off('error', onErr);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}`;
  const sessionFile = opts.sessionFile || path.join(os.tmpdir(), `sizhi-serve-${actualPort}-${process.pid}.json`);
  if (sessionFile) {
    fs.writeFileSync(sessionFile, JSON.stringify({ pid: process.pid, url, port: actualPort, token }), { encoding: 'utf8', mode: 0o600 });
  }

  return {
    server,
    host,
    port: actualPort,
    url,
    token,
    sessionFile,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        try { server.closeAllConnections(); } catch { /* older node */ }
        setTimeout(resolve, 1500).unref();
      });
      if (sessionFile) {
        try { fs.rmSync(sessionFile, { force: true }); } catch { /* ignore */ }
      }
    },
  };
}

export async function runServeCli(argv) {
  const opts = { bridgeOpts: {} };
  let resourcesDir;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--host') opts.host = argv[++i];
    else if (a === '--dist-dir') opts.distDir = argv[++i];
    else if (a === '--resources-dir') {
      resourcesDir = argv[++i];
      const { LocalFsSource } = await import('../adapters/node-resource-sources.ts');
      opts.bridgeOpts = { resources: new LocalFsSource(path.resolve(resourcesDir)) };
    } else if (a === '--base-url') {
      opts.bridgeOpts = { ...opts.bridgeOpts, baseUrl: argv[++i] };
    } else if (a === '--offline') {
      opts.bridgeOpts = { ...opts.bridgeOpts, offline: true };
    } else if (a === '--cache-dir') {
      opts.bridgeOpts = { ...opts.bridgeOpts, cacheDir: argv[++i] };
    }
  }
  if (resourcesDir) opts.resourcesDir = resourcesDir;
  const handle = await startSizhiServe(opts);
  console.error(`[sizhi-serve] 已启动（仅监听本机回环）：${handle.url}/?token=${handle.token}`);
  console.error(`[sizhi-serve] MCP Streamable HTTP 端点：${handle.url}/mcp （请求头 Authorization: Bearer ${handle.token}）`);
  return handle;
}
