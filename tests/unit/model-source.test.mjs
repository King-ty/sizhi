import assert from 'node:assert/strict';
import test from 'node:test';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { buildModelReviewMarkdown, computeModelReviewHash } from '../../lib/selfcheck/review-export.ts';
import { declaredArticle, locateModelSource, sourceDescription } from '../../lib/verify/model-source.ts';
import { runQuoteChecks } from '../../lib/verify/quote-check.ts';

const deps = await getNodeRuntimeDeps();
const [summary] = await deps.bridge.listModels({ text: 'oldArt21Topic' });
const old = await deps.bridge.getModelSpec(summary.id);

test('旧版第 21 条引文逐字命中另一版第 23 条，列表、规格、审阅单与提交核验区分两处', async () => {
  assert.equal(summary.article, '21');
  assert.equal(summary.edition, '2013-01-01');
  assert.equal(summary.quoteVerbatim, true);
  assert.equal(summary.sourceStatus, 'different-source');
  assert.equal(summary.quoteLocation.article, '23');
  assert.equal(summary.quoteLocation.edition, '2025-06-27');
  assert.deepEqual(summary.quoteLocation, old.quoteLocation);
  assert.match(old.quoteSourceFile, /第023条\.md$/);
  assert.match(old.quoteFileSha256, /^[a-f0-9]{64}$/);
  assert.equal(await declaredArticle(old, deps.corpusResolver), undefined);
  const { lawTitle, article, edition, quote: text } = old;
  const [bad, good] = (await runQuoteChecks([
    { lawTitle, article, edition, text }, { lawTitle, article: '23', edition: '2025-06-27', text },
  ], deps)).items;
  assert.equal(bad.status, 'fail');
  assert.equal(bad.matchedArticle, '23');
  assert.equal(good.status, 'pass');
  assert.equal(good.matchedSha256, old.quoteFileSha256);
  const input = { ...old, modelId: old.id, params: [], runStatus: 'not-run' };
  const textMd = buildModelReviewMarkdown(input);
  for (const marker of ['2013-01-01', '2025-06-27', '第 23 条', '该版该条原文尚未核实', old.quoteFileSha256]) {
    assert.ok(textMd.includes(marker), marker);
  }
  assert.notEqual(computeModelReviewHash(input), computeModelReviewHash({ ...input, sourceStatus: 'verified' }));
});

test('实际同条、来源日期别名、错误哈希、正文引用、无出处旧包不混淆', async () => {
  const current = { ...old, article: '23', edition: '2026-01-01' };
  const source = await declaredArticle(current, deps.corpusResolver);
  assert.equal(source.section.article, '23');
  assert.equal(locateModelSource(current, source).sourceStatus, 'verified');
  assert.equal(locateModelSource({ ...current, quoteFileSha256: 'f'.repeat(64) }, source).sourceStatus, 'unverified');
  assert.equal(locateModelSource({ ...current, quote: '没有这样的原文' }, source).sourceStatus, 'unverified');
  assert.equal(await declaredArticle({ ...current, lawTitle: '行政处罚法' }, deps.corpusResolver), undefined);
  assert.match(sourceDescription({ quoteVerbatim: true }), /尚未核实/);
  const file = { ...source.file, file: 'law.md', text: '第一条 依照第二条。\n第二条 另一规定。' };
  const m = { ...current, quote: '依照第二条。', quoteSourceFile: file.file, article: '2' };
  assert.equal(locateModelSource(m, { ...source, file }).quoteLocation.article, '1');
  assert.equal(locateModelSource({ ...m, quote: '第二条。第二条' }, { ...source, file }).sourceStatus, 'unverified');
});
