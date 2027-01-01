import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getNodeRuntimeDeps, resolveNodeResourceSource } from '../../cli/node-runtime.mjs';
import { nodeProofHost } from '../../adapters/node-proof.ts';
import { disposeProofKernel } from '../../lib/proof/session.ts';
import { proofIndexPath } from '../../lib/proof/resources.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { transientReceipts } from '../../lib/selfcheck/proof-progress.ts';
import { unpackReport } from '../../lib/selfcheck/report-codec.ts';

const modelId = 'CnLaw.Semantics.Administrative.ExitEntryAndPassport.LegalLiabilityAndDefects.art86BorderOnSiteDecision';
function request(n, conclusion = 'negated') {
  const text = conclusion === 'negated' ? '合成记录，确认机关并非边防检查机关' : '合成记录，确认机关属于边防检查机关';
  const amount = '本次拟处罚款为人民币500元';
  const caseMaterials = Array.from({ length: n }, (_, i) => ({ id: 'm' + i, text: text + '。' + amount + '。' }));
  const claims = caseMaterials.map(({ id }, i) => ({
    id: 'T' + i, modelId, args: [conclusion, 50000], expectedConclusion: conclusion,
    evidence: [text, amount].map((excerpt, argIndex) => ({ argIndex, materialId: id, excerpt })),
  }));
  const args = claims.map(c => ({ op: 'var', id: c.id }));
  return { claims, caseMaterials, logic: n === 1 ? args[0] : { op: 'or', args }, conclusion };
}

const deps = await getNodeRuntimeDeps('wasm', process.cwd(), { offline: true });
const real = nodeProofHost(resolveNodeResourceSource(process.cwd(), { offline: true }));
const available = { skip: !fs.existsSync('public/' + proofIndexPath) && 'Run build:proof for kernel cases' };
const receipts = transientReceipts();

async function run(req, options, dependenceBudget) {
  const events = [];
  const r = await runSelfCheck(req, { ...deps, dependenceBudget, dependenceProof: {
    receipts, host: async () => real, ...options,
    progress(event, skip) {
      events.push(event);
      options?.progress?.(event, skip);
    },
  } });
  assert.equal(r.overall, 'pass');
  const b = r.keyFacts.dependence.proofBatch;
  assert.equal(b.attempted, events.filter(e => e.phase === 'checking').length);
  assert.equal(b.attempted, b.items.filter(t => t.attempted).length);
  assert.equal(b.reused, b.items.filter(t => t.reused).length);
  for (const [status, count] of Object.entries(b.counts)) {
    assert.equal(b.items.filter(t => t.status === status).length, count);
  }
  return { r, b, checks: r.keyFacts.dependence.checks };
}

test('有限域穷尽及联合反例不调用证明，资源异常不影响主结论', async () => {
  let loads = 0;
  const host = async () => { loads++; throw new Error('private host failure'); };
  const req = priceRequest();
  const zero = await run(req, { host });
  assert.equal(loads, 0);
  assert.equal(zero.b.items.length, 0);
  assert.deepEqual(zero.checks.map(x => x.status), ['exhausted', 'exhausted', 'counterexample']);
  assert.deepEqual(zero.checks[2].counterexample.values, [false, false]);
  const { b } = await run(request(1), { host });
  assert.equal(b.attempted, 0);
  assert.equal(b.counts.fault, 1);
  assert.match(b.items[0].reason, /准备失败/);
  assert.doesNotMatch(b.items[0].reason, /private/);
});

