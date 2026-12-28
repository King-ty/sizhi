import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { startRuntimeOnlyStaticServer } from '../../scripts/verify-exe.mjs';
import { CatalogSource } from '../../adapters/node-catalog-source.ts';
import { withAccess } from '../../adapters/node-network.ts';
import { DownloadPending } from '../../lib/resources/network.ts';
import { inventoryPath } from '../../lib/resources/manifest.ts';

const example = 'skills/legal-verifier/examples/selfcheck.example.json';
const request = JSON.parse(fs.readFileSync(example, 'utf8'));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-network-'));
  const localDir = path.join(dir, 'resources');
  const cacheDir = path.join(dir, 'cache');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, localDir, cacheDir };
}
const cli = (env, ...args) => new Promise(resolve => {
  execFile(process.execPath, ['--experimental-strip-types', '--no-warnings', 'cli/sizhi.mjs', ...args],
    { encoding: 'utf8', env: { ...process.env, ...env } },
    (e, out, err) => resolve({ code: e?.code ?? 0, out, err }));
});

test('空目录未授权零请求，拒绝或错授权不越权，CLI 重启只取剩余文件并续跑原案', async t => {
  const { dir, localDir, cacheDir } = fixture(t);
  const mirror = await startRuntimeOnlyStaticServer();
  t.after(() => mirror.close());
  const env = { SIZHI_RESOURCES_DIR: localDir, SIZHI_CACHE_DIR: cacheDir, SIZHI_CONFIG_DIR: dir, SIZHI_BASE_URL: mirror.url };
  const args = ['selfcheck', example, '--compact'];
  assert.equal(JSON.parse((await cli(env, 'config', 'get')).out).network, 'online');
  const once = await cli(env, ...args, '--offline');
  assert.equal(once.code, 2);
  assert.equal(once.out, '');
  assert.equal(JSON.parse(once.err).kind, 'authorization_required');
  assert.equal(JSON.parse((await cli(env, 'config', 'get')).out).network, 'online');
  await cli(env, 'config', 'set', 'network', 'offline');
  const first = JSON.parse((await cli(env, ...args)).err);
  assert.equal(first.request.file, inventoryPath);
  assert.equal(first.request.bytes, null);
  assert.equal(first.request.source, mirror.url);
  assert.equal('overall' in first, false);
  assert(!JSON.stringify(first).includes(request.claims[0].modelId));
  assert.equal((await cli(env, ...args, '--allow-resource', '0'.repeat(64))).code, 2);
  assert.deepEqual(mirror.requestedPaths, []);
  const second = JSON.parse((await cli(env, ...args, ...first.resume.cli)).err);
  assert.deepEqual(mirror.requestedPaths, [inventoryPath]);
  assert(second.request.bytes > 0 && second.request.sha256.length === 64);
  const resumed = await cli(env, ...args, ...second.taskScope.cli);
  assert.equal(resumed.code, 0, resumed.err);
  assert.equal(JSON.parse(resumed.out).overall, 'pass');
  assert(mirror.requestedPaths.length > 1);
  assert.ok(mirror.requestedPaths.every(f => /^(?:wasm|model-data)\//.test(f) && !/search-sqlite|qa-data|\?/.test(f)));
  const count = mirror.requestedPaths.length;
  assert.equal(count, new Set(mirror.requestedPaths).size);
  assert.equal(JSON.parse((await cli(env, 'config', 'get')).out).network, 'offline');
  assert.deepEqual(JSON.parse((await cli(env, ...args)).out), JSON.parse(resumed.out));
  assert.equal(mirror.requestedPaths.length, count);
});

test('缺单个 WASM 时按清单补齐，拒绝、断流、不完整字节均不落缓存', async t => {
  const { localDir, cacheDir } = fixture(t);
  const mirror = await startRuntimeOnlyStaticServer();
  t.after(() => mirror.close());
  const opts = { localDir, cacheDir, baseUrl: mirror.url, offline: true };
  const index = JSON.parse(fs.readFileSync('public/wasm/wasm-packs.json', 'utf8'));
  const wasm = 'wasm/' + index.packs[0].wasm;
  for (const file of [inventoryPath, 'wasm/wasm-packs.json']) {
    fs.mkdirSync(path.dirname(path.join(localDir, file)), { recursive: true });
    fs.copyFileSync('public/' + file, path.join(localDir, file));
  }
  const source = new CatalogSource(opts);
  const read = () => source.readBytes(wasm);
  await source.readJson('wasm/wasm-packs.json');
  await assert.rejects(withAccess({ prompt: async r => {
    assert.equal(r.file, wasm);
    assert.equal(r.bytes, index.packs[0].bytes);
    return false;
  } }, read), error => error instanceof DownloadPending && error.denied);
  assert.deepEqual(mirror.requestedPaths, []);
  for (const fetchFn of [async () => { throw new Error('interrupted'); }, async () => new Response('partial')]) {
    await assert.rejects(new CatalogSource({ ...opts, prompt: async () => true, fetchFn }).readBytes(wasm), /interrupted|SHA-256/);
    assert(!fs.existsSync(path.join(cacheDir, wasm)));
  }
  await assert.rejects(new CatalogSource({ ...opts, offline: false }).readBytes('wasm-z3/z3_bridge.wasm'), /未安装/);
  assert.deepEqual(mirror.requestedPaths, []);
  await withAccess({ prompt: async () => true }, read);
  assert.deepEqual(mirror.requestedPaths, [wasm]);
  await new CatalogSource(opts).readBytes(wasm);
  assert.deepEqual(mirror.requestedPaths, [wasm]);
  const auto = new CatalogSource({ ...opts, offline: false, cacheDir: cacheDir + '-auto' });
  await auto.readBytes(wasm);
  assert.deepEqual(mirror.requestedPaths, [wasm, wasm]);
  assert.equal((await read()).byteLength, index.packs[0].bytes);
});

test('HTTP 428、MCP 单次授权与原请求续跑，等待绝不返回核验结论', async t => {
  const { localDir, cacheDir } = fixture(t);
  const mirror = await startRuntimeOnlyStaticServer();
  t.after(() => mirror.close());
  const bridgeOpts = { resourcesDir: localDir, cacheDir, baseUrl: mirror.url, offline: true };
  const server = await startSizhiServe({ port: 0, bridgeOpts });
  const mcp = createVerifierMcpServer('wasm', { bridgeOpts: { ...bridgeOpts, cacheDir: cacheDir + '-mcp' } });
  const client = new Client({ name: 'permission-test', version: '1' });
  t.after(async () => { await client.close(); await mcp.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
  const call = downloadGrant => client.callTool({ name: 'legal_selfcheck', arguments: { request, downloadGrant } });
  const post = grant => fetch(server.url + '/api/selfcheck', {
    method: 'POST', headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json',
      ...(grant ? { 'X-Sizhi-Resource-Grant': grant } : {}) }, body: JSON.stringify(request),
  });
  const prompt = await post();
  const body = await prompt.json();
  assert.equal(prompt.status, 428);
  assert.equal(body.kind, 'authorization_required');
  const first = await call();
  assert.equal(first.isError, true);
  const info = JSON.parse(first.content[0].text);
  assert.equal(info.kind, 'authorization_required');
  assert.equal(info.overall, undefined);
  assert.deepEqual(mirror.requestedPaths, []);
  const http = await (await post(body.taskScope.downloadGrant)).json();
  assert.equal(http.overall, 'pass');
  const result = JSON.parse((await call(info.taskScope.downloadGrant)).content[0].text);
  assert.equal(result.reportHash, http.reportHash);
  const next = await client.callTool({ name: 'legal_search', arguments: { query: '哺乳' } });
  assert.equal(JSON.parse(next.content[0].text).kind, 'authorization_required');
  assert(!mirror.requestedPaths.some(f => f.includes('哺乳') || f.includes('search-packs')));
});
