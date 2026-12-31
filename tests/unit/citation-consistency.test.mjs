import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { articleFromPath, articleSections, parseArticleNumber, parseCitationText } from '../../lib/verify/citation.ts';
import { sameSourceEdition, sourceEdition } from '../../lib/verify/edition.ts';
import { runQuoteChecks } from '../../lib/verify/quote-check.ts';

const deps = await getNodeRuntimeDeps();
const request = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
const quote = request.quotes[0];
const check = async q => (await runQuoteChecks([q], deps)).items[0];

test('中文引用不能被结构化字段覆盖，分别指出冲突与真实原文位置', async () => {
  for (const [patch, field] of [
    [{ citation: '《行政许可法》第四十三条' }, 'citation.article'],
    [{ article: '43' }, 'article'],
    [{ citation: '《行政处罚法》第四十二条' }, 'citation.lawTitle'],
    [{ lawTitle: '劳动合同法' }, 'lawTitle'],
    [{ lawId: 'cn_08_001' }, 'lawId'],
    [{ lawId: 'missing' }, 'lawId'],
    [{ citation: '《行政许可法》第42条第二款', paragraph: '1' }, 'citation.paragraph'],
    [{ paragraph: '2' }, 'paragraph'],
    [{ edition: '2000-01-01' }, 'edition'],
    [{ citation: '《行政许可法》（2000年1月1日）第42条' }, 'citation.edition'],
  ]) {
    const submitted = { ...quote, ...patch };
    const r = await check(submitted);
    assert.equal(r.status, 'fail', field);
    assert.ok(r.conflicts.some(c => c.field === field), field);
    assert.equal(r.matchedArticle, '42');
    assert.equal(r.matchedLawTitle, quote.lawTitle);
    assert.equal(r.matchedSha256.length, 64);
    assert.ok(r.message.includes(field));
    const report = await runSelfCheck({ ...request, quotes: [submitted] }, deps);
    assert.equal(report.overall, 'rejected');
    assert.ok(report.checks.some(c => !c.ok && c.code === 'quote-verbatim' && c.help.includes(field)));
  }
  assert.equal((await check({ ...quote, citation: '《行政许可法》第四十二条第一款', paragraph: '1', lawId: 'cn_04_043' })).status, 'pass');
  for (const patch of [{ article: '42xyz' }, { paragraph: '零' }, { citation: '《行政许可法》第42条、第43条' }, { citation: '无法识别' }]) {
    assert.equal((await check({ ...quote, ...patch })).status, 'fail');
  }
});

test('正文提到其他条款时仍按实际位置判断，单文件多条、跨条和同条不同款分开核对', async () => {
  const reference = { text: '依照本法第二十六条的规定，行政许可采取统一办理或者联合办理', lawTitle: '行政许可法' };
  assert.equal((await check({ ...reference, article: '42', paragraph: '2' })).status, 'pass');
  const wrong = await check({ ...reference, article: '26' });
  assert.equal(wrong.reason, 'article-mismatch');
  assert.equal(wrong.matchedArticle, '42');
  const single = { text: '建立劳动关系，应当订立书面劳动合同。', citation: '《劳动合同法》第十条第一款' };
  assert.equal((await check(single)).status, 'pass');
  assert.equal((await check({ ...single, article: '11' })).reason, 'article-mismatch');
  assert.equal((await check({ ...single, paragraph: '3' })).reason, 'paragraph-mismatch');
  const text = '附录\n第一条 片段相同。\n第二条 片段相同。\n第三条 后续。';
  const file = { file: 'statute.md', text, sha256: 'e'.repeat(64) };
  const law = { key: 'test', titles: ['测试法'], canonicalTitle: '测试法', lawIds: ['test'], pack: 'one' };
  const mock = { ...deps, corpusResolver: { registry: { laws: [law] }, loadPackFiles: async () => [file] } };
  const quotes = ['片段相同。', '片段相同。第三条 后续。'].map(text => ({ lawId: 'test', article: '2', text }));
  const { items } = await runQuoteChecks(quotes, mock);
  assert.equal(items[0].matchedArticle, '2');
  assert.equal(items[1].status, 'fail');
});

test('条之一不能降格为主条号，登记表内所有独立条文标题与文件名一致', async () => {
  assert.equal(parseArticleNumber('37_1'), '37之1');
  assert.equal(parseCitationText('《刑法》第三十七条之一第一款').article, '37之1');
  const text = '已满七十五周岁的人故意犯罪的，可以从轻或者减轻处罚';
  assert.equal((await check({ text, citation: '《刑法》第十七条之一' })).status, 'pass');
  assert.equal((await check({ text, citation: '《刑法》第十七条' })).reason, 'article-mismatch');
  let labeled = 0, suffixes = 0;
  for (const law of deps.corpusResolver.registry.laws) {
    const files = JSON.parse(fs.readFileSync('public/model-data/' + law.pack, 'utf8')).files;
    for (const file of files) {
      const article = articleFromPath(file.file);
      if (!article) continue;
      labeled++;
      if (article.includes('之')) suffixes++;
      assert.equal(articleSections(file.text)[0].article, article, file.file);
    }
  }
  assert.ok(labeled > 20000 && suffixes > 0);
});

test('日期别名限定在相同法律、精确条号、文件与摘要内，历史异版仍失败', async () => {
  for (const [lawTitle, article, text, edition, effective] of [
    ['反家庭暴力法', '15', '公安机关接到家庭暴力报案后应当及时出警', '2015-12-27', '2016-03-01'],
    ['治安管理处罚法', '21', '违反治安管理行为人自愿向公安机关如实陈述自己的违法行为', '2025-06-27', '2026-01-01'],
  ]) {
    const result = await check({ lawTitle, article, text, edition: effective, citation: `《${lawTitle}》（${edition}）第${article}条` });
    assert.equal(result.status, 'pass');
    assert.equal(result.matchedEdition, edition);
    assert.deepEqual(result.editionDates, [edition, effective]);
    assert.equal((await check({ lawTitle, article, text, edition: '2013-01-01' })).reason, 'edition-mismatch');
    assert.equal((await check({ lawTitle, article: '16', text, edition: effective })).reason, 'article-mismatch');
    const law = { key: result.matchedLawId, edition, effective };
    const file = { file: result.matchedFile, sha256: result.matchedSha256 };
    const source = sourceEdition(law, file, article);
    assert.ok(sameSourceEdition(source, sourceEdition(law, file, article)));
    for (const patch of [{ sha256: 'changed' }, { path: 'other' }, { article: article + '之1' }, { lawKey: 'other' }]) {
      assert.equal(sameSourceEdition(source, { ...source, ...patch }), false);
    }
  }
});
