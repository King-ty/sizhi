import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLI = path.join(ROOT, 'cli/verify.mjs');
const NODE_FLAGS = ['--experimental-strip-types', '--no-warnings'];

function runCli(args, input) {
  const r = spawnSync(process.execPath, [...NODE_FLAGS, CLI, ...args], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function buildRealRequest() {
  const specRes = runCli(['spec', 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit', '--compact']);
  assert.equal(specRes.status, 0, specRes.stderr);
  const spec = JSON.parse(specRes.stdout);
  // Probe real model result on [25, "negated"] via CLI run (WASM).
  const runRes = runCli(['run', spec.id, '[25,"negated"]', '--compact']);
  assert.equal(runRes.status, 0, runRes.stderr);
  const runOut = JSON.parse(runRes.stdout);
  assert.equal(runOut.status, 'ok');

  return {
    format: 'rule-sandbox-verify',
    caseMaterials: [{ id: 'm1', text: '某申请人提交的虚构许可受理回执记载：自受理之日起已经过二十五个计期工作日。' }],
    quotes: [{ text: spec.quote, lawId: spec.lawId, article: spec.article, edition: spec.edition }],
    claims: [{
      modelId: spec.id,
      args: [25, 'negated'],
      expectedResult: runOut.result,
      evidence: [{ argIndex: 0, excerpt: '已经过二十五个计期工作日' }],
      robustness: {
        expectedResult: runOut.result,
        vary: [{ argIndex: 0, candidates: [22, 25, 28] }],
      },
    }],
  };
}

test('CLI 真实 WASM 模型与锁定语料核验：通过退出码 0，篡改后退 1 并给 feedbackForAgent', () => {
  const req = buildRealRequest();
  const ok = runCli(['verify', '--stdin', '--compact'], JSON.stringify(req));
  assert.equal(ok.status, 0, ok.stderr);
  const repOk = JSON.parse(ok.stdout);
  assert.equal(repOk.overall, 'verified');
  assert.equal(repOk.modelChecks[0].status, 'pass');
  assert.equal(repOk.quoteChecks[0].status, 'pass');
  assert.equal(repOk.evidenceChecks[0].status, 'pass');
  assert.equal(repOk.robustnessChecks[0].status, 'pass-exhaustive');

  // Tamper model expectation to wrong value.
  const bad = structuredClone(req);
  bad.claims[0].expectedResult = runWrongValue(req.claims[0].expectedResult);
  const badRun = runCli(['verify', '--stdin', '--compact'], JSON.stringify(bad));
  assert.equal(badRun.status, 1);
  const repBad = JSON.parse(badRun.stdout);
  assert.equal(repBad.overall, 'rejected');
  assert.ok(repBad.feedbackForAgent.length >= 1);

  // Invalid format exits with code 2 (request error, distinct from verification rejection).
  const invalid = runCli(['verify', '--stdin', '--compact'], JSON.stringify({ format: 'bad' }));
  assert.equal(invalid.status, 2);
  assert.ok(invalid.stderr.includes('format'));
});

function runWrongValue(v) {
  if (v === 'established') return 'negated';
  if (v === 'negated') return 'established';
  return 'established';
}

test('官方 MCP SDK 客户端通过 stdio 连上 MCP Server 并真实完成工具调用', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...NODE_FLAGS, path.join(ROOT, 'cli/mcp-server.mjs')],
    cwd: ROOT,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'rule-sandbox-unit-test', version: '1.0.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['legal_get_model_spec', 'legal_list_models', 'legal_run_model', 'legal_verify_claim']);

    const listRes = await client.callTool({ name: 'legal_list_models', arguments: { query: '行政许可法', limit: 5 } });
    const listData = JSON.parse(listRes.content[0].text);
    assert.ok(listData.total >= 5);

    const req = buildRealRequest();
    const okRes = await client.callTool({ name: 'legal_verify_claim', arguments: { request: req } });
    assert.ok(!okRes.isError);
    const okReport = JSON.parse(okRes.content[0].text);
    assert.equal(okReport.overall, 'verified');

    const bad = structuredClone(req);
    bad.quotes = [{ text: '这是一句编造的、法条里根本不存在的处罚规定' }];
    const badRes = await client.callTool({ name: 'legal_verify_claim', arguments: { request: bad } });
    assert.ok(!badRes.isError, '核验未通过属于正常报告结果，不应标记协议级 isError');
    const badReport = JSON.parse(badRes.content[0].text);
    assert.equal(badReport.overall, 'rejected');

    const invalidRes = await client.callTool({ name: 'legal_verify_claim', arguments: { request: { format: 'bad' } } });
    assert.equal(invalidRes.isError, true);
  } finally {
    await client.close();
  }
});
