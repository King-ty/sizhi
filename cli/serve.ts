// `sizhi serve`: local loopback-only HTTP server combining static Web UI, JSON API and MCP Streamable HTTP.
// All /api/* and /mcp endpoints require token auth (401 without); static assets served from dist-web.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RuntimeOptions } from './contracts.ts';
import type { Extension } from '../lib/resources/manifest.ts';
import { CatalogSource } from '../adapters/node-catalog-source.ts';
import { componentRequest } from './component-api.ts';
import { sendCatalog } from '../adapters/node-send-catalog.mjs';
import {
  emptySchema, gapsInput, httpListSchema, parseInput, queryInput, quotesSchema, RequestInputError,
  runSchema, searchInput, selfcheckSchema, specSchema,
} from './request-schema.ts';
import { accessFailure, withAccess } from '../adapters/node-network.ts';
import { catalogDate } from '../adapters/catalog-date.ts';
import { CatalogChanged } from '../lib/bridge/catalog.ts';
import { modelPage } from '../lib/app/model-list.ts';
import { installedRuntime } from './runtime-binding.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { UnknownModelError } from '../lib/bridge/index-model-bridge.ts';
import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import { ModelInputError } from '../lib/bridge/schema-validate.ts';
import { projectReport } from '../lib/selfcheck/diagnostic.ts';
import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import fs from 'node:fs';
import { componentOf, inventoryPath } from '../lib/resources/manifest.ts';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createVerifierMcpServer } from './mcp-server.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { createNodeRuntime, resolveNodeResourceSource, REPO_ROOT } from './node-runtime.ts';
import { createSearchGraphRuntime } from './search-graph-runtime.ts';
import {
  getModelSpecUseCase, runModelUseCase, selfCheckUseCase, verifyQuoteUseCase,
} from '../lib/app/usecases.ts';

export interface ServeOptions extends RuntimeOptions {
  host?: string;
  port?: number;
  token?: string;
  distDir?: string;
  resourcesDir?: string;
  sessionFile?: string;
  getQuotes?: ReturnType<typeof createNodeRuntime>['getQuotes'];
}

