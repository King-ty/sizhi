import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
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
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function passBundle() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.example.json'), 'utf8'));
}

function rejectBundle() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.reject.example.json'), 'utf8'));
}

test('CLI selfcheck：通过退 0（含 --text），打回退 1 且文本带 help，坏 schema 退 2，list/spec/run 正常', () => {
  const ok = runCli(['selfcheck', '--stdin', '--compact'], JSON.stringify(passBundle()));
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  const repOk = JSON.parse(ok.stdout);
  assert.equal(repOk.overall, 'pass');
  assert.equal(repOk.stats.failed, 0);
  assert.ok(repOk.keyFacts && Array.isArray(repOk.keyFacts.critical));

  const txtOk = runCli(['verify', '--stdin', '--text'], JSON.stringify(passBundle()));
  assert.equal(txtOk.status, 0);
  assert.ok(txtOk.stdout.includes('司直论据核验报告') && txtOk.stdout.includes('验证通过'));

  const bad = runCli(['selfcheck', '--stdin', '--compact'], JSON.stringify(rejectBundle()));
  assert.equal(bad.status, 1, bad.stderr);
  const repBad = JSON.parse(bad.stdout);
  assert.equal(repBad.overall, 'rejected');
  assert.ok(repBad.checks.some((c) => !c.ok && c.help));

  const badText = runCli(['selfcheck', '--stdin', '--text'], JSON.stringify(rejectBundle()));
  assert.equal(badText.status, 1);
  assert.ok(badText.stdout.includes('help:') && badText.stdout.includes('↳') && badText.stdout.includes('^'));
  assert.ok(badText.stdout.includes('打回重写'));

  const invalid = runCli(['selfcheck', '--stdin', '--compact'], JSON.stringify({ conclusion: 'bad', claims: [], logic: {}, quotes: [] }));
  assert.equal(invalid.status, 2);
  assert.ok(invalid.stderr.includes('conclusion'));

  const listRes = runCli(['list', '行政许可法', '--compact']);
  assert.equal(listRes.status, 0, listRes.stderr);
  const listItems = JSON.parse(listRes.stdout);
  assert.ok(listItems.length >= 1);
  assert.ok(listItems.every((m) => m.supported !== false));

  const allRes = runCli(['list', '行政许可', '--all', '--compact']);
  assert.equal(allRes.status, 0);
  assert.ok(JSON.parse(allRes.stdout).length >= listItems.length);

  const m0 = passBundle().claims[0];
  const specRes = runCli(['spec', m0.modelId, '--compact']);
  assert.equal(specRes.status, 0, specRes.stderr);
  assert.equal(JSON.parse(specRes.stdout).id, m0.modelId);

  const runRes = runCli(['run', m0.modelId, JSON.stringify(m0.args), '--compact']);
  assert.equal(runRes.status, 0, runRes.stderr);
  assert.equal(JSON.parse(runRes.stdout).status, 'ok');
});

test('官方 MCP SDK stdio 客户端：仅 4 个自证工具，pass/rejected 均正常返回，schema 错标 isError', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...NODE_FLAGS, path.join(ROOT, 'cli/mcp-server.mjs')],
    cwd: ROOT,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'sizhi-selfcheck-test', version: '1.0.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['legal_get_model_spec', 'legal_list_models', 'legal_run_model', 'legal_selfcheck']);

    const listRes = await client.callTool({ name: 'legal_list_models', arguments: { query: '行政许可法', limit: 5 } });
    const listData = JSON.parse(listRes.content[0].text);
    assert.ok(listData.total >= 5);
    assert.ok(listData.models.every((m) => m.supported === true));

    const allList = JSON.parse((await client.callTool({ name: 'legal_list_models', arguments: { query: '', limit: 5, includeUnsupported: true } })).content[0].text);
    assert.ok(allList.total > listData.total || allList.total >= 1000, 'includeUnsupported 可检索全库目录');

    const req = passBundle();
    const okRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: req } });
    assert.ok(!okRes.isError);
    const okRep = JSON.parse(okRes.content[0].text);
    assert.equal(okRep.overall, 'pass');
    assert.ok(okRep.textDiagnostic.includes('验证通过'));

    const badRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: rejectBundle() } });
    assert.ok(!badRes.isError, 'rejected 作为正常结果返回，不标 isError');
    const badRep = JSON.parse(badRes.content[0].text);
    assert.equal(badRep.overall, 'rejected');
    assert.ok(badRep.checks.some((c) => !c.ok && c.help));

    const invalidRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: { conclusion: 123 } } });
    assert.equal(invalidRes.isError, true);

    const specRes = await client.callTool({ name: 'legal_get_model_spec', arguments: { modelId: req.claims[0].modelId } });
    assert.ok(!specRes.isError);
    assert.ok(Array.isArray(JSON.parse(specRes.content[0].text).params));

    const runRes = await client.callTool({ name: 'legal_run_model', arguments: { modelId: req.claims[0].modelId, args: req.claims[0].args } });
    assert.ok(!runRes.isError);
    assert.equal(JSON.parse(runRes.content[0].text).run.status, 'ok');
  } finally {
    await client.close();
  }
});
