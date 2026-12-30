import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildConstitutionHistory } from '../../scripts/build-constitution-history.ts';
import { articleRecords } from '../../lib/search/article-records.ts';
import { ScanSearchEngine } from '../../lib/search/scan-engine.ts';
import { loadSearchTextPacks } from '../../adapters/search-text-packs.ts';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { createSqliteFts5Runtime } from '../../adapters/sqlite-fts5-runtime.ts';

const hash = s => createHash('sha256').update(s).digest('hex');
const law = { key: 'demo', canonicalTitle: '样例法', edition: '2020' };
const split = (text, extra = {}, l = law) => articleRecords({ file: 'demo.md', sha256: hash(text), text, ...extra }, l);

test('目录、章节、引用、插条及附录有独立边界，歧义材料保留文件级位置', () => {
  const input = '# 目 录\n第一条 甲…1\n第二条 乙…2\n# 正文\n## 第一章 范围\n第一条 甲，参照第二条办理。\n\n## 第二章 标准\n第二条 乙。\n第二条之一 丙。\n附录：\n第一条 其他。';
  const records = split(input);
  assert.deepEqual(records.map(r => [r.article, r.text]), [
    ['1', '第一条 甲，参照第二条办理。'], ['2', '第二条 乙。'], ['2_1', '第二条之一 丙。'], ['', '附录：\n第一条 其他。'],
  ]);
  for (const row of records) assert.equal(row.text, input.slice(row.source.start, row.source.end));
  assert.equal(split('# 第三十七条之一\n正文', { file: '法/第037条之一.md', article: '37' })[0].article, '37_1');
  for (const text of ['援引第三条', '目录\n第一条 仅列标题', '第一条 甲\n第一条 乙', '第二条 甲\n第一条 乙', '第一条 \n']) {
    const result = split(text);
    assert.equal(result.length, 1);
    assert.equal(result[0].article, '');
    assert.equal(result[0].source.level, 'document');
  }
});

test('线索限同法同版，分到空白页时不得把同条命中降为线索', async () => {
  const articles = [...split('第一条 甲\n第二条 乙'), ...split('第一条 丙', {}, { ...law, edition: '2022' })];
  const scan = new ScanSearchEngine({ articles, models: [] });
  const hints = await scan.search({ query: '甲 乙' });
  assert.equal(hints.stats.matchedRecords, 0);
  assert.equal(hints.crossArticleHints.length, 1);
  assert.ok(!(await scan.search({ query: '甲 丙' })).crossArticleHints);
  const books = ['第一条 甲', '第二条 乙'].flatMap((text, i) =>
    split(text, {}, { ...law, key: `book${i}`, lawIds: ['same-law'] }));
  const byLawId = new ScanSearchEngine({ articles: books, models: [] });
  const across = await byLawId.search({ query: '甲 乙' });
  assert.deepEqual(across.crossArticleHints[0].lawKeys, ['book0', 'book1']);
  const both = new ScanSearchEngine({ articles: [...articles, ...split('第三条 甲乙')], models: [] });
  const empty = await both.search({ query: '甲 乙', offset: 1 });
  assert.equal(empty.articleHits.length, 0);
  assert.ok(!empty.crossArticleHints);
});

test('全库每片段都能按摘要和 UTF-16 位置回到上游，双引擎同条与跨条独立', async t => {
  const root = path.resolve(import.meta.dirname, '../..');
  const resources = new LocalFsSource(path.join(root, 'public'));
  const packs = await loadSearchTextPacks({ resources });
  // Replay derived documents from pinned upstream inputs, independently of the generated corpus and index.
  const history = path.join(root, 'third_party/lean-cn-law/corpus/constitution-history');
  const entries = JSON.parse(fs.readFileSync(path.join(history, 'sources.json'), 'utf8'));
  const replay = buildConstitutionHistory(history, entries, '中华人民共和国宪法');
  const rebuilt = new Map(replay.flatMap(law => law.files.filter(f => f.reconstruction).map(f => [f.file, f])));
  assert.equal(rebuilt.size, 5);
  const origins = new Map();
  for (const row of packs.articles) {
    if (!origins.has(row.ref)) {
      const raw = rebuilt.get(row.ref)?.text ?? fs.readFileSync(path.join(root, 'third_party/lean-cn-law', row.ref), 'utf8');
      origins.set(row.ref, { raw, digest: hash(raw), prev: -1 });
    }
    const f = origins.get(row.ref);
    assert.deepEqual(row.source.reconstruction, rebuilt.get(row.ref)?.reconstruction);
    const { level, start, end, sha256 } = row.source;
    assert.ok(start >= f.prev && end > start && end <= f.raw.length, row.ref);
    f.prev = end;
    assert.equal(sha256, f.digest, row.ref);
    assert.equal(level, row.article ? 'article' : 'document');
    assert.equal(row.text, f.raw.slice(start, end), row.ref);
  }
  const stats = (await resources.readJson('model-data/resource-hashes.json')).stats;
  assert.equal(origins.size, stats.corpusFiles);
  assert.equal(packs.articles.length, stats.articleRecords);
  assert.ok(packs.articles.some(r => r.article === '37_1' && r.text.includes('第三十七条之一')));
  const labor = packs.articles.filter(r => r.ref === 'corpus/labor_contract_law.md');
  assert.deepEqual(labor.map(r => r.article), Array.from({ length: 98 }, (_, i) => String(i + 1)));
  const rt = createSqliteFts5Runtime({ resources, expectedUpstreamCommit: packs.upstreamCommit });
  t.after(() => rt.close());
  const expected = { 试用期: ['17', '19', '20', '21', '37', '39', '70', '83'], 竞业限制: ['23', '24', '90'] };
  for (const engine of [new ScanSearchEngine(packs), rt.engine]) {
    const search = query => engine.search({ scope: 'articles', lawTitle: '中华人民共和国劳动合同法', exactLawTitle: true, query });
    for (const [term, articles] of Object.entries(expected)) {
      const { articleHits } = await search(term);
      assert.deepEqual(articleHits.map(r => r.article).sort(), articles);
      for (const hit of articleHits) assert.deepEqual(hit.source, labor[Number(hit.article) - 1].source);
    }
    const multi = await search('试用期 竞业限制');
    assert.equal(multi.stats.matchedRecords, 0);
    assert.deepEqual(multi.articleHits, []);
    assert.deepEqual(multi.crossArticleHints[0].terms, Object.entries(expected).map(([term, articles]) => ({
      term, articles, total: articles.length,
    })));
  }
});
