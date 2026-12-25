import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ANSWER_PRESETS } from '../../lib/verify/presets.ts';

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
  const runRes = runCli(['run', spec.id, '[35,"negated"]', '--compact']);
  assert.equal(runRes.status, 0, runRes.stderr);
  const runOut = JSON.parse(runRes.stdout);
  assert.equal(runOut.status, 'ok');

  return {
    format: 'rule-sandbox-verify',
    caseMaterials: [{ id: 'm1', text: '某申请人提交的虚构许可受理回执记载：自受理之日起已经过三十五个计期工作日，未附延长批复。' }],
    quotes: [{ citation: `《${spec.lawTitle}》第${spec.article}条`, text: spec.quote }],
    claims: [{
      modelId: spec.id,
      args: [35, 'negated'],
      expectedResult: runOut.result,
      evidence: [{ argIndex: 0, excerpt: '已经过三十五个计期工作日' }],
      robustness: {
        expectedResult: runOut.result,
        vary: [{ argIndex: 1, candidates: ['established', 'negated'] }],
      },
    }],
  };
}

test('CLI 真实 WASM 模型与全语料中文 citation 核验：通过退 0，篡改退 1，格式错退 2', () => {
  const req = buildRealRequest();
  const ok = runCli(['verify', '--stdin', '--compact'], JSON.stringify(req));
  assert.equal(ok.status, 0, ok.stderr);
  const repOk = JSON.parse(ok.stdout);
  assert.equal(repOk.overall, 'verified');
  assert.equal(repOk.quoteChecks[0].status, 'pass');
  assert.equal(repOk.quoteChecks[0].matchedArticle, '42');
  assert.equal(repOk.modelChecks[0].status, 'pass');
  assert.equal(repOk.evidenceChecks[0].status, 'pass');
  assert.equal(repOk.robustnessChecks[0].status, 'pass-exhaustive');

  const bad = structuredClone(req);
  bad.claims[0].expectedResult = req.claims[0].expectedResult === 'established' ? 'negated' : 'established';
  const badRun = runCli(['verify', '--stdin', '--compact'], JSON.stringify(bad));
  assert.equal(badRun.status, 1);
  assert.equal(JSON.parse(badRun.stdout).overall, 'rejected');

  const invalid = runCli(['verify', '--stdin', '--compact'], JSON.stringify({ format: 'bad' }));
  assert.equal(invalid.status, 2);
  assert.ok(invalid.stderr.includes('format'));
});

test('CLI verify-text 整段自然语言回答核验支持 stdin 与三种结果', () => {
  const okRun = runCli(['verify-text', '--stdin', '--compact'], ANSWER_PRESETS[0].text);
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.equal(JSON.parse(okRun.stdout).overall, 'verified');

  const fakeRun = runCli(['verify-text', '--stdin', '--compact'], ANSWER_PRESETS[1].text);
  assert.equal(fakeRun.status, 1, fakeRun.stderr);
  assert.equal(JSON.parse(fakeRun.stdout).overall, 'rejected');

  const partRun = runCli(['verify-text', '--stdin', '--compact'], ANSWER_PRESETS[2].text);
  assert.equal(partRun.status, 0, partRun.stderr);
  assert.equal(JSON.parse(partRun.stdout).overall, 'partial');
});

test('官方 MCP SDK 客户端通过 stdio 连上 MCP Server 并完成 5 个工具真实调用', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...NODE_FLAGS, path.join(ROOT, 'cli/mcp-server.mjs')],
    cwd: ROOT,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'sizhi-unit-test', version: '1.0.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['legal_get_model_spec', 'legal_list_models', 'legal_run_model', 'legal_verify_answer_text', 'legal_verify_claim']);

    const listRes = await client.callTool({ name: 'legal_list_models', arguments: { query: '行政许可法', limit: 5 } });
    const listData = JSON.parse(listRes.content[0].text);
    assert.ok(listData.total >= 5);

    const req = buildRealRequest();
    const okRes = await client.callTool({ name: 'legal_verify_claim', arguments: { request: req } });
    assert.ok(!okRes.isError);
    assert.equal(JSON.parse(okRes.content[0].text).overall, 'verified');

    const ansRes = await client.callTool({ name: 'legal_verify_answer_text', arguments: { answerText: ANSWER_PRESETS[2].text } });
    assert.ok(!ansRes.isError);
    const ansReport = JSON.parse(ansRes.content[0].text);
    assert.equal(ansReport.overall, 'partial');
    assert.equal(ansReport.answerSummary.failedQuoteCount, 0);
    assert.ok(ansReport.answerSummary.estimatedUnverifiedClaimSentences >= 1);

    const bad = structuredClone(req);
    bad.quotes = [{ text: '这是一句编造的、法条里根本不存在的处罚规定' }];
    const badRes = await client.callTool({ name: 'legal_verify_claim', arguments: { request: bad } });
    assert.ok(!badRes.isError);
    assert.equal(JSON.parse(badRes.content[0].text).overall, 'rejected');

    const invalidRes = await client.callTool({ name: 'legal_verify_claim', arguments: { request: { format: 'bad' } } });
    assert.equal(invalidRes.isError, true);
  } finally {
    await client.close();
  }
});
