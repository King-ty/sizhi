import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck, validateSelfCheckRequest } from '../../lib/selfcheck/engine.ts';
import { checkLegalSources } from '../../lib/selfcheck/sources.ts';
import { declaredArticle } from '../../lib/verify/model-source.ts';
import { runQuoteChecks } from '../../lib/verify/quote-check.ts';

const deps = await getNodeRuntimeDeps();
const req = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
const spec = await deps.bridge.getModelSpec(req.claims[0].modelId);
const sourceChecks = async (models, quotes, runtime = deps) =>
  checkLegalSources({ ...req, quotes }, new Map(models.map(m => [m.id, m])), runtime);
const read = async name => deps.bridge.getModelSpec((await deps.bridge.listModels({ text: name }))[0].id);

test('正式自证允许省略和空数组。自动主条与手交主条分列，哈希可复现', async () => {
  const { quotes, ...rest } = req;
  const a = await runSelfCheck(rest, deps);
  const b = await runSelfCheck({ ...rest, quotes: [] }, deps);
  assert.equal(a.overall, 'pass');
  assert.equal(a.reportHash, b.reportHash);
  const auto = a.checks.find(c => c.origin === 'automatic');
  assert.deepEqual(auto.modelIds, [spec.id]);
  assert.equal(auto.actual.matchedArticle, '42');
  assert.match(auto.actual.text, /二十日/);
  assert.equal(auto.actual.matchedSha256, spec.quoteFileSha256);
  const c = await runSelfCheck(req, deps);
  assert.equal(c.overall, 'pass');
  assert.deepEqual(c.checks.filter(i => i.origin).map(i => i.origin), ['automatic', 'submitted']);
  assert.notEqual(c.reportHash, b.reportHash);
  assert.throws(() => validateSelfCheckRequest({ ...req, quotes: null }), /quotes/);
  assert.equal(quotes[0].article, '42');
});

test('有自动主条时额外真实引文单独保留，伪造补充仍打回。相同条款只读取一次', async () => {
  const next = await declaredArticle({ ...spec, article: '43' }, deps.corpusResolver);
  const related = { lawTitle: spec.lawTitle, article: '43', text: next.file.text.slice(next.section.start, next.section.end) };
  let loads = 0;
  const runtime = { ...deps, corpusResolver: { ...deps.corpusResolver, loadPackFiles(pack) {
    loads++;
    return deps.corpusResolver.loadPackFiles(pack);
  } } };
  const sameArticle = { ...spec, id: 'sameArticle' };
  const checks = await sourceChecks([spec, sameArticle], [...req.quotes, related], runtime);
  assert.equal(loads, 1);
  assert.equal(checks.length, 3);
  assert.deepEqual(checks[0].modelIds, [spec.id, sameArticle.id]);
  assert.deepEqual(checks[2].modelIds, []);
  assert.ok(checks.every(c => c.ok));
  const forged = await runSelfCheck({ ...req, quotes: [related, { ...related, text: '这里是完全捏造的补充原文。' }] }, deps);
  assert.equal(forged.overall, 'rejected');
  assert.equal(forged.checks.filter(c => !c.ok)[0].quoteIndex, 1);
});

test('不相干的真引文仅作补充，不能代替另一模型缺失的主条。旧版不借用另一版', async () => {
  const old = await read('oldArt21Topic');
  const unrelated = { lawTitle: old.lawTitle, article: '23', edition: '2025-06-27', text: old.quote };
  const mixed = await sourceChecks([spec, old], [unrelated]);
  assert.deepEqual(mixed.map(c => [c.origin, c.ok, c.modelIds]), [
    ['automatic', true, [spec.id]], ['submitted', true, []], ['required', false, [old.id]],
  ]);
  const only = await runSelfCheck({ ...req, quotes: [unrelated] }, deps);
  assert.equal(only.overall, 'pass');
  assert.equal(only.checks.find(c => c.origin === 'automatic').actual.matchedArticle, '42');
  assert.deepEqual(only.checks.find(c => c.origin === 'submitted').modelIds, []);
  const missing = { ...spec, edition: '' };
  assert.equal((await sourceChecks([missing], [unrelated])).at(-1).ok, false);
  // An authentic quotation cannot establish which edition an undated model requires.
  const stillMissing = await sourceChecks([missing], [{ ...req.quotes[0], edition: spec.edition }]);
  assert.deepEqual(stillMissing.map(c => [c.origin, c.ok, c.modelIds]), [
    ['submitted', true, []], ['required', false, [spec.id]],
  ]);
  assert.equal(stillMissing.at(-1).actual.primarySource.kind, 'unknown-edition');
});

test('整合本按原版次精确定位，修正案不补成整合本。民法典分编仍按整部法律和精确条号检查', async () => {
  const constitution = await read('judicialAuthorityBinding');
  const [check] = await sourceChecks([constitution], []);
  assert.equal(check.actual.matchedArticle, '101');
  assert.equal(check.actual.matchedEdition, '2018-03-11');
  assert.match(check.actual.text, /本级监察委员会主任/);
  assert.equal((await sourceChecks([{ ...constitution, edition: '1993-03-29' }], []))[0].ok, false);
  const civil = { ...spec, lawTitle: '中华人民共和国民法典', lawId: 'cn_03_001', article: '825',
    edition: '2020-05-28', sourceStatus: 'unverified' };
  const [book] = await sourceChecks([civil], []);
  assert.equal(book.actual.matchedArticle, '825');
  assert.match(book.actual.matchedFile, /civil_code_contracts/);
  const { items } = await runQuoteChecks([{ lawTitle: '民法典', article: '825',
    text: '因托运人申报不实或者遗漏重要情况，造成承运人损失的，托运人应当承担赔偿责任。' }], deps);
  assert.equal(items[0].status, 'pass');
  assert.equal(items[0].matchedSha256, book.actual.matchedSha256);
});

test('实际缺包、缺页、版本或内容不符是执行错误，提交真实引文也不能绕过', async () => {
  const resolver = deps.corpusResolver;
  for (const corpusResolver of [
    undefined,
    { ...resolver, registry: { ...resolver.registry, upstreamCommit: 'other' } },
    { ...resolver, loadPackFiles: async () => [] },
    { ...resolver, loadPackFiles: async pack => (await resolver.loadPackFiles(pack)).map(f =>
      f.article === '42' ? { ...f, text: '被改动的原文' } : f) },
  ]) {
    await assert.rejects(runSelfCheck(req, { ...deps, corpusResolver }),
      e => e.stage === 'quotes' && e.toJSON().kind === 'execution_error' && !('overall' in e.toJSON()));
  }
});
