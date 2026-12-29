import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runVerifyCli } from '../../cli/verify.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { runModelUseCase } from '../../lib/app/usecases.ts';
import { namingIssue, parseExactJson, positionalArgs } from '../../lib/bridge/model-arguments.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { generateSchemaSamples } from '../../scripts/schema-samples.mjs';

const request = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json'));
const { modelId, args } = request.claims[0];
const deps = await getNodeRuntimeDeps();
const spec = await deps.bridge.getModelSpec(modelId);
const named = { flag: 'negated', value: 35 };

test('Lean 原名、兼容位置、两种键顺序与自证原始证据索引一一对应', async () => {
  assert.deepEqual(spec.params.map(p => [p.name, p.originalName, p.originalType]), [
    ['p0', 'value', 'Option Nat'], ['p1', 'flag', 'CnLaw.Organization.FactStatus'],
  ]);
  assert.ok(!namingIssue(spec.params));
  const positional = await runModelUseCase(deps, modelId, args);
  const baseline = await runSelfCheck(request, deps);
  for (const values of [named, { value: 35, flag: 'negated' }]) {
    assert.deepEqual(await runModelUseCase(deps, modelId, values), positional);
    const req = structuredClone(request);
    req.claims[0].args = values;
    const result = await runSelfCheck(req, deps);
    assert.equal(result.overall, 'pass');
    assert.equal(result.reportHash, baseline.reportHash);
    assert.equal(result.keyFacts.critical.find(f => f.argIndex === 0).originalName, 'value');
    assert.deepEqual(req.claims[0].args, values);
  }
});

test('旧包、匿名、同名及不可靠来源保留位置方式，具名键逐字匹配，拒绝缺少、混用和重复', async () => {
  const old = spec.params.map(({ name, index }) => ({ name, index }));
  for (const params of [
    old,
    spec.params.map(p => ({ ...p, nameStatus: 'anonymous' })),
    spec.params.map(p => ({ ...p, originalName: 'same' })),
    spec.params.map(p => ({ ...p, nameStatus: 'unavailable' })),
  ]) {
    assert.deepEqual(positionalArgs(params, args), args);
    assert.throws(() => positionalArgs(params, named), /位置数组/);
  }
  for (const invalid of [{ flag: 'negated' }, { flag: 'negated', Value: 35 }, { ...named, p0: 35 },
    { ...named, 0: 15 }, { ...named, extra: null }, { ...named, value: -1 }, { ...named, flag: 1 }]) {
    await assert.rejects(() => runModelUseCase(deps, modelId, invalid));
    const req = structuredClone(request);
    req.claims[0].args = invalid;
    await assert.rejects(() => runSelfCheck(req, deps), e => e.stage === 'input' && !('overall' in e));
  }
  for (const raw of ['{"value":1, "value":2}', '{"args":{"value":1,"\\u0076alue":2}}']) {
    assert.throws(() => parseExactJson(raw), /重复/);
  }
  assert.deepEqual(parseExactJson('[{"k":"{\\"k\\":0}"},{"k":2}]'), [{ k: '{"k":0}' }, { k: 2 }]);
  const near = ['foo', 'Foo', 'foo_'].map((originalName, index) => ({ index, originalName, nameStatus: 'original' }));
  assert.deepEqual(positionalArgs(near, { Foo: 8, foo_: 3, foo: 4 }), [4, 8, 3]);
});

test('结构体、列表、Option、枚举分支和公式类型具名实算不改变原始嵌套值', async () => {
  const manifest = JSON.parse(fs.readFileSync('qa-data/manifest.json', 'utf8'));
  for (const kind of ['struct', 'list', 'option', 'adt', 'fn-expr']) {
    const m = manifest.models.find(m => m.params.some(p => p.kind === kind) && !namingIssue(m.params));
    assert.ok(m, kind);
    const { args } = generateSchemaSamples(m, 1)[0];
    const obj = Object.fromEntries(m.params.map((p, i) => [p.originalName, args[i]]).reverse());
    const original = await runModelUseCase(deps, m.id, args);
    assert.equal(original.status, 'ok');
    assert.deepEqual(await runModelUseCase(deps, m.id, obj), original);
  }
});

