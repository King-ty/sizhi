import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { SelfCheckFailure } from '../../lib/selfcheck/failure.ts';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const request = read('skills/legal-verifier/examples/selfcheck.example.json');

function isolatedResources(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const idx = read('public/model-data/models-index.json');
  const wasm = read('public/wasm/wasm-packs.json');
  const reg = read('public/model-data/corpus-registry.json');
  const model = idx.models.find((m) => m.id === request.claims[0].modelId);
  const spec = 'model-data/' + idx.specPacks[model.specPackIndex];
  const text = 'model-data/' + reg.laws.find((l) => l.lawIds.includes(model.lawId)).pack;
  const module = wasm.packs[wasm.modelToPack[model.id]];
  const files = [spec, text, 'model-data/models-index.json', 'model-data/corpus-bundle.json',
    'model-data/corpus-registry.json', 'wasm/wasm-packs.json'];
  for (const p of [wasm.packs[0], module]) files.push('wasm/' + p.wasm, 'wasm/' + p.mjs);
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(root, 'public', f), path.join(dir, f));
  }
  return { dir, spec, text, wasm: 'wasm/' + module.wasm };
}

test('CLI 缺说明、模型、语料或内容摘要不符时退出 2，无报告，恢复原件后报告一致', (t) => {
  const { dir, spec, text, wasm } = isolatedResources(t);
  const run = () => spawnSync(process.execPath, ['cli/sizhi.mjs', 'selfcheck', '--stdin', '--compact', '--offline'], {
    cwd: root, input: JSON.stringify(request), encoding: 'utf8',
    env: { ...process.env, SIZHI_RESOURCES_DIR: dir, SIZHI_CACHE_DIR: path.join(dir, 'cache') },
  });
  const original = run();
  assert.equal(original.status, 0, original.stderr);
  for (const [file, stage] of [[spec, 'spec'], [wasm, 'model'], [text, 'quotes'], ['model-data/corpus-registry.json', 'prepare']]) {
    const full = path.join(dir, file);
    fs.renameSync(full, full + '.held');
    const failed = run();
    fs.renameSync(full + '.held', full);
    assert.equal(failed.status, 2, file);
    assert.equal(failed.stdout, '');
    const issue = JSON.parse(failed.stderr);
    assert.equal(issue.stage, stage);
    assert.equal(issue.kind, 'execution_error');
    assert.ok(issue.help && issue.resource);
    assert.equal('overall' in issue, false);
    assert.ok(!failed.stderr.includes(dir));
    if (stage === 'quotes') assert.ok(issue.completedChecks.some((c) => c.code === 'model-truth' && c.ok));
  }
  const pack = read('public/' + text);
  pack.files.find((f) => f.article === '42').text += '（虚构改动）';
  fs.writeFileSync(path.join(dir, text), JSON.stringify(pack));
  assert.equal(JSON.parse(run().stderr).stage, 'quotes');
  fs.copyFileSync(path.join(root, 'public', text), path.join(dir, text));
  assert.equal(JSON.parse(run().stdout).reportHash, JSON.parse(original.stdout).reportHash);
});

test('真实 Lean 完成首轮核验后中断消元，不得降级为关键前提或通过', async () => {
  const deps = await getNodeRuntimeDeps('wasm', root, { offline: true });
  let evals = 0;
  const interrupt = async (ast, results) => {
    if (++evals === 2) throw new Error('模拟消元时引擎中断');
    return deps.logicEval(ast, results);
  };
  await assert.rejects(runSelfCheck(request, { ...deps, logicEval: interrupt }), (e) => {
    assert.ok(e instanceof SelfCheckFailure);
    assert.equal(e.stage, 'elimination');
    assert.ok(e.completedChecks.some((c) => c.code === 'evidence-anchor'));
    assert.ok(!JSON.stringify(e).includes(request.claims[0].evidence[0].excerpt));
    return true;
  });
  assert.equal(evals, 2);
});

test('同一缺包环境下 HTTP 先识别错误输入，执行故障返回 503，MCP 标记 isError', async (t) => {
  const { dir, spec } = isolatedResources(t);
  fs.renameSync(path.join(dir, spec), path.join(dir, spec + '.held'));
  const server = await startSizhiServe({ port: 0, root, sessionFile: path.join(dir, 'session.json'),
    bridgeOpts: { resourcesDir: dir, offline: true } });
  const headers = { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' };
  const client = new Client({ name: 'sizhi-failure-test', version: '1.0.0' });
  try {
    const post = (value) => fetch(server.url + '/api/selfcheck', { method: 'POST', headers, body: JSON.stringify(value) });
    const bad = await post({ conclusion: 123 });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).kind, 'invalid_request');
    const failed = await post(request);
    assert.equal(failed.status, 503);
    assert.equal((await failed.json()).stage, 'spec');
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url + '/mcp'), { requestInit: { headers } }));
    const result = await client.callTool({ name: 'legal_selfcheck', arguments: { request } });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).stage, 'spec');
  } finally {
    await client.close();
    await server.close();
  }
});
