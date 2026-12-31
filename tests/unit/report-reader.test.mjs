import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startSizhiServe } from '../../cli/serve.ts';
import { reportSession } from '../../cli/report-session.ts';
import { packReport, reportChunks, shareProofTerms, unpackReport } from '../../lib/selfcheck/report-codec.ts';
import { reportReader } from '../../lib/selfcheck/report-reader.ts';

function fixture() {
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

test('公式节点只按完整结构共享，绑定信息、报告版本与原始字节可还原', () => {
  const share = shareProofTerms();
  const report = fixture(), dep = report.keyFacts.dependence;
  const before = JSON.stringify(report);
  for (const check of dep.checks) check.proof = share(check.proof);
  const a = dep.checks[0].proof, b = dep.checks[1].proof;
  assert.equal(a.goal.target, b.goal.target);
  assert.notEqual(a.environmentSha256, b.environmentSha256);
  assert.throws(() => a.goal.target[2].push('bad'), TypeError);
  for (const target of [['model', '0', ['x', 0], ['nat', 7]], ['model', 0, ['nat', 7], ['x', 0]],
    ['model', 0, ['x', 1], ['nat', 7]], ['other', 0, ['x', 0], ['nat', 7]]]) {
    assert.notEqual(share({ ...a, goal: { ...a.goal, target } }).goal.target, a.goal.target);
  }
  const packed = JSON.parse(JSON.stringify(packReport(report)));
  assert.equal(packed.nodes.length, 4);
  assert.throws(() => unpackReport(packed.data), /公式引用/);
  assert.equal(JSON.stringify(unpackReport(packed)), before);
  assert.equal([...reportChunks(report)].join(''), before);
  assert.equal(unpackReport(report), report);
  assert.throws(() => unpackReport({ ...report, version: 0 }), /编码版本/);
  assert.throws(() => unpackReport({ ...packed, digest: 'damaged' }), /公式引用/);
  for (const change of [
    p => p.version++, p => p.nodes.pop(), p => { p.nodes[0] = ['x', [0]]; },
    p => { p.nodes[1] = ['x', [-1]]; }, p => { p.nodes[2] = ['x', [1, 2]]; },
    p => { p.data.keyFacts.dependence.checks[0].proof.goal.target = 99999; },
    p => { p.data.keyFacts.dependence.checks.at(-1).varying.pop(); },
    p => { p.data.keyFacts.dependence.checks[0].proof.upstreamCommit = 'other'; },
    p => { delete p.data.keyFacts.dependence.checks[0].proof; },
    p => { p.data.keyFacts.dependence.checks[0].proof.goal.domains[0] = 'invalid'; },
    p => { delete p.data.keyFacts.dependence.checks[0].proof.environmentSha256; },
    p => { p.data.keyFacts.dependence.groups[1].id = 'v1'; },
    p => { p.data.keyFacts.dependence.groups[1] = null; },
  ]) {
    const broken = structuredClone(packed);
    change(broken);
    const { digest, ...body } = broken;
    assert.ok(digest);
    broken.digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    assert.throws(() => unpackReport(broken), /公式引用/);
  }
});

test('摘要只计本次实际联合范围，直接查明细、完整命题和筛选翻页均不改变结果', () => {
  const source = fixture(), before = JSON.stringify(source);
  const reader = reportReader(source);
  assert.equal(reader.summary.dependence.joint.variables, 21);
  assert.equal(reader.summary.firstAttention.id, 'p20');
  assert.equal(reader.summary.counts.attention, 1);
  assert.equal(reader.summary.criticalFacts, 0);
  assert.equal(reader.summary.checks, undefined);
  assert.equal(reader.page('all').items[0].id, 'p20');
  const first = reader.page('dependent'), last = reader.read(first.nextCall);
  assert.equal(first.items.length, 20);
  assert.equal(last.items.length, 2);
  assert.equal(last.nextCall, null);
  assert.equal(new Set([...first.items, ...last.items].map(x => x.id)).size, 22);
  const detail = reader.item('p20', 'detail').value;
  assert.equal(detail.inJoint, false);
  assert.equal(detail.proof, undefined);
  assert.equal(detail.current, 19);
  assert.equal(detail.evidence[0].sources[0].actual.excerpt, '虚构原话');
  assert.deepEqual(reader.item('p23', 'detail').value.excluded, ['v20']);
  assert.deepEqual(reader.item('p23', 'detail').value.excludedReasons,
    [{ group: 'v20', itemId: 'p20', status: 'unproved', reason: '未证出' }]);
  assert.equal(reader.page('all', 0, 20, 'unproved').total, 1);
  assert.equal(reader.item('p20', 'proof').value.proof.strategy, null);
  assert.throws(() => reader.item('v1', 'proof'));
  for (const index of [-1, 2.5, 50]) assert.throws(() => reader.page('dependent', index));
  assert.throws(() => reader.page('all', 0, 101));
  assert.equal(JSON.stringify(source), before);
  const singles = fixture();
  singles.keyFacts.dependence.checks.pop();
  assert.equal(reportReader(singles).summary.dependence.joint, null);
});

test('同一普通报告哈希的不同证明进度不能互换，续跑、过期、跨会话均严格隔离', () => {
  const one = reportSession(), two = reportSession();
  const pending = fixture();
  pending.keyFacts.dependence.proofBatch = { status: 'partial', items: [], continuation: 'demo' };
  const first = one.remember(pending);
  const query = { reportId: first.reportId, view: 'summary' };
  assert.throws(() => two.read(query), /失效/);
  assert.throws(() => one.read({ ...query, reportId: first.reportHash }), /失效/);
  const second = one.remember(fixture(), 'demo');
  assert.equal(first.reportHash, second.reportHash);
  assert.notEqual(first.reportId, second.reportId);
  assert.throws(() => one.read(query), /失效/);
  const latest = { reportId: second.reportId, view: 'summary' };
  assert.deepEqual(one.read(latest), second);
  for (let i = 0; i < 4; i++) one.remember(fixture());
  assert.throws(() => one.read(latest), /失效/);
});

test('本机 MCP 会话可多次读取，另一个已鉴权的客户端不能读取，显式关闭后释放', async t => {
  const server = await startSizhiServe({ port: 0 });
  const clients = [0, 1].map(() => new Client({ name: 'report-test', version: '1' }));
  const transports = clients.map(() => new StreamableHTTPClientTransport(new URL(server.url + '/mcp'),
    { requestInit: { headers: { Authorization: 'Bearer ' + server.token } } }));
  t.after(async () => { await Promise.allSettled(clients.map(client => client.close())); await server.close(); });
  for (const [i, client] of clients.entries()) await client.connect(transports[i]);
  const request = JSON.parse(readFileSync('skills/legal-verifier/examples/selfcheck.reject.example.json', 'utf8'));
  const result = await clients[0].callTool({ name: 'legal_selfcheck', arguments: { request } });
  const summary = JSON.parse(result.content[0].text);
  assert.equal(summary.overall, 'rejected');
  const read = (i, args) => clients[i].callTool({ name: 'legal_read_report', arguments: args });
  assert.equal((await read(1, summary.nextCall)).isError, true);
  const page = JSON.parse((await read(0, summary.nextCall)).content[0].text);
  assert.equal(page.items[0].status, 'failed');
  const q = { reportId: summary.reportId, view: 'full' };
  assert.equal(JSON.parse((await read(0, q)).content[0].text).reportHash, summary.reportHash);
  assert.equal((await read(0, { ...q, itemId: 'p1' })).isError, true);
  await transports[0].terminateSession();
});

test('状态查询不继承首页范围，非法状态与合法空结果分开', () => {
  const r = reportReader(fixture());
  assert.equal(r.page().category, 'attention');
  const page = r.read({ view: 'items', status: 'proved' });
  assert.equal(page.total, 22);
  assert.equal(r.read(page.nextCall).items.length, 2);
  assert.equal(r.page('dependent', 0, 20, 'proved').total, 21);
  assert.equal(r.page('attention', 0, 20, 'proved').total, 0);
  assert.equal(r.page(undefined, 0, 20, 'fault').total, 0);
  assert.throws(() => r.page(undefined, 0, 20, 'unproven'), /unproved/);
});

test('LRU 按成功读取刷新，非法查询不更新顺序', () => {
  const store = reportSession({ network: 'offline', reportLimit: 2 });
  const add = () => ({ reportId: store.remember(fixture()).reportId, view: 'summary' });
  const a = add(), b = add();
  store.read(a);
  assert.throws(() => store.read({ ...b, view: 'detail', itemId: 'p999' }));
  const c = add();
  assert.throws(() => store.read(b), /失效/);
  assert.equal(store.read(a).reportId, a.reportId);
  assert.equal(store.read(c).reportId, c.reportId);
});

test('本机文件读回、跨会话拒绝和删除失效', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { reportFiles } = await import('../../adapters/node-report-files.ts');
  const { createReportStore } = await import('../../lib/app/report-store.ts');
  const dir = mkdtempSync(join(tmpdir(), 'reports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = reportFiles(dir), store = createReportStore(1, files);
  const first = store.remember(fixture());
  store.remember(fixture());
  assert.equal(files.list().length, 2);
  assert.throws(() => createReportStore(1, files).read(first.reportId, { view: 'summary' }));
  assert.equal(store.read(first.reportId, { view: 'summary' }).reportId, first.reportId);
  files.remove(first.reportId);
  assert.throws(() => store.read(first.reportId, { view: 'summary' }));
  assert.throws(() => files.remove('../example'));
});
