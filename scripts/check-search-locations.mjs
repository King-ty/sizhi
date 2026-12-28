#!/usr/bin/env node
// Exhaustive developer check over the locked local corpus. No downloads, private fixtures or answers.
import assert from 'node:assert/strict';
import path from 'node:path';
import { LocalFsSource } from '../adapters/node-resource-sources.ts';
import { loadSearchTextPacks } from '../adapters/search-text-packs.ts';
import { createSqliteFts5Runtime } from '../adapters/sqlite-fts5-runtime.ts';
import { ScanSearchEngine } from '../lib/search/scan-engine.ts';
import { formatArticleDisplay } from '../lib/graph/types.ts';
import { parseArticleNumber } from '../lib/verify/citation.ts';

const resources = new LocalFsSource(path.resolve(import.meta.dirname, '../public'));
const data = await loadSearchTextPacks({ resources });
const cases = new Map();
let documents = 0;
for (const row of data.articles) {
  if (!row.article) { documents++; continue; }
  const query = `《${row.lawTitle}》${formatArticleDisplay(row.article)}`;
  if (!cases.has(query)) cases.set(query, []);
  cases.get(query).push(row);
}
const penalty = data.models.filter(r => r.lawTitle === '中华人民共和国行政处罚法');
const byArticle = new Set(penalty.map(m => m.article));
const sqlite = createSqliteFts5Runtime({ resources, expectedUpstreamCommit: data.upstreamCommit });
try {
  for (const engine of [new ScanSearchEngine(data), sqlite.engine]) {
    const start = performance.now();
    let ambiguous = 0, located = 0, missing = 0;
    const mismatches = [];
    for (const [query, expected] of cases) {
      const r = await engine.search({ query, scope: 'articles', limit: 200 });
      if (r.location?.status === 'choose-law') { ambiguous++; continue; }
      for (const row of expected) {
        if (r.articleHits.some(h => h.ref === row.ref && h.source?.start === row.source.start && h.source?.sha256 === row.source.sha256
          && parseArticleNumber(h.article) === parseArticleNumber(row.article))) located++;
        else {
          missing++;
          if (mismatches.length < 5) mismatches.push([query, row.ref]);
        }
      }
    }
    const found = new Set();
    for (const article of byArticle) {
      const r = await engine.search({ query: `行政处罚法 第${article}条`, limit: 200 });
      assert.ok(r.articleHits.length);
      for (const m of r.modelHits) { assert.equal(m.article, article); found.add(m.modelId); }
    }
    console.log(engine.kind, { queries: cases.size, located, documents, ambiguous, missing, penaltyArticles: byArticle.size,
      penaltyModels: found.size, elapsedMs: Math.round(performance.now() - start) });
    assert.equal(missing, 0, JSON.stringify(mismatches));
    assert.deepEqual(found, new Set(penalty.map(m => m.modelId)));
  }
} finally { await sqlite.close(); }
