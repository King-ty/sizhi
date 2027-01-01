import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createVerifierMcpServer } from '../../cli/mcp-server.ts';
import { reportFiles } from '../../adapters/node-report-files.ts';
import { createReportStore } from '../../lib/app/report-store.ts';
import { setReportPolicy } from '../../adapters/node-network.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLI = path.join(ROOT, 'cli', 'sizhi.mjs');
const EXAMPLE_BUNDLE = path.join(ROOT, 'skills', 'legal-verifier', 'examples', 'selfcheck.example.json');

function makeTemp(t, prefix = 'sizhi-report-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(cfgDir, args, timeout = 90_000) {
  const res = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      SIZHI_CONFIG_DIR: cfgDir,
      XDG_CONFIG_HOME: path.join(path.dirname(cfgDir), 'xdg'),
    },
    encoding: 'utf8',
    timeout,
  });
  return {
    status: res.status,
    signal: res.signal,
    error: res.error,
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
  };
}

function runJsonCli(cfgDir, args, timeout = 90_000) {
  const r = runCli(cfgDir, args, timeout);
  assert.equal(r.error, undefined, `CLI 调用异常：${r.error?.message || ''}`);
  assert.equal(r.signal, null, `CLI 未自行退出（疑似后台驻留）：signal=${r.signal}`);
  assert.equal(r.status, 0, `CLI 应成功退出，实得 ${r.status}：${r.stderr.slice(0, 400)}`);
  return JSON.parse(r.stdout);
}

function reportFixture() {
  const groups = Array.from({ length: 22 }, (_, i) => ({
    id: 'v' + (i + 1), current: i, refs: [{ claimId: 'A' + i, argIndex: 0, path: ['n'] }],
  }));
  const proof = (i, n) => ({
    upstreamCommit: 'demo', kernel: 'kernel', strategy: i === 19 ? null : 'original',
    environmentSha256: 'environment-' + i, indexSha256: 'index', models: [{ id: 'demo', slot: 0, signature: 'signature' }],
    goal: { domains: Array(n).fill('nat'), kind: 'all', mode: 3, draft: ['yes'], target: ['model', 0, ['x', 0], ['nat', 7]] },
  });
  const checks = [...groups.map(g => [g.id]), groups.filter((_, i) => i !== 19).map(g => g.id)]
    .map((varying, i) => ({ varying, proof: proof(i, varying.length), evaluated: 0, cardinality: null,
      status: i === 19 ? 'unproved' : 'proved' }));
  return {
    format: 'sizhi-selfcheck', version: 1, overall: 'pass', reportHash: 'h', upstreamCommit: 'demo',
    conclusion: 'established', computedConclusion: 'established', reproducibility: {}, stats: { passed: 1, failed: 0 },
    keyFacts: { critical: [], irrelevant: [], dependence: { groups, checks, truncated: false, budget: 1 } },
    checks: [{ code: 'evidence-anchor', evidenceFor: { claimId: 'A19', modelId: 'demo' }, title: '摘录', ok: true,
      actual: { argIndex: 0, materialId: 'm', start: 0, end: 4, excerpt: '虚构原话' } }],
    textDiagnostic: '虚构报告', boundaryNotes: [],
  };
}

async function connectMcp(t, name) {
  const server = createVerifierMcpServer('wasm');
  const [stClient, stServer] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: '1' });
  await server.connect(stServer);
  await client.connect(stClient);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