test('首批只算真正启动的命题，续跑只检查剩余项，联合结论必须独立证明', available, async () => {
  const full = await run(request(31));
  assert.equal(full.b.counts.proved, 32);
  assert.equal(full.b.items.at(-1).kind, 'joint');
  const req = request(32);
  const { r, b, checks } = await run(req);
  assert.equal(b.attempted, 32);
  assert.equal(b.counts.proved, 32);
  assert.equal(checks.at(-1).status, 'pending');
  assert.equal(checks.at(-1).varying.length, 32);
  assert.ok(b.continuation);
  const resume = b.continuation;
  const continued = await run(req, { resume, mode: 'all' });
  const all = await run(req, { mode: 'all' });
  assert.equal(all.b.attempted, 33);
  assert.equal(continued.b.attempted, 1);
  assert.equal(continued.b.reused, 32);
  assert.equal(continued.b.items.at(-1).status, 'proved');
  assert.deepEqual(continued.checks, all.checks);
  assert.equal(r.reportHash, all.r.reportHash);
  const changed = structuredClone(req);
  changed.caseMaterials[0].text += '补充合成材料。';
  for (const result of [await run(changed, { resume }), await run(req, { resume: resume + 'x' }),
    await run(req, { resume, host: async () => ({ ...real, pins: { [proofIndexPath]: '0'.repeat(64) } }) })]) {
    assert.equal(result.b.status, 'invalid-resume');
    assert.equal(result.b.reused + result.b.attempted, 0);
    assert.equal(result.b.counts.proved, 0);
  }
  const unproved = await run(request(1, 'established'));
  assert.equal(unproved.b.attempted, 1);
  assert.equal(unproved.b.counts.unproved, 1);
  // Two values suffice for the first single. Lean handles the other
  // single, while the joint goal has an actual counterexample (above).
  const pair = await run(priceRequest(), {}, 2);
  assert.deepEqual(pair.checks.map(x => x.status), ['exhausted', 'proved', 'unproved']);
  assert.equal(pair.b.items.at(-1).kind, 'joint');
  for (const n of [65, 257]) {
    const input = request(n);
    const ordinary = await runSelfCheck(input, deps);
    assert.equal(ordinary.keyFacts.dependence.groups.length, Math.min(n, 256));
    const first = await run(input);
    assert.equal(first.b.attempted, 32);
    const resumed = await run(input, { mode: 'all', resume: first.b.continuation });
    const complete = await run(input, { mode: 'all' });
    assert.equal(complete.b.status, 'complete');
    assert.equal(complete.b.attempted, n + 1);
    assert.equal(resumed.b.attempted, n + 1 - 32);
    assert.equal(resumed.b.reused, 32);
    assert.equal(complete.b.items.at(-1).status, 'proved');
    assert.equal(complete.checks.at(-1).proof.goal.domains.length, n);
    assert.deepEqual(complete.checks, resumed.checks);
    assert.deepEqual(complete.r.keyFacts.joint, ordinary.keyFacts.joint);
    assert.equal(ordinary.reportHash, complete.r.reportHash);
  }
  const mixed = await run(request(65, 'established'), { mode: 'all' });
  assert.equal(mixed.b.counts.unproved, 1);
  assert.equal(mixed.checks.at(-1).varying.length, 64);
  const failed = mixed.checks.find(row => row.status === 'unproved');
  assert.ok(!mixed.checks.at(-1).varying.includes(failed.varying[0]));
});

test('停止已开始的命题保留其他结果，跳过准备阶段不计入次数', available, async () => {
  const req = request(3);
  const controller = new AbortController();
  const { b, r } = await run(req, { signal: controller.signal, progress(e) {
    if (e.phase === 'checking' && e.attempted === 2) controller.abort();
  } });
  assert.equal(b.status, 'stopped');
  assert.equal(b.attempted, 2);
  assert.deepEqual(b.items.map(x => x.status), ['proved', 'stopped', 'pending']);
  const resumed = await run(req, { mode: 'all', resume: b.continuation });
  assert.equal(resumed.r.reportHash, r.reportHash);
  assert.equal(resumed.b.reused, 1);
  assert.equal(resumed.b.attempted, 3);
  const skip = await run(req, { progress(e, next) { if (e.phase === 'preparing' && !e.completed) next(); } });
  assert.equal(skip.b.items[0].status, 'skipped');
  assert.equal(skip.b.items[0].attempted, false);
  assert.equal(skip.b.counts.proved, 3);
  disposeProofKernel(real);
});

function priceRequest() {
  const req = request(1, 'established');
  const c = req.claims[0];
  c.modelId = 'CnLaw.Semantics.PriceConduct.interventionTrigger';
  c.args = [true, true];
  const excerpt = '合成价格记录显示价格已显著上涨，且仍有可能显著上涨。';
  for (const v of c.evidence) v.excerpt = excerpt;
  req.caseMaterials[0].text = excerpt;
  return req;
}

