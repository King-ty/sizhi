import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { createSqliteFts5Runtime } from '../../adapters/sqlite-fts5-runtime.ts';
import { ScanSearchEngine } from '../../lib/search/scan-engine.ts';
import { buildSqliteFts5Packs } from '../../scripts/build-search-packs.mjs';

test('两引擎先复核再分页，越过排名前 90 个无效候选，处理单字、空白、子串和版本', async t => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-pages-'));
  t.after(() => fs.rmSync(publicDir, { recursive: true, force: true }));
  const articleRows = Array.from({ length: 142 }, (_, i) => ({
    lawTitle: '样 例法', ref: `ref-${i}`, article: String(i + 1),
    edition: i >= 130 ? '2025-02-01' : '2014-01-01',
    text: `赔偿 ${i < 100 ? '前排' : '车辆'}`,
  }));
  articleRows.at(-1).text += ' 合　同 ABcdefg 明天 放假';
  const modelRows = Array.from({ length: 19 }, (_, i) => ({
    lawTitle: '样例法', modelId: `model-${i}`, text: '赔偿车辆', article: '1', edition: '2014-02-01', canonicalEdition: '2014-01-01',
  }));
  const upstreamCommit = 'fixture';
  await buildSqliteFts5Packs({ publicDir, articleRows, modelRows, upstreamCommit });
  const rt = createSqliteFts5Runtime({ resources: new LocalFsSource(publicDir), expectedUpstreamCommit: upstreamCommit });
  t.after(() => rt.close());
  const scan = new ScanSearchEngine({ articles: articleRows, models: modelRows });
  for (const engine of [scan, rt.engine]) {
    const req = { query: '赔偿 车', lawTitle: '样例法', exactLawTitle: true };
    const head = await engine.search(req);
    assert.equal(head.articleHits.length, 20);
    assert.equal(head.modelHits.length, 19);
    assert.equal(head.page.articles.hasMore, true);
    assert.equal(head.page.articles.nextOffset, 20);
    assert.deepEqual(head.page.models, { hasMore: false, nextOffset: null, total: 19 });
    if (engine.kind === 'sqlite-fts5') {
      assert.equal(head.page.articles.lowerBound, 21);
      assert.ok(!('total' in head.page.articles));
      assert.equal(head.stats.exact, false);
      assert.equal(head.stats.scannedRecords, 121 + 19);
    }
    const full = await engine.search({ ...req, exactTotal: true });
    assert.equal(full.stats.exact, true);
    assert.equal(full.page.articles.total, 42);
    assert.deepEqual(full.articleHits, head.articleHits);
    const all = [];
    for (const offset of [0, 14, 28]) {
      const part = await engine.search({ ...req, scope: 'articles', offset, limit: 14 });
      assert.equal(part.page.articles.hasMore, offset < 28);
      assert.ok(!part.page.models);
      all.push(...part.articleHits.map(r => r.ref));
    }
    assert.equal(new Set(all).size, 42);
    assert.deepEqual(all, (await engine.search({ ...req, limit: 100 })).articleHits.map(r => r.ref));
    const edition = await engine.search({ ...req, edition: '2014-01-01', exactTotal: true });
    assert.equal(edition.page.articles.total, 30);
    assert.equal(edition.page.models.total, 19);
    const after = await engine.search({ ...req, offset: 42 });
    assert.deepEqual(after.page.articles, { hasMore: false, nextOffset: null, total: 42 });
    assert.equal(after.articleHits.length, 0);
    for (const query of ['合同', 'BcD', '明天 放假', '约定', '车', '车 A', '合同 赔偿']) {
      const visit = e => e.search({ query, scope: 'articles', limit: 200 });
      const ids = r => r.articleHits.map(h => h.ref).sort();
      assert.deepEqual(ids(await visit(engine)), ids(await visit(scan)), query);
    }
  }
});

test('超过二十个搜索词时，最后一个条件不会被悄悄忽略', async () => {
  const terms = Array.from('甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌');
  const scan = new ScanSearchEngine({ articles: [], models: [
    { modelId: 'one', lawTitle: '例', text: terms.slice(0, 20).join(''), article: '' },
  ] });
  assert.equal((await scan.search({ query: terms.join(' ') })).modelHits.length, 0);
});
