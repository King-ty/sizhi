import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { reportSources, resolveReportArticle } from '../../lib/collide/report-sources.ts';
import { buildReport, renderMarkdownReport } from '../../lib/collide/report.ts';
import { cancelSummary, runCollisionBatch } from '../../lib/collide/engine.ts';

const { bridge, corpusResolver, upstreamCommit } = await getNodeRuntimeDeps();
const find = async text => bridge.getModelSpec((await bridge.listModels({ text }))[0].id);
const hash = text => createHash('sha256').update(text).digest('hex');
const model = await find('art41NationalEffect');
const summary = cancelSummary(await runCollisionBatch({ vars: [], when: [], unless: [], then: 'negated' },
  { modelId: model.id, bindings: [0, 1].map(argIndex => ({ argIndex, source: 'const', constValue: 'established' })), resultExtract: { kind: 'direct' } },
  bridge, [{}], 'both-opposite'));
async function report(spec, resolver = corpusResolver, commit = upstreamCommit) {
  const sources = reportSources(spec, await resolveReportArticle(spec, resolver, commit));
  const r = buildReport({
    ...spec, modelId: spec.id, modelTitle: spec.lawTitle, modelQuote: spec.quote, upstreamCommit: commit,
    sources, draftSummaryLines: [], mappingTextLines: [], summary,
  });
  const md = renderMarkdownReport(r);
  assert.equal(r.cancelled, true);
  assert.match(md, /已取消，分析未完成/);
  assert.match(md, /完成 1 组/);
  assert.equal(r.sources.modelNote.textSha256, hash(spec.quote));
  assert.ok(md.includes(spec.quote));
  assert.ok(md.includes(hash(spec.quote)));
  assert.ok(md.includes(sources.modelNote.status));
  assert.doesNotMatch(md, /上位法|已逐字核对/);
  return { ...JSON.parse(JSON.stringify(r.sources)), md };
}

test('核实的原文独立保留文件摘要和摘录摘要，原始换行不丢失', async () => {
  const { lockedArticle: article, modelNote, md } = await report(model);
  assert.equal(article.status, 'verified');
  assert.equal(article.article, '41');
  assert.equal(article.fileSha256, model.quoteFileSha256);
  assert.equal(article.textSha256, hash(article.text));
  assert.ok(article.text.startsWith('第四十一条'));
  assert.ok(article.text.endsWith('\n'));
  assert.ok(md.includes(article.fileSha256));
  assert.ok(md.includes(article.textSha256));
  assert.equal(modelNote.kind, 'quotation');
});

test('shortPeriods 的列表说明不代替第八十五条全文', async () => {
  const { lockedArticle, modelNote, md } = await report(await find('shortPeriods'));
  assert.equal(lockedArticle.status, 'verified');
  assert.equal(modelNote.kind, 'description');
  assert.match(lockedArticle.text, /工作日，不含法定节假日/);
  assert.match(md, /## 模型说明/);
});

test('旧版第 21 条和异版第 23 条分开，其他条文不会填入声明字段', async () => {
  const { lockedArticle, modelNote, declaration, md } = await report(await find('oldArt21Topic'));
  assert.equal(lockedArticle.status, 'unavailable');
  assert.equal(declaration.edition, '2013-01-01');
  assert.equal(declaration.article, '21');
  assert.match(modelNote.status, /2025-06-27 第 23 条/);
  assert.match(md, /第023条\.md/);
});

test('缺失、语料版本不符、文件篡改和读包异常均降级为可导出的未核实状态', async () => {
  for (const [resolver, commit] of [
    [corpusResolver, 'other'],
    [{ ...corpusResolver, loadPackFiles: async () => [] }],
    [{ ...corpusResolver, loadPackFiles: async name => (await corpusResolver.loadPackFiles(name)).map(f => ({ ...f, text: f.text + '改' })) }],
    [{ ...corpusResolver, loadPackFiles: async () => { throw Error('internal-detail'); } }],
  ]) {
    const { lockedArticle, md } = await report(model, resolver, commit);
    assert.equal(lockedArticle.status, 'unavailable');
    assert.ok(md.includes(lockedArticle.reason));
    assert.doesNotMatch(md, /internal-detail/);
  }
});

test('重建稿与无条号原文可独立复核，导出明确说明版本来源', async () => {
  const list = await bridge.listModels({ includeUnsupported: true });
  for (const kind of ['reconstructed', 'amendment', 'preamble', 'unnumbered', 'attachment']) {
    const spec = await bridge.getModelSpec(list.find(m => m.primarySource?.kind === kind).id);
    const { lockedArticle, md } = await report(spec);
    assert.equal(lockedArticle.status, 'verified');
    assert.equal(lockedArticle.primarySource.kind, kind);
    assert.equal(lockedArticle.textSha256, hash(lockedArticle.text));
    if (kind === 'reconstructed') {
      assert.match(md, /尚未与独立整合本核对/);
      for (const part of [lockedArticle.reconstruction.base, ...lockedArticle.reconstruction.amendments]) {
        assert.ok(md.includes(part.sha256));
      }
    }
    if (kind === 'preamble') assert.ok(md.includes('序言第 ' + spec.paragraph + ' 段'));
  }
});