test('CLI、HTTP、MCP 共享具名入口与模型输出，重复原始字段不取最后一次写入', async t => {
  let output = '';
  assert.equal(await runVerifyCli(['run', modelId, JSON.stringify(named)], { stdout: { write: s => { output += s; } } }), 0);
  const expected = JSON.parse(output);
  assert.equal(expected.result, 'established');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-names-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const server = await startSizhiServe({ port: 0, sessionFile: path.join(dir, 'session.json') });
  const headers = { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' };
  const client = new Client({ name: 'names-test', version: '1.0.0' });
  try {
    const call = body => fetch(server.url + '/api/run', { method: 'POST', body, headers });
    const response = await call(JSON.stringify({ modelId, args: named }));
    assert.deepEqual(await response.json(), expected);
    const bad = await call(`{"modelId":"${modelId}","args":{"value":3,"value":35,"flag":"negated"}}`);
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /\$\.args\.value 重复/);
    const mcpBad = await fetch(server.url + '/mcp', {
      method: 'POST', headers, body: '{"jsonrpc":"2.0","params":{"arguments":{"args":[{"value":1,"value":1}]}}}',
    });
    assert.equal(mcpBad.status, 400);
    assert.match((await mcpBad.json()).error.message, /\$\.params\.arguments\.args\[0\]\.value 重复/);
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url + '/mcp'), { requestInit: { headers } }));
    const mcp = await client.callTool({ name: 'legal_run_model', arguments: { modelId, args: named } });
    assert.deepEqual(JSON.parse(mcp.content[0].text).run, expected);
    const req = structuredClone(request);
    req.claims[0].args = named;
    const checked = await client.callTool({ name: 'legal_selfcheck', arguments: { request: req } });
    assert.equal(JSON.parse(checked.content[0].text).overall, 'pass');
    const wrong = await client.callTool({ name: 'legal_run_model', arguments: { modelId, args: { ...named, p1: true } } });
    assert.equal(wrong.isError, true);
  } finally { await client.close(); await server.close(); }
});

test('原始 JSON 逐对象查重，按解码后的键名和嵌套数组位置定位', () => {
  for (const raw of [
    '{"value":"unknown","value":"workday"}',
    '{"value":"workday","value":"unknown"}',
    '{"value":1,"value":1}',
    '{"value":1,"\\u0076alue":1}',
  ]) {
    const nested = '{"claims":[{"value":2},{"args":[[],{"a.b":' + raw + '}]}]}';
    assert.throws(() => parseExactJson(nested), /\$\.claims\[1\]\.args\[1\]\["a\.b"\]\.value 重复赋值，请只保留一个值/);
  }
  assert.throws(() => parseExactJson('{"🚀":1,"\\ud83d\\ude80":2}'), /重复赋值/);
  assert.throws(() => parseExactJson('{"__proto__":1,"__proto__":2}'), /重复赋值/);
  const ok = '[{"value":1,"text":"[{},]"},{"value":1,"inner":{"value":2}}]';
  assert.deepEqual(parseExactJson(ok), JSON.parse(ok));
});

test('MCP 标准输入按行检查跨块 UTF-8，重复键不能改变下一条请求', async () => {
  const { strictStdioInput } = await import('../../cli/stdio-input.ts');
  const errors = [];
  const stream = strictStdioInput(message => errors.push(message));
  const invalid = '{"params":{"arguments":{"数值":1,"数值":2}}}\r\n';
  const valid = '{"params":{"arguments":{"数值":3}}}\n';
  const raw = Buffer.from(invalid + valid + valid);
  const start = raw.indexOf('数值') + 1;
  stream.write(raw.subarray(0, start));
  stream.end(raw.subarray(start));
  const chunks = [];
  for await (const part of stream) chunks.push(part);
  assert.equal(Buffer.concat(chunks).toString(), valid + valid);
  assert.deepEqual(errors, ['JSON 字段 $.params.arguments["数值"] 重复赋值，请只保留一个值。']);
});

test('对撞备份、原始参数和远程 CLI 共享重复键诊断，读原文时拒绝', async () => {
  const { parseBackupJson } = await import('../../lib/collide/workspace.ts');
  const { parseRawParamInput } = await import('../../lib/bridge/param-defaults.ts');
  const { runRemoteCli } = await import('../../client/index.ts');
  const raw = '[{"value":1,"value":2}]';
  const duplicate = /\$\[0\]\.value 重复赋值/;
  assert.throws(() => parseBackupJson(raw), duplicate);
  assert.throws(() => parseRawParamInput(raw, { kind: 'fn-expr', index: 0 }), duplicate);
  await assert.rejects(runRemoteCli(['--offline', '--memory', 'run', modelId, raw]), duplicate);
});