test('跨进程 sizhi report：开启写盘后新进程按 ID 读盘，关闭写盘 list 为空但 clean 可用，非 summary 完整输出零孤儿落盘，不碰自有文件', { timeout: 180_000 }, (t) => {
  const rootDir = makeTemp(t);
  const cfgDir = path.join(rootDir, 'config');
  const reportsDir = path.join(cfgDir, 'reports-v1');

  const policy = runJsonCli(cfgDir, ['config', 'set', 'save-reports', 'on']);
  assert.equal(policy.saveReports, true);
  assert.equal(fs.existsSync(reportsDir), false, '仅设置保存偏好不应提前创建报告目录');

  const first = runJsonCli(cfgDir, ['selfcheck', EXAMPLE_BUNDLE, '--no-prove-dependence', '--summary']);
  assert.equal(first.storage, 'file');
  assert.match(first.reportId, /^[a-f0-9]{32}$/);
  const diskFile = path.join(reportsDir, `${first.reportId}.json`);
  assert.ok(fs.existsSync(diskFile), '开启写盘且 --summary 时报告文件应落盘');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(reportsDir).mode & 0o077, 0, '报告目录权限须仅属主可访问');
    assert.equal(fs.statSync(diskFile).mode & 0o077, 0, '报告文件权限须仅属主可访问');
  }

  const shown = runJsonCli(cfgDir, ['report', 'show', first.reportId, '--summary']);
  assert.equal(shown.reportHash, first.reportHash);
  assert.equal(shown.reportId, first.reportId);
  const listed = runJsonCli(cfgDir, ['report', 'list']);
  assert.ok(Array.isArray(listed) && listed.some((row) => row.id === first.reportId));

  const userDir = path.join(rootDir, 'user-exports');
  fs.mkdirSync(userDir, { recursive: true });
  const userExport = path.join(userDir, 'my-report.json');
  const dedup = runCli(cfgDir, ['selfcheck', EXAMPLE_BUNDLE, '--no-prove-dependence', '--deduplicate']);
  assert.equal(dedup.status, 0);
  fs.writeFileSync(userExport, dedup.stdout.trim() + '\n');
  assert.equal(fs.readdirSync(reportsDir).filter((f) => /^[a-f0-9]{32}\.json$/.test(f)).length, 1, '--deduplicate 完整直出不得另存磁盘报告');
  const noteInManaged = path.join(reportsDir, 'notes.json');
  fs.writeFileSync(noteInManaged, '{"mine":true}\n');

  assert.equal(runJsonCli(cfgDir, ['config', 'set', 'save-reports', 'off']).saveReports, false);
  assert.deepEqual(runJsonCli(cfgDir, ['report', 'list']), [], '关闭写盘许可时 report list 不应列出历史可回查编号');
  const denied = runCli(cfgDir, ['report', 'show', first.reportId]);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /未开启磁盘回查/);
  assert.ok(fs.existsSync(diskFile), '关闭回查许可不应删除既有文件');
  const ownRead = runJsonCli(cfgDir, ['report', 'show', '--file', userExport, '--summary']);
  assert.ok(ownRead.reportHash);
  assert.equal('reportId' in ownRead, false, '按自有文件读取不应伪装成会话内可回查 ID');
  const ownFull = runJsonCli(cfgDir, ['report', 'show', '--file', userExport, '--full']);
  assert.equal('reportId' in ownFull, false, '--file --full 同样不附带会话回查 ID');
  assert.equal('continuation' in ownFull, false);

  const delNoYes = runCli(cfgDir, ['report', 'delete', first.reportId]);
  assert.notEqual(delNoYes.status, 0);
  assert.ok(fs.existsSync(diskFile));
  const dryOff = runJsonCli(cfgDir, ['report', 'clean', '--dry-run']);
  assert.ok(dryOff.wouldDelete.includes(first.reportId), '关闭写盘许可后仍应能预览清理受管历史文件');

  const cleaned = runJsonCli(cfgDir, ['report', 'clean', '--yes']);
  assert.ok(cleaned.deleted >= 1);
  assert.equal(fs.existsSync(diskFile), false);
  assert.ok(fs.existsSync(noteInManaged), '受管目录内的非报告文件不得被清理');
  assert.ok(fs.existsSync(userExport), '用户自有导出文件不得被清理');

  runJsonCli(cfgDir, ['config', 'set', 'save-reports', 'on']);
  const plainFull = runCli(cfgDir, ['selfcheck', EXAMPLE_BUNDLE, '--no-prove-dependence']);
  assert.equal(plainFull.status, 0);
  assert.ok(JSON.parse(plainFull.stdout).reportHash, '非 --summary 仍返回完整报告');
  assert.equal(fs.readdirSync(reportsDir).filter((f) => /^[a-f0-9]{32}\.json$/.test(f)).length, 0, '开启写盘时非 --summary 普通输出也不得另存无 ID 孤儿文件');
  assert.deepEqual(runJsonCli(cfgDir, ['report', 'list']), []);
});

