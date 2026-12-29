import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runNode } from '../cli-process.ts';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { IndexModelBridge } from '../../lib/bridge/index-model-bridge.ts';
import { createNodeRuntime, getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { SelfCheckFailure } from '../../lib/selfcheck/failure.ts';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const request = read('skills/legal-verifier/examples/selfcheck.example.json');

function isolatedResources(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const idx = parseModelsIndex(read('public/model-data/models-index.json'));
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
    if (ast === request.logic && ++evals === 2) throw new Error('模拟消元时引擎中断');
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

test('登记表故障隔离至核验，同一 MCP 会话与 HTTP 服务修复后恢复，独立试算保留未核验标记', async (t) => {
  const { dir } = isolatedResources(t);
  const registry = path.join(dir, 'model-data/corpus-registry.json');
  fs.renameSync(registry, registry + '.held');
  const { modelId, args } = request.claims[0];
  const bridgeOpts = { resourcesDir: dir, offline: true };
  const server = await startSizhiServe({ port: 0, root, bridgeOpts, sessionFile: path.join(dir, 'session.json') });
  const headers = { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' };
  const mcp = createVerifierMcpServer('wasm', { root, bridgeOpts });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'recovery-test', version: '1.0.0' });
  const post = (path, body) => fetch(server.url + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const call = (name, data) => client.callTool({ name, arguments: data });
  try {
    await mcp.connect(a);
    await client.connect(b);
    assert.equal((await call('legal_selfcheck', { request })).isError, true);
    assert.equal((await post('selfcheck', request)).status, 503);
    for (const endpoint of ['health', 'models?query=' + modelId, 'spec?modelId=' + modelId]) {
      const r = await fetch(server.url + '/api/' + endpoint, { headers });
      assert.equal(r.status, 200);
      assert.ok(await r.json());
    }
    for (const [name, data] of [['legal_list_models', { query: modelId }], ['legal_get_model_spec', { modelId }]]) {
      assert.ok(!(await call(name, data)).isError);
    }
    const httpRun = await (await post('run', { modelId, args })).json();
    const mcpRun = JSON.parse((await call('legal_run_model', { modelId, args })).content[0].text).run;
    assert.equal(httpRun.result, 'established');
    assert.equal(httpRun.sourceVerification, 'not-checked');
    assert.deepEqual(httpRun, mcpRun);
    for (const argv of [['list', modelId], ['spec', modelId], ['run', modelId, JSON.stringify(args)]]) {
      const out = await runNode(['cli/sizhi.mjs', ...argv, '--offline', '--compact'], {
        cwd: root, env: { ...process.env, SIZHI_RESOURCES_DIR: dir },
      });
      assert.equal(out.status, 0, out.stderr);
      assert.ok(JSON.parse(out.stdout));
    }
    fs.renameSync(registry + '.held', registry);
    const httpReport = await (await post('selfcheck', request)).json();
    assert.equal(httpReport.overall, 'pass');
    const result = await call('legal_selfcheck', { request });
    assert.ok(!result.isError);
    assert.equal(JSON.parse(result.content[0].text).reportHash, httpReport.reportHash);
  } finally {
    await client.close();
    await mcp.close();
    await server.close();
  }
});

test('并发共享进行中的读取，失败后只重读失败资源，目录与 ID 映射也可恢复', async t => {
  const { dir } = isolatedResources(t);
  const count = new Map();
  const source = new LocalFsSource(dir);
  const readJson = source.readJson.bind(source);
  const broken = new Set(['model-data/corpus-registry.json', 'model-data/models-index.json']);
  source.readJson = async file => {
    count.set(file, 1 + (count.get(file) || 0));
    if (broken.has(file)) throw new Error('故障注入');
    return readJson(file);
  };
  const runtime = createNodeRuntime('wasm', root, { resources: source });
  const index = new IndexModelBridge({ source });
  const getSpec = () => index.getModelSpec(request.claims[0].modelId);
  await assert.rejects(getSpec);
  const outcomes = await Promise.allSettled(Array.from({ length: 10 }, runtime.getDeps));
  assert.ok(outcomes.every(r => r.status === 'rejected'));
  assert.equal(count.get('model-data/corpus-registry.json'), 1);
  assert.equal(count.get('model-data/corpus-bundle.json'), 1);
  broken.clear();
  const [, spec, runtimeDeps] = await Promise.all([index.listModels(), getSpec(), runtime.getDeps()]);
  assert.equal(spec.id, request.claims[0].modelId);
  assert.ok(runtimeDeps.corpusResolver);
  assert.equal(count.get('model-data/corpus-registry.json'), 2);
  assert.equal(count.get('model-data/corpus-bundle.json'), 1);
  assert.equal(count.get('model-data/models-index.json'), 2);
});

test('批次内 JSON、缺包、不可读文件和材料重复不污染后续自证，错误优先级高于打回', t => {
  const { dir } = isolatedResources(t);
  const pass = 'skills/legal-verifier/examples/selfcheck.example.json';
  const missing = 'skills/legal-verifier/examples/selfcheck.elimination.example.json';
  const broken = path.join(dir, 'broken.json');
  const duplicate = path.join(dir, 'duplicate.json');
  fs.writeFileSync(broken, '{"private-value":');
  fs.writeFileSync(duplicate, JSON.stringify({ ...request, caseMaterials: [...request.caseMaterials, ...request.caseMaterials] }));
  const out = spawnSync(process.execPath, ['cli/sizhi.mjs', 'selfcheck', pass, broken, missing, duplicate,
    path.join(dir, 'nonexistent.json'), pass, '--compact', '--offline'], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, SIZHI_RESOURCES_DIR: dir, SIZHI_CACHE_DIR: path.join(dir, 'cache'), SIZHI_CONFIG_DIR: path.join(dir, 'config') },
  });
  assert.equal(out.status, 2, out.stderr);
  assert.equal(out.stderr, '');
  assert.ok(!out.stdout.includes(dir) && !out.stdout.includes('private-value'));
  const { results, totals, exitCode } = JSON.parse(out.stdout);
  assert.deepEqual(totals, { pass: 2, rejected: 1, error: 3 });
  assert.equal(exitCode, 2);
  assert.deepEqual(results.map(r => r.exitCode), [0, 2, 2, 1, 2, 0]);
  assert.deepEqual(results.map(r => r.error?.stage), [undefined, 'input', 'spec', undefined, 'input', undefined]);
  assert.match(results[3].report.textDiagnostic, /重复/);
  assert.deepEqual(results[0].report, results.at(-1).report);
});
