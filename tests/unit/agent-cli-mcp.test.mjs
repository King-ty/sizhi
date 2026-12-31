import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { installSqliteFromSource } from '../../cli/search-engine-install.mjs';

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

test('官方 MCP SDK stdio 客户端：7 个只读工具，pass/rejected 均正常返回，检索与查漏可用，schema 错标 isError', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-mcp-test-'));
  const emptyInstallDir = path.join(tmpRoot, 'empty-sqlite');
  fs.mkdirSync(emptyInstallDir, { recursive: true });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...NODE_FLAGS, path.join(ROOT, 'cli/mcp-server.mjs')],
    cwd: ROOT,
    stderr: 'pipe',
    env: { ...process.env, SIZHI_SEARCH_SQLITE_DIR: emptyInstallDir, SIZHI_CACHE_DIR: path.join(tmpRoot, 'cache') },
  });
  const client = new Client({ name: 'sizhi-selfcheck-test', version: '1.0.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['legal_check_gaps', 'legal_get_model_spec', 'legal_list_models', 'legal_read_report', 'legal_request_snapshot', 'legal_run_model', 'legal_search', 'legal_selfcheck']);

    const info = JSON.parse((await client.readResource({ uri: 'sizhi://build/info' })).contents[0].text);
    assert.equal(client.getServerVersion().version, info.applicationVersion);
    assert.equal(info.inventoryVersion, 2);
    assert.ok(info.stats.models > 0);
    const listRes = await client.callTool({ name: 'legal_list_models', arguments: { query: '行政许可法', limit: 5 } });
    const listData = JSON.parse(listRes.content[0].text);
    assert.ok(listData.total >= 5);
    assert.equal(listData.detail, 'summary');
    assert.ok(listData.models.every(m => typeof m.conclusion === 'string' && !('quote' in m)));
    assert.ok(listData.models.every((m) => m.supported === true));

    const allList = JSON.parse((await client.callTool({ name: 'legal_list_models', arguments: { query: '', limit: 5, includeUnsupported: true } })).content[0].text);
    assert.ok(allList.total > listData.total || allList.total >= 1000, 'includeUnsupported 可检索全库目录');

    const req = passBundle();
    const okRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: req } });
    assert.ok(!okRes.isError);
    const okRep = JSON.parse(okRes.content[0].text);
    assert.equal(okRep.overall, 'pass');
    assert.equal(okRep.view, 'summary');
    assert.equal('checks' in okRep, false);
    const read = async args => client.callTool({ name: 'legal_read_report', arguments: args });
    const full = JSON.parse((await read({ reportId: okRep.reportId, view: 'full' })).content[0].text);
    assert.ok(full.textDiagnostic.includes('验证通过'));
    assert.equal(full.reportHash, okRep.reportHash);

    const badRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: rejectBundle() } });
    assert.ok(!badRes.isError, 'rejected 作为正常结果返回，不标 isError');
    const badRep = JSON.parse(badRes.content[0].text);
    assert.equal(badRep.overall, 'rejected');
    assert.ok(badRep.counts.failed > 0);
    const list = JSON.parse((await read(badRep.nextCall)).content[0].text);
    const detail = JSON.parse((await read({ reportId: badRep.reportId, view: 'detail', itemId: list.items[0].id })).content[0].text);
    assert.ok(!detail.value.ok && detail.value.help);

    const invalidRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: { conclusion: 123 } } });
    assert.equal(invalidRes.isError, true);

    const specRes = await client.callTool({ name: 'legal_get_model_spec', arguments: { modelId: req.claims[0].modelId } });
    assert.ok(!specRes.isError);
    assert.ok(Array.isArray(JSON.parse(specRes.content[0].text).params));

    const runRes = await client.callTool({ name: 'legal_run_model', arguments: { modelId: req.claims[0].modelId, args: req.claims[0].args } });
    assert.ok(!runRes.isError);
    assert.equal(JSON.parse(runRes.content[0].text).run.status, 'ok');

    const sRes = await client.callTool({ name: 'legal_search', arguments: { query: '哺乳', scope: 'articles', limit: 5 } });
    assert.ok(!sRes.isError, 'legal_search scan 正常调用不应 isError');
    const sData = JSON.parse(sRes.content[0].text);
    assert.equal(sData.engine, 'scan');
    assert.ok(sData.articleHits.length > 0);
    assert.ok(Array.isArray(sData.guidance), 'legal_search 默认应返回 guidance 数组');

    const sGuided = JSON.parse((await client.callTool({ name: 'legal_search', arguments: { query: '道路交通安全法实施条例', limit: 10 } })).content[0].text);
    assert.ok(sGuided.guidance.some((g) => g.kind === 'statutory-basis' && g.targetLawTitle === '中华人民共和国道路交通安全法'), 'MCP 应返回明文制定依据提示');
    const sc0 = sGuided.guidance.find((g) => g.suggestedCall && g.kind === 'statutory-basis');
    if (sc0) {
      const followed = JSON.parse((await client.callTool({ name: 'legal_search', arguments: sc0.suggestedCall })).content[0].text);
      assert.ok(followed.articleHits.length + followed.modelHits.length > 0, 'MCP 展开 suggestedCall 再检索须非空');
    }
    const sNoGuidance = JSON.parse((await client.callTool({ name: 'legal_search', arguments: { query: '哺乳', scope: 'articles', limit: 3, includeGuidance: false } })).content[0].text);
    assert.equal(Object.prototype.hasOwnProperty.call(sNoGuidance, 'guidance'), false, 'includeGuidance=false 时 MCP 响应不含 guidance 键');

    const s42 = JSON.parse((await client.callTool({ name: 'legal_search', arguments: { query: '第42条', lawTitle: '行政许可', limit: 5 } })).content[0].text);
    assert.ok(s42.articleHits.some((h) => h.lawTitle.includes('行政许可') && h.article === '42'));

    const emptyQ = await client.callTool({ name: 'legal_search', arguments: { query: '   ' } });
    assert.equal(emptyQ.isError, true);

    const notInstalled = await client.callTool({ name: 'legal_search', arguments: { query: '哺乳', engine: 'sqlite-fts5' } });
    assert.equal(notInstalled.isError, true, '指定未安装目录请求 sqlite-fts5 必须 isError=true');
    assert.ok(JSON.parse(notInstalled.content[0].text).error.includes('search-engine install sqlite'));

    const gSeed = 'CnLaw.Semantics.FirstHireDoubleWage.firstHireRule';
    const gRes = await client.callTool({ name: 'legal_check_gaps', arguments: { modelIds: [gSeed] } });
    assert.ok(!gRes.isError);
    const gData = JSON.parse(gRes.content[0].text);
    assert.equal(gData.strictEnabled, false);
    assert.equal(gData.strictOk, null);
    assert.ok(gData.strictGapCount >= 1);
    assert.ok(Array.isArray(gData.notes) && gData.notes.length > 0);

    const gStrict = await client.callTool({ name: 'legal_check_gaps', arguments: { modelIds: [gSeed], strict: true, limit: 5 } });
    assert.ok(!gStrict.isError, 'strictOk=false 在 MCP 中作为正常判定结果返回，不标 isError');
    const gsData = JSON.parse(gStrict.content[0].text);
    assert.equal(gsData.strictEnabled, true);
    assert.equal(typeof gsData.strictOk, 'boolean');
    assert.ok(gRes.isError !== true);

    const gEmpty = await client.callTool({ name: 'legal_check_gaps', arguments: { modelIds: [] } });
    assert.equal(gEmpty.isError, true);

    // Real sqlite-fts5 path over MCP stdio after installing into isolated temp directory
    const installedDir = path.join(tmpRoot, 'installed-sqlite');
    await installSqliteFromSource({ installRoot: installedDir, source: new LocalFsSource(path.join(ROOT, 'public')) });
    const transport2 = new StdioClientTransport({
      command: process.execPath,
      args: [...NODE_FLAGS, path.join(ROOT, 'cli/mcp-server.mjs')],
      cwd: ROOT,
      stderr: 'pipe',
      env: { ...process.env, SIZHI_SEARCH_SQLITE_DIR: installedDir, SIZHI_CACHE_DIR: path.join(tmpRoot, 'cache2') },
    });
    const client2 = new Client({ name: 'sizhi-sqlite-mcp-test', version: '1.0.0' }, { capabilities: {} });
    await client2.connect(transport2);
    try {
      const sqlRes = await client2.callTool({ name: 'legal_search', arguments: { query: '行政处罚', engine: 'sqlite-fts5', limit: 5 } });
      assert.ok(!sqlRes.isError, `安装后 sqlite-fts5 MCP 搜索不应报错：${sqlRes.content?.[0]?.text?.slice(0, 200)}`);
      const sqlData = JSON.parse(sqlRes.content[0].text);
      assert.equal(sqlData.engine, 'sqlite-fts5');
      assert.ok(sqlData.articleHits.length + sqlData.modelHits.length > 0);
    } finally {
      await client2.close();
    }
  } finally {
    await client.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