const MIME: Record<string, string> = {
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

function sendJson(res: ServerResponse, status: number, obj: unknown, extraHeaders: Record<string, string> = {}) {
  const pending = accessFailure();
  if (pending) {
    status = 428;
    obj = pending.toJSON();
    extraHeaders['Cache-Control'] = 'no-store';
  }
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(body);
}

function readRawBody(req: IncomingMessage, maxBytes = 32 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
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

async function readJson(req: IncomingMessage) {
  const raw = await readRawBody(req);
  try { return parseExactJson(raw || '{}'); }
  catch (err) {
    if (err instanceof ModelInputError) throw err;
    throw new RequestInputError('请求体不是合法 JSON');
  }
}

function extractToken(req: IncomingMessage, urlObj: URL) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const xToken = req.headers['x-sizhi-token'];
  if (typeof xToken === 'string' && xToken) return xToken;
  const q = urlObj.searchParams.get('token');
  return q || '';
}

function safeEqual(a: string, b: string) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export async function startSizhiServe(opts: ServeOptions = {}) {
  const host = opts.host || process.env.SIZHI_SERVE_HOST || '127.0.0.1';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`安全约束：sizhi serve 仅允许绑定本机回环地址（127.0.0.1 / localhost），收到：${host}`);
  }
  const port = opts.port !== undefined ? Number(opts.port) : Number(process.env.SIZHI_SERVE_PORT || 4321);
  const root = path.resolve(opts.root || REPO_ROOT);
  const exeDir = path.dirname(process.execPath);
  const runtimeDir = installedRuntime()?.dir;
  const distCandidates = opts.distDir
    ? [path.resolve(opts.distDir)]
    : runtimeDir ? [path.join(runtimeDir, 'web-ui')]
    : [
        path.join(exeDir, 'web-ui'),
        path.join(exeDir, 'dist-web'),
        path.join(root, 'dist-web'),
        path.join(process.cwd(), 'dist-web'),
      ];
  const distDir = distCandidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) || distCandidates[0];
  const hasWebIndex = fs.existsSync(path.join(distDir, 'index.html'));
  const exeResourcesDir = path.join(runtimeDir ?? exeDir, 'resources');
  const resourcesDir = opts.resourcesDir
    ? path.resolve(opts.resourcesDir)
    : (fs.existsSync(path.join(exeResourcesDir, 'model-data', 'models-index.json')) ? exeResourcesDir : null);
  const bridgeOpts = { ...opts.bridgeOpts, ...(resourcesDir ? { resourcesDir } : {}) };
  const getResourceSource = sharedLoad(() => resolveNodeResourceSource(root, bridgeOpts));
  const isForbiddenDataFile = (r: string) => {
    const base = path.basename(r);
    return base === 'manifest.json' || base === 'catalog.json' || base === 'summary.json'
      || base === 'verification-vectors.json' || base.startsWith('precompute-');
  };

  let searchHost: ReturnType<typeof createSearchGraphRuntime> | undefined;
  const getSearchGraphRt = sharedLoad(async () => {
    searchHost = createSearchGraphRuntime({
      root, resources: await getResourceSource(), bridgeOpts, installDir: opts.installDir, searchIdleMs: opts.searchIdleMs,
    });
    return searchHost;
  });

  const token = opts.token || process.env.SIZHI_SERVE_TOKEN || crypto.randomBytes(24).toString('hex');
  const runtime = createNodeRuntime('wasm', root, bridgeOpts);
  const getModels: NonNullable<RuntimeOptions['getModels']> = opts.getModels || opts.getDeps || runtime.getModels;
  const getQuotes = opts.getQuotes || opts.getDeps || runtime.getQuotes;
  const getDeps = opts.getDeps || runtime.getDeps;

  const server = http.createServer((req, res) => {
    const rawGrant = req.headers['x-sizhi-resource-grant'];
    const grant = typeof rawGrant === 'string' ? rawGrant : undefined;
    const selected = req.headers['x-sizhi-selected-extension'];
    const extensions: Extension[] = selected === 'sqlite' || selected === 'proof' || selected === 'z3' ? [selected] : [];
    return withAccess({ grant, extensions }, () => handleRequest(req, res));
  });
  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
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
          try { parsedBody = raw ? parseExactJson(raw) : undefined; } catch (err) {
            const message = err instanceof ModelInputError ? err.message : 'JSON 解析失败';
            sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message }, id: null });
            return;
          }
        }
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        const mcpServer = createVerifierMcpServer('wasm', { root, getDeps, getModels, getSearchGraphRuntime: getSearchGraphRt });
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
        const query = queryInput(urlObj.searchParams, pathname === '/api/search');
        if (method !== 'GET' || pathname === '/api/health') parseInput(emptySchema, query);
        if (pathname === '/api/components' || pathname.startsWith('/api/components/')) {
          if (urlObj.search || !safeEqual(String(req.headers.authorization || ''), `Bearer ${token}`)
            || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
            return sendJson(res, 403, { ok: false, error: '请通过同源本地页面管理组件。' });
          }
          const source = await getResourceSource();
          if (!(source instanceof CatalogSource)) throw new RequestInputError('当前资源目录缺少版本清单，无法管理扩展。');
          const result = await componentRequest(req, pathname, source, { ...bridgeOpts, installDir: opts.installDir });
          if (method === 'POST') await searchHost?.releaseSearch();
          return sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
        }
        if (pathname === '/api/selfcheck' && method === 'POST') {
          let body;
          try { body = await readJson(req); } catch (err) {
            sendJson(res, 400, new SelfCheckFailure('input', 'request', [], err instanceof ModelInputError ? err : new Error('请求体不是合法 JSON')).toJSON());
            return;
          }
          const { request, proveDependence, proofMode, proofResume, includeTextDiagnostic = true } = body && typeof body === 'object' && Object.hasOwn(body, 'request')
            ? parseInput(selfcheckSchema, body) : { request: body };
          try {
            const stop = new AbortController();
            res.once('close', () => stop.abort());
            const report = await selfCheckUseCase(runtime.forRequest(getDeps, proveDependence,
              { mode: proofMode, resume: proofResume, signal: stop.signal }), request);
            // rejected 也是正常核验结论（HTTP 200 + overall=rejected），格式错误才 400
            sendJson(res, 200, projectReport(report, includeTextDiagnostic));
          } catch (e) {
            const pending = pendingDownload(e);
            if (pending) return sendJson(res, 428, pending.toJSON());
            if (!(e instanceof SelfCheckFailure)) throw e;
            sendJson(res, e.stage === 'input' ? 400 : 503, e.toJSON());
          }
          return;
        }
        if (pathname === '/api/health' && method === 'GET') {
          const deps = await getModels();
          const upstreamCommit = deps.upstreamCommit || await deps.bridge.getUpstreamCommit?.();
          if (!upstreamCommit) throw new Error('模型桥未提供上游版本。');
          sendJson(res, 200, { ok: true, upstreamCommit, tokenRequired: true });
          return;
        }
        if (pathname === '/api/models' && method === 'GET') {
          const { text, ...params } = parseInput(httpListSchema, query);
          const { bridge } = await getModels();
          sendJson(res, 200, await modelPage(bridge, { ...params, query: params.query ?? text }, catalogDate()));
          return;
        }
        if (pathname === '/api/spec' && method === 'GET') {
          const { modelId } = parseInput(specSchema, query);
          sendJson(res, 200, await getModelSpecUseCase(await getModels(), modelId));
          return;
        }
        if (pathname === '/api/run' && method === 'POST') {
          const { modelId, args } = parseInput(runSchema, await readJson(req));
          sendJson(res, 200, await runModelUseCase(await getModels(), modelId, args));
          return;
        }
        if (pathname === '/api/quotes/verify' && method === 'POST') {
          const body = parseInput(quotesSchema, await readJson(req));
          sendJson(res, 200, await verifyQuoteUseCase(await getQuotes(), Array.isArray(body) ? body : body.quotes));
          return;
        }
        if (pathname === '/api/search' && (method === 'GET' || method === 'POST')) {
          const { request, engine } = searchInput(method === 'POST' ? await readJson(req) : query);
          const rt = await getSearchGraphRt();
          const searchRes = await rt.runSearch(request, engine);
          sendJson(res, 200, { ok: true, ...searchRes });
          return;
        }
        if (pathname === '/api/gaps' && method === 'POST') {
          const request = gapsInput(await readJson(req));
          const rt = await getSearchGraphRt();
          sendJson(res, 200, await rt.runCheckGaps(request));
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
      const resourceRoute = /^(model-data|wasm|wasm-z3|proof)\//.test(rel);
      let permitted = rel === inventoryPath;
      if (resourceRoute && !permitted) {
        try { permitted = Boolean(componentOf(rel)); } catch { /* unrecognized resource */ }
      }
      if (rel.startsWith('qa-data/') || (resourceRoute && (!permitted || isForbiddenDataFile(rel)))) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      const tryCandidates = [];
      const distFull = path.resolve(distDir, rel);
      if (!resourceRoute && distFull.startsWith(distDir + path.sep)) tryCandidates.push(distFull);
      let filePath = tryCandidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!filePath && !path.extname(rel) && hasWebIndex) {
        const idx = path.join(distDir, 'index.html');
        if (fs.existsSync(idx)) filePath = idx;
      }
      if (filePath && path.basename(filePath) === 'index.html') {
        const html = await fs.promises.readFile(filePath, 'utf8');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end(html.replace('<head>', '<head><meta name="sizhi-host" content="local-v1"><meta name="sizhi-search" content="api-v1">'));
        return;
      }
      if (filePath) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
        return;
      }
      if (resourceRoute) {
        try {
          const src = await getResourceSource();
          const bytes = await src.readBytes(rel);
          if (rel === 'model-data/models-index.json') return await sendCatalog(req, res, bytes);
          if (rel === inventoryPath) res.setHeader('X-Sizhi-Network', src.offline ? 'offline' : 'online');
          res.writeHead(200, { 'Content-Type': MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
          res.end(Buffer.from(bytes));
        } catch (e) {
          const pending = pendingDownload(e) ?? accessFailure();
          if (pending) return sendJson(res, 428, pending.toJSON(), { 'Cache-Control': 'no-store' });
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
        const pending = pendingDownload(e) ?? accessFailure();
        if (pending) return sendJson(res, 428, pending.toJSON(), { 'Cache-Control': 'no-store' });
        if (e instanceof CatalogChanged) return sendJson(res, 409, { ok: false, code: 'catalog_changed', error: e.message });
        sendJson(res, e instanceof RequestInputError || e instanceof ModelInputError || e instanceof UnknownModelError ? 400 : 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  };

  await new Promise<void>((resolve, reject) => {
    const onErr = (e: Error) => reject(e);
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
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        try { server.closeAllConnections(); } catch { /* older node */ }
        setTimeout(resolve, 1500).unref();
      });
      await searchHost?.releaseSearch();
      if (sessionFile) {
        try { fs.rmSync(sessionFile, { force: true }); } catch { /* ignore */ }
      }
    },
  };
}

export async function runServeCli(argv: string[]) {
  const opts: ServeOptions = { bridgeOpts: {} };
  let resourcesDir;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (['--port', '--host', '--dist-dir', '--resources-dir', '--base-url', '--cache-dir'].includes(a)
        && (!argv[i + 1]?.trim() || argv[i + 1].startsWith('--'))) {
      throw new Error(`${a} 缺少取值`);
    }
    if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--host') opts.host = argv[++i];
    else if (a === '--dist-dir') opts.distDir = argv[++i];
    else if (a === '--resources-dir') {
      resourcesDir = argv[++i];
      opts.bridgeOpts = { ...opts.bridgeOpts, resourcesDir: path.resolve(resourcesDir) };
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
  const stop = () => { void handle.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.error(`[sizhi-serve] 已启动（仅监听本机回环）：${handle.url}/?token=${handle.token}`);
  console.error(`[sizhi-serve] MCP Streamable HTTP 端点：${handle.url}/mcp （请求头 Authorization: Bearer ${handle.token}）`);
  return handle;
}