function cliCase(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-resume-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function save(name, value) {
    const file = path.join(root, name + '.json');
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  }
  function cli(args, status = 0) {
    const res = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'cli/sizhi.mjs', ...args], {
      env: { ...process.env, SIZHI_CONFIG_DIR: root, SIZHI_OFFLINE: '1' }, encoding: 'utf8', maxBuffer: 32 << 20, timeout: 90_000,
    });
    assert.equal(res.error, undefined);
    assert.equal(res.status, status, 'CLI exit ' + res.status);
    return JSON.parse(status === 2 ? res.stderr : res.stdout);
  }
  const input = save('input', request(33));
  return { root, save, cli, input };
}

test('CLI 从去重文件无损导出完整报告，可复用首批 32 个证明并完成剩余 2 个', available, t => {
  const { save, cli, input } = cliCase(t);
  const packed = cli(['selfcheck', input, '--prove-dependence', '--deduplicate']);
  const file = save('original', packed);
  const original = unpackReport(packed);
  const first = original.keyFacts.dependence.proofBatch;
  assert.equal(first.attempted, 32);
  assert.equal(first.items.length, 34);
  assert.ok(first.continuation);
  const show = (...args) => cli(['report', 'show', '--file', file, ...args]);
  const full = show('--full');
  assert.ok(full.keyFacts.dependence.proofBatch.continuation === first.continuation, '完整导出须保留凭据');
  assert.ok(isDeepStrictEqual(full, original), '还原结果须与原报告完全相同');
  assert.equal(fs.readFileSync(file, 'utf8') === JSON.stringify(packed), true);
  const summary = show('--summary');
  const page = show('--status', 'proved', '--limit', '1');
  for (const view of [summary, page, show('--item', page.items[0].id)]) {
    assert.equal('reportId' in view, false);
    assert.equal(view.nextCall, null);
  }
  assert.ok(summary.proofBatch.continuation === first.continuation);
  for (const source of [save('exported', full), file, save('file-summary', summary)]) {
    const result = cli(['selfcheck', input, '--resume-dependence', source]);
    const batch = result.keyFacts.dependence.proofBatch;
    assert.equal(result.reportHash, original.reportHash);
    assert.equal(batch.reused, 32);
    assert.equal(batch.attempted, 2);
    assert.equal(batch.counts.proved, 34);
  }
  const invalid = save('invalid', { ...packed, digest: '0'.repeat(64), proofBatch: summary.proofBatch });
  cli(['selfcheck', input, '--resume-dependence', invalid], 2);
});

test('CLI 仅凭已导出摘要及原输入续跑，拒绝错版本和无效凭据，不信任摘要计数', available, t => {
  const { root, save, cli, input } = cliCase(t);
  const first = cli(['selfcheck', input, '--prove-dependence', '--summary']);
  assert.equal(first.storage, 'none');
  assert.equal('reportId' in first, false);
  assert.equal(first.proofBatch.attempted, 32);
  assert.ok(first.proofBatch.continuation);
  const resume = (value, source = input, status = 0) =>
    cli(['selfcheck', source, '--resume-dependence', save('summary', value), '--summary'], status);
  const result = resume(first);
  assert.equal(result.reportHash, first.reportHash);
  assert.equal(result.proofBatch.status, 'complete');
  assert.equal(result.proofBatch.reused, 32);
  assert.equal(result.proofBatch.attempted, 2);
  assert.equal(result.proofBatch.counts.proved, 34);
  const batch = first.proofBatch;
  for (const bad of [{ version: 2 }, { format: 'unrelated' }, { view: 'items' }, { upstreamCommit: 'outdated' },
    { proofBatch: null }, { proofBatch: { ...batch, continuation: '' } }, { proofBatch: { ...batch, continuation: 1 } }]) {
    resume({ ...first, ...bad }, input, 2);
  }
  const changed = request(33);
  changed.caseMaterials[0].text += '补充合成材料。';
  const tampered = { ...batch, continuation: batch.continuation + 'x', reused: 999, counts: { proved: 999 } };
  for (const invalid of [resume(first, save('changed', changed)), resume({ ...first, proofBatch: tampered })]) {
    assert.equal(invalid.proofBatch.status, 'invalid-resume');
    assert.equal(invalid.proofBatch.reused + invalid.proofBatch.attempted, 0);
    assert.equal(invalid.proofBatch.counts.proved, 0);
  }
  assert.equal(fs.existsSync(path.join(root, 'reports-v1')), false);
});