test('未授权写盘时：CLI --summary 明示不可回查且零落盘，普通完整输出也不落盘、不起后台服务', { timeout: 120_000 }, (t) => {
  const rootDir = makeTemp(t);
  const cfgDir = path.join(rootDir, 'unauthorized-config');

  const summary = runJsonCli(cfgDir, ['selfcheck', EXAMPLE_BUNDLE, '--no-prove-dependence', '--summary']);
  assert.equal(summary.storage, 'none');
  assert.equal('reportId' in summary, false, '未保存时不得给出可回查的 reportId');
  assert.equal(summary.nextCall, null);
  assert.match(summary.note, /未保存/);
  assert.equal(fs.existsSync(cfgDir), false, '未授权时连偏好目录都不应因自证而创建');

  const full = runJsonCli(cfgDir, ['selfcheck', EXAMPLE_BUNDLE, '--no-prove-dependence']);
  assert.ok(full.reportHash && (full.overall === 'pass' || full.overall === 'rejected'));
  assert.equal(fs.existsSync(path.join(cfgDir, 'reports-v1')), false, '未授权普通输出不得写报告文件');

  const r = runCli(cfgDir, ['report', 'show', '1'.repeat(32)]);
  assert.notEqual(r.status, 0);
});

test('setReportPolicy：save-reports 与 report-limit 合法读写、非法输入拒绝且不污染原配置', (t) => {
  const dir = makeTemp(t);
  const prev = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = path.join(dir, 'cfg');
  try {
    assert.equal(setReportPolicy('save-reports', 'on').saveReports, true);
    assert.equal(setReportPolicy('save-reports', 'off').saveReports, false);
    assert.equal(setReportPolicy('report-limit', '8').reportLimit, 8);
    for (const [k, v] of [['save-reports', 'yes'], ['report-limit', '0'], ['report-limit', '-1'], ['report-limit', '2.5'], ['report-limit', 'abc']]) {
      assert.throws(() => setReportPolicy(k, v), /save-reports 使用|report-limit 使用/);
    }
    const after = runCli(path.join(dir, 'cfg'), ['config', 'get']);
    assert.equal(JSON.parse(after.stdout).reportLimit, 8);
    assert.equal(JSON.parse(after.stdout).saveReports, false);
  } finally {
    if (prev === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = prev;
  }
});

test('reportFiles 与 createReportStore 故障防护：权限过宽/非目录拒绝、原子写不覆盖且无临时残留、外部损坏与删除拒绝读取', (t) => {
  const dir = makeTemp(t);
  const root = path.join(dir, 'managed');
  const files = reportFiles(root);
  const store = createReportStore(1, files);

  const s1 = store.remember(reportFixture());
  const s2 = store.remember(reportFixture());
  assert.notEqual(s1.reportId, s2.reportId, '每次生成独立报告 ID');
  assert.equal(files.list().length, 2, '内存按容量 1 淘汰不删除磁盘文件');
  assert.equal(store.read(s1.reportId, { view: 'summary' }).reportId, s1.reportId, '内存淘汰后可从磁盘读回');

  const beforeCount = fs.readdirSync(root).length;
  assert.throws(() => files.put(s1.reportId, reportFixture()), /EEXIST/);
  assert.equal(fs.readdirSync(root).length, beforeCount, '写入冲突后不得残留临时文件');
  assert.equal(files.get(s1.reportId).reportHash, 'h', '冲突写入不得覆盖原文件');

  files.remove(s2.reportId);
  assert.throws(() => store.read(s2.reportId, { view: 'summary' }), /失效|不存在/);

  const s4 = store.remember(reportFixture());
  store.remember(reportFixture());
  fs.writeFileSync(path.join(root, `${s4.reportId}.json`), '{"format":"sizhi-selfcheck","corrupted":', 'utf8');
  assert.throws(() => store.read(s4.reportId, { view: 'summary' }), undefined, '内存已淘汰且磁盘文件损坏时必须报错');

  for (const bad of ['../escape', 'A'.repeat(32), 'abc', `${'a'.repeat(33)}`]) {
    assert.throws(() => files.get(bad), /报告编号无效/);
    assert.throws(() => files.remove(bad), /报告编号无效/);
    assert.throws(() => files.put(bad, reportFixture()), /报告编号无效/);
  }
  assert.throws(() => createReportStore(0), /正整数/);
  assert.throws(() => createReportStore(-2), /正整数/);
  assert.throws(() => createReportStore(1.5), /正整数/);

  if (process.platform !== 'win32') {
    const loose = path.join(dir, 'loose');
    fs.mkdirSync(loose);
    fs.chmodSync(loose, 0o755);
    assert.throws(() => reportFiles(loose).list(), /报告目录不可用/);
    assert.throws(() => reportFiles(loose).put('b'.repeat(32), reportFixture()), /报告目录不可用/);
  }
  const notDir = path.join(dir, 'plain-file');
  fs.writeFileSync(notDir, 'not a dir');
  assert.throws(() => reportFiles(notDir).list(), /报告目录不可用/);
  assert.throws(() => reportFiles(notDir).put('c'.repeat(32), reportFixture()), /报告目录不可用/);
});

test('MCP 未授权写盘时：reportView=full 与兼容 includeTextDiagnostic 完整输出不挤占会话 LRU，摘要按最近使用保留 4 份', { timeout: 180_000 }, async (t) => {
  const dir = makeTemp(t);
  const prevCfg = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = path.join(dir, 'mcp-prefs');
  t.after(() => {
    if (prevCfg === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = prevCfg;
  });

  const client = await connectMcp(t, 'report-lru-test');
  const req = JSON.parse(fs.readFileSync(EXAMPLE_BUNDLE, 'utf8'));
  const selfcheck = async (extra = {}) => {
    const res = await client.callTool({ name: 'legal_selfcheck', arguments: { request: req, ...extra } });
    assert.notEqual(res.isError, true, `selfcheck 调用失败：${JSON.stringify(res.content).slice(0, 300)}`);
    return JSON.parse(res.content[0].text);
  };
  const readReport = (args) => client.callTool({ name: 'legal_read_report', arguments: args });

  const summaries = [];
  for (let i = 0; i < 4; i += 1) summaries.push(await selfcheck());
  for (let i = 0; i < 5; i += 1) {
    const full = await selfcheck({ reportView: 'full' });
    assert.ok(Array.isArray(full.checks) && full.reportHash === summaries[0].reportHash);
  }
  const legacyFull = await selfcheck({ includeTextDiagnostic: true });
  assert.ok(Array.isArray(legacyFull.checks));
  assert.equal(fs.existsSync(path.join(dir, 'mcp-prefs', 'reports-v1')), false, '未授权写盘时完整输出也不应落盘');

  for (const s of summaries) {
    const res = await readReport(s.nextCall);
    assert.notEqual(res.isError, true, `完整报告输出后摘要 ${s.reportId} 不应被挤掉`);
    assert.equal(JSON.parse(res.content[0].text).reportId, s.reportId);
  }
  await selfcheck();
  assert.equal((await readReport(summaries[0].nextCall)).isError, true, '第 5 份摘要生成后最早摘要应按 LRU 淘汰');
});

test('MCP 开启写盘时：分级摘要落盘且内存淘汰后可从磁盘按需读回，full 零新增落盘，跨会话句柄严格隔离', { timeout: 180_000 }, async (t) => {
  const dir = makeTemp(t);
  const cfgDir = path.join(dir, 'mcp-write-prefs');
  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(cfgDir, 'preferences.json'), JSON.stringify({ network: 'offline', saveReports: true, reportLimit: 2 }) + '\n');
  const reportsDir = path.join(cfgDir, 'reports-v1');

  const prevCfg = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = cfgDir;
  t.after(() => {
    if (prevCfg === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = prevCfg;
  });

  const clientA = await connectMcp(t, 'session-a');
  const req = JSON.parse(fs.readFileSync(EXAMPLE_BUNDLE, 'utf8'));
  const call = async (client, name, args) => client.callTool({ name, arguments: args });

  const s1 = JSON.parse((await call(clientA, 'legal_selfcheck', { request: req })).content[0].text);
  const s2 = JSON.parse((await call(clientA, 'legal_selfcheck', { request: req })).content[0].text);
  const s3 = JSON.parse((await call(clientA, 'legal_selfcheck', { request: req })).content[0].text);
  assert.equal(fs.readdirSync(reportsDir).filter((f) => f.endsWith('.json')).length, 3, '内存容量 2 淘汰不得删除磁盘文件');

  const diskCountBeforeFull = fs.readdirSync(reportsDir).filter((f) => f.endsWith('.json')).length;
  const full = JSON.parse((await call(clientA, 'legal_selfcheck', { request: req, reportView: 'full' })).content[0].text);
  assert.ok(Array.isArray(full.checks));
  assert.equal(fs.readdirSync(reportsDir).filter((f) => f.endsWith('.json')).length, diskCountBeforeFull, '开启写盘时 full 完整直出也不应另写磁盘报告文件');

  // s1 已被容量 2 的内存 LRU 淘汰（随后 full 不 touch），但可从本会话写盘的磁盘文件按需读回
  const readS1 = await call(clientA, 'legal_read_report', { ...s1.nextCall });
  assert.notEqual(readS1.isError, true, '内存淘汰后应能从本会话磁盘文件读回');
  assert.equal(JSON.parse(readS1.content[0].text).reportId, s1.reportId);

  // 另一个 MCP 会话即便面对同一台机器同一目录，也无权读取本会话编号
  const clientB = await connectMcp(t, 'session-b');
  for (const s of [s1, s2, s3]) {
    const other = await call(clientB, 'legal_read_report', { reportId: s.reportId, view: 'summary' });
    assert.equal(other.isError, true, '跨会话读取本机落盘报告编号必须被拒绝');
  }
});

test('专用目录按编号清理，预览与实际一致，不检查 JSON 内容也不跨目录', t => {
  const dir = makeTemp(t);
  const managed = path.join(dir, 'reports-v1');
  fs.mkdirSync(managed, { mode: 0o700 });
  const note = 'a'.repeat(32), damaged = '0'.repeat(32), multiple = 'd'.repeat(32);
  const list = [note, damaged].sort();
  fs.writeFileSync(path.join(managed, note + '.json'), '{"note":"合成笔记"}');
  fs.writeFileSync(path.join(managed, damaged + '.json'), '{');
  const outside = path.join(dir, note + '.json');
  fs.writeFileSync(outside, '个人导出');
  const keep = ['B'.repeat(32) + '.json', 'notes.json', note + '.json.bak', note + '.sizhi.zip'];
  for (const name of keep) fs.writeFileSync(path.join(managed, name), '保留');
  fs.linkSync(outside, path.join(managed, multiple + '.json'));
  const preview = runJsonCli(dir, ['report', 'clean', '--dry-run']);
  assert.deepEqual(preview.wouldDelete.sort(), list);
  assert.equal(fs.readdirSync(managed).length, list.length + keep.length + 1);
  assert.equal(runJsonCli(dir, ['report', 'clean', '--yes']).deleted, list.length);
  assert.deepEqual(fs.readdirSync(managed).sort(), [...keep, multiple + '.json'].sort());
  assert.equal(fs.readFileSync(outside, 'utf8'), '个人导出');
});
