import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startSizhiServe } from '../../cli/serve.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const ART42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';

function cliJson(args) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'cli/verify.mjs', ...args, '--compact'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0 && r.status !== 1) throw new Error(`CLI 意外退出码 ${r.status}：${r.stderr}`);
  return JSON.parse(r.stdout);
}

test('sizhi serve：仅绑回环、token 鉴权（401）、HTTP run/selfcheck 与本地 CLI 一致、MCP Streamable HTTP 客户端握手且 rejected 非 isError', async () => {
  await assert.rejects(() => startSizhiServe({ host: '0.0.0.0', port: 0, root: ROOT }), /回环/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-serve-test-'));
  const tmpDist = path.join(tmp, 'dist');
  fs.mkdirSync(tmpDist, { recursive: true });
  fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body>serve unit test</body></html>\n', 'utf8');
  const handle = await startSizhiServe({ port: 0, host: '127.0.0.1', token: 'serve-test-token', root: ROOT, distDir: tmpDist, sessionFile: path.join(tmp, 'session.json') });
  const base = handle.url;
  const authHeaders = { Authorization: 'Bearer serve-test-token' };

  try {
    assert.equal(fs.statSync(path.join(tmp, 'session.json')).mode & 0o777, 0o600, '会话 token 文件权限应为 600');

    // 无 token 拒绝（401/403）
    for (const u of ['/api/health', '/api/models', '/api/spec?modelId=x']) {
      const r = await fetch(base + u);
      assert.ok(r.status === 401 || r.status === 403, `${u} 无 token 应拒绝，实得 ${r.status}`);
    }
    const mcpNoAuth = await fetch(base + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', params: {}, id: 1 }),
    });
    assert.ok(mcpNoAuth.status === 401 || mcpNoAuth.status === 403, `/mcp 无 token 应拒绝，实得 ${mcpNoAuth.status}`);

    const htmlRes = await fetch(base + '/');
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('serve unit test'), 'serve 静态页面从指定 distDir 正常返回');

    // 带 token HTTP API 可用
    const modelsRes = await fetch(base + '/api/models?query=art42GeneralTimeLimit', { headers: authHeaders });
    assert.equal(modelsRes.status, 200);
    const modelsJ = await modelsRes.json();
    assert.ok(modelsJ.models.some((m) => m.id === ART42));

    // run 与本地 CLI 一致
    const runArgs = ['run', ART42, JSON.stringify([35, 'negated'])];
    const apiRunRes = await fetch(base + '/api/run', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: ART42, args: [35, 'negated'] }),
    });
    assert.equal(apiRunRes.status, 200);
    const apiRun = await apiRunRes.json();
    const cliRun = cliJson(runArgs);
    assert.deepEqual(apiRun, cliRun, 'HTTP /api/run 结果必须与本地 CLI run 一致');

    // selfcheck pass 与 rejected 对比本地 CLI（rejected 在 API 返回 HTTP 200 且 overall=rejected）
    const passFile = 'skills/legal-verifier/examples/selfcheck.example.json';
    const rejFile = 'skills/legal-verifier/examples/selfcheck.reject.example.json';
    const passBody = JSON.parse(fs.readFileSync(path.join(ROOT, passFile), 'utf8'));
    const rejBody = JSON.parse(fs.readFileSync(path.join(ROOT, rejFile), 'utf8'));

    const apiPass = await (await fetch(base + '/api/selfcheck', {
      method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(passBody),
    })).json();
    const cliPass = cliJson(['selfcheck', passFile]);
    assert.deepEqual(apiPass, cliPass, 'HTTP /api/selfcheck pass 结果必须与本地 CLI 一致（含 reportHash）');

    const rejRes = await fetch(base + '/api/selfcheck', {
      method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(rejBody),
    });
    assert.equal(rejRes.status, 200);
    const apiRej = await rejRes.json();
    assert.equal(apiRej.overall, 'rejected');
    assert.deepEqual(apiRej, cliJson(['selfcheck', rejFile]));

    assert.equal((await fetch(base + '/api/search?q=哺乳')).status, 401);
    const apiSearch = await (await fetch(base + '/api/search?q=哺乳&scope=articles', { headers: authHeaders })).json();
    assert.equal(apiSearch.engine, 'scan');
    assert.ok(apiSearch.articleHits.length > 0);
    const apiGaps = await (await fetch(base + '/api/gaps', {
      method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelIds: ['CnLaw.Semantics.FirstHireDoubleWage.firstHireRule'] }),
    })).json();
    assert.equal(apiGaps.strictOk, null);
    assert.ok(apiGaps.totalGaps >= 1);

    // 官方 MCP SDK Streamable HTTP Client 握手与工具调用
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: authHeaders },
    });
    const client = new Client({ name: 'sizhi-test-client', version: '1.0.0' });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      const names = tools.tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['legal_check_gaps', 'legal_get_model_spec', 'legal_list_models', 'legal_run_model', 'legal_search', 'legal_selfcheck']);

      const mcpSearch = await client.callTool({ name: 'legal_search', arguments: { query: '哺乳', scope: 'articles', limit: 3 } });
      assert.notEqual(mcpSearch.isError, true);
      const mcpSearchData = JSON.parse(mcpSearch.content[0].text);
      assert.equal(mcpSearchData.engine, 'scan');
      assert.ok(mcpSearchData.articleHits.length > 0);

      const mcpGaps = await client.callTool({ name: 'legal_check_gaps', arguments: { modelIds: ['CnLaw.Semantics.FirstHireDoubleWage.firstHireRule'] } });
      assert.notEqual(mcpGaps.isError, true);
      const mcpGapsData = JSON.parse(mcpGaps.content[0].text);
      assert.equal(mcpGapsData.strictOk, null);
      assert.equal(typeof mcpGapsData.strictGapCount, 'number');

      const mcpRej = await client.callTool({ name: 'legal_selfcheck', arguments: { request: rejBody } });
      assert.notEqual(mcpRej.isError, true, 'rejected 不得标 isError');
      const rejParsed = JSON.parse(mcpRej.content[0].text);
      assert.equal(rejParsed.overall, 'rejected');

      const mcpPass = await client.callTool({ name: 'legal_selfcheck', arguments: { request: passBody } });
      assert.notEqual(mcpPass.isError, true);
      assert.equal(JSON.parse(mcpPass.content[0].text).overall, 'pass');
    } finally {
      await client.close();
    }
  } finally {
    await handle.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sizhi serve：未提供网页静态产物时仍正常启动，API/MCP 鉴权有效并返回中文提示页', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-serve-nodist-'));
  const missingDist = path.join(tmp, 'does-not-exist');
  const handle = await startSizhiServe({ port: 0, host: '127.0.0.1', token: 'nodist-token', root: ROOT, distDir: missingDist, sessionFile: path.join(tmp, 'session.json') });
  try {
    const rRoot = await fetch(handle.url + '/');
    assert.equal(rRoot.status, 200);
    assert.ok((await rRoot.text()).includes('本地服务运行中'));

    const r401 = await fetch(handle.url + '/api/models');
    assert.equal(r401.status, 401);

    const r200 = await fetch(handle.url + '/api/models?query=art42GeneralTimeLimit', { headers: { Authorization: 'Bearer nodist-token' } });
    assert.equal(r200.status, 200);
  } finally {
    await handle.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
