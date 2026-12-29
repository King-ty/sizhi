#!/usr/bin/env node
/** Rebuild the historical one-record-per-file control only in a private scratch directory. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { buildSqliteFts5Packs } from './build-search-packs.mjs';
import { LocalFsSource } from '../adapters/node-resource-sources.ts';
import { createSqliteFts5Runtime } from '../adapters/sqlite-fts5-runtime.ts';
import { ScanSearchEngine } from '../lib/search/scan-engine.ts';
import { loadSearchTextPacks } from '../adapters/search-text-packs.ts';

/** @typedef {import('../lib/search/types.ts').ArticleTextRecord} ArticleRecord */
const root = path.resolve(import.meta.dirname, '../public');
const source = new LocalFsSource(root);
/** @type {import('../lib/verify/citation.ts').CorpusRegistry} */
const registry = JSON.parse(fs.readFileSync(path.join(root, 'model-data/corpus-registry.json'), 'utf8'));
assert.equal(registry.format, 'sizhi-corpus-registry');
const data = await loadSearchTextPacks({ resources: source });
/** @type {Map<string, ArticleRecord>} */
const rows = new Map();
for (const law of registry.laws) {
  /** @type {import('../lib/verify/citation.ts').CorpusPack} */
  const pack = JSON.parse(fs.readFileSync(path.join(root, 'model-data', law.pack), 'utf8'));
  assert.equal(pack.format, 'sizhi-corpus-pack');
  assert.equal(pack.key, law.key);
  for (const f of pack.files) {
    if (!rows.has(f.file)) rows.set(f.file, { ref: f.file, text: f.text, article: f.article ?? '', lawTitle: law.canonicalTitle, edition: law.edition ?? '' });
  }
}
/** @type {ArticleRecord[]} */
const historical = process.argv[2]
  ? JSON.parse(gunzipSync(fs.readFileSync(process.argv[2])).toString('utf8')).records
  : [...rows.values()];
assert.equal(historical.length, rows.size);
for (const record of historical) {
  assert.equal(rows.get(record.ref)?.text, record.text);
  assert.equal(rows.get(record.ref)?.lawTitle, record.lawTitle);
}

/**
 * @param {ArticleRecord[]} articles
 * @param {LocalFsSource} resources
 * @param {Record<string,number>} expected
 */
async function check(articles, resources, expected) {
  const scan = new ScanSearchEngine({ articles, models: [] });
  const sqlite = createSqliteFts5Runtime({ resources, expectedUpstreamCommit: data.upstreamCommit });
  try {
    for (const [query, count] of Object.entries(expected)) {
      /** @type {import('../lib/search/types.ts').SearchRequest} */
      const req = { query, scope: 'articles', limit: 200, exactTotal: true };
      const baseline = await scan.search(req);
      const result = await sqlite.engine.search(req);
      /** @param {import('../lib/search/types.ts').ArticleHit} h */
      const key = h => JSON.stringify([h.ref, h.source?.start]);
      assert.ok(baseline.page.articles && result.page.articles);
      assert.equal(baseline.page.articles.total, count);
      assert.equal(result.page.articles.total, count);
      assert.deepEqual(result.articleHits.map(key).sort(), baseline.articleHits.map(key).sort());
      const paged = [];
      /** @type {number | null} */
      let offset = 0;
      while (offset !== null) {
        const page = await sqlite.engine.search({ query, scope: 'articles', limit: 6, offset });
        assert.ok(page.page.articles);
        assert.equal(page.page.articles.hasMore, offset + 6 < count);
        paged.push(...page.articleHits.map(key));
        const next = page.page.articles.nextOffset;
        if (next !== null) assert.ok(next > offset && next <= count);
        offset = next;
      }
      assert.deepEqual(paged, result.articleHits.map(key));
      console.log(`${articles.length} 输入 · ${query} · 两引擎均 ${count} 条 · 分页与完整结果逐条一致`);
    }
  } finally { await sqlite.close(); }
}

const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-page-control-'));
try {
  await buildSqliteFts5Packs({ publicDir, articleRows: historical, modelRows: data.models.slice(0, 1), upstreamCommit: data.upstreamCommit });
  await check(historical, new LocalFsSource(publicDir), { '赔偿 车': 22, '罚款 酒': 10 });
  await check(data.articles, source, { '赔偿 车': 50, '罚款 酒': 7 });
} finally { fs.rmSync(publicDir, { recursive: true, force: true }); }
