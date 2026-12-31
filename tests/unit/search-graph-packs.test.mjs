import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { loadSearchTextPacks } from '../../adapters/search-text-packs.ts';
import { createSqliteFts5Runtime } from '../../adapters/sqlite-fts5-runtime.ts';
import { ScanSearchEngine } from '../../lib/search/scan-engine.ts';
import { createShardedLawGraphEngine } from '../../lib/graph/law-graph.ts';
import { checkGraphGaps } from '../../lib/graph/gaps.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SEED_MODEL = 'CnLaw.Semantics.FirstHireDoubleWage.firstHireRule';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('构建产物：原文压缩检索包与图分片齐全、哈希登记一致、真实 scan/sqlite/图查漏查询可用', async () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const resources = new LocalFsSource(PUBLIC_DIR);
  const hashes = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'model-data/resource-hashes.json'), 'utf8')).hashes;

  for (const rel of ['model-data/search-packs/articles-text.json.gz', 'model-data/search-packs/models-text.json.gz', 'model-data/graph-pack-index.json']) {
    assert.ok(fs.existsSync(path.join(PUBLIC_DIR, rel)), `缺少构建产物 ${rel}（请先 npm run build:models）`);
    const expected = hashes[rel];
    assert.ok(expected, `${rel} 必须登记进 resource-hashes.json`);
    assert.equal(sha256(fs.readFileSync(path.join(PUBLIC_DIR, rel))), expected, `${rel} 哈希须与文件字节一致`);
  }

  const textPacks = await loadSearchTextPacks({ resources });
  assert.equal(textPacks.upstreamCommit, cfg.commit);
  assert.ok(textPacks.articles.length > 20000, `法条记录数应 >20000，实得 ${textPacks.articles.length}`);
  assert.ok(textPacks.models.length > 20000, `模型记录数应 >20000，实得 ${textPacks.models.length}`);

  const graphIdx = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'model-data/graph-pack-index.json'), 'utf8'));
  for (const bucketSet of [graphIdx.modelBuckets, graphIdx.articleBuckets]) {
    for (const entry of Object.values(bucketSet)) {
      const p = path.join(PUBLIC_DIR, 'model-data', entry.file);
      assert.ok(fs.existsSync(p), `图分片缺失 ${entry.file}`);
      assert.equal(sha256(fs.readFileSync(p)), entry.sha256, `图分片哈希不符 ${entry.file}`);
    }
  }
  assert.ok(graphIdx.stats.supportingNonEmptyModels > 6000, `supporting 非空模型数应 >6000，实得 ${graphIdx.stats.supportingNonEmptyModels}`);
  assert.ok(graphIdx.stats.modelMainLinks > 0);
  assert.ok(graphIdx.stats.supportingMappedLinks > 0);
  assert.ok(graphIdx.stats.articleCitesEdgeCount > 1500, '修复条:款键与同文件跨条引用后引用边应显著恢复');
  assert.ok(graphIdx.stats.articleCitesCrossLawEdgeCount > 300, '跨法律引用边应明显恢复');
  assert.equal(graphIdx.version, 2);

  const scan = new ScanSearchEngine(textPacks);
  for (const q of ['哺乳', '行政处罚', '不可抗力']) {
    const r = await scan.search({ query: q, limit: 10 });
    assert.ok(r.articleHits.length > 0, `scan 搜「${q}」法条命中应非空`);
  }
  // Verify codec v2 multi-role and 第X条之一 (37_1) integrity on real packs
  const { decodeModelBucket, decodeArticleBucket } = await import('../../lib/graph/codec.ts');
  const { formatArticleDisplay } = await import('../../lib/graph/types.ts');
  assert.equal(formatArticleDisplay('0'), '非条文化正文');
  assert.equal(formatArticleDisplay('37_1'), '第37条之一');
  let mergedRoles = 0;
  let found37_1Node = false;
  for (const [k, entry] of Object.entries(graphIdx.modelBuckets)) {
    void k;
    const buf = fs.readFileSync(path.join(PUBLIC_DIR, 'model-data', entry.file));
    for (const it of decodeModelBucket(buf)) {
      for (const link of it.links) mergedRoles += Math.max(0, link.roles.length - 1);
    }
  }
  for (const entry of Object.values(graphIdx.articleBuckets)) {
    const buf = fs.readFileSync(path.join(PUBLIC_DIR, 'model-data', entry.file));
    for (const a of decodeArticleBucket(buf)) {
      if (a.article === '37_1') found37_1Node = true;
      for (const c of a.citesOut) {
        assert.ok(typeof c.articleKey === 'string' && typeof c.article === 'string');
      }
    }
  }
  assert.ok(mergedRoles > 0, '真实分桶中须存在保留多角色 roles 的支持边');
  assert.equal(mergedRoles, graphIdx.stats.supportingMultiRoleMergedLinks, '逐边核对同一来源实际合并的角色数');
  assert.ok(found37_1Node, '真实分桶中须存在 37_1（第37条之一）法条节点');

  const rArt42 = await scan.search({ query: '第42条', lawTitle: '行政许可', scope: 'articles', limit: 5 });
  assert.ok(rArt42.articleHits.some((h) => h.lawTitle.includes('行政许可') && h.article === '42'), '第42条 + 行政许可过滤须命中行政许可法第42条（验证数字归一化）');

  // Real sqlite-fts5 engine over official WASM runtime
  const rt = createSqliteFts5Runtime({ resources, expectedUpstreamCommit: cfg.commit });
  for (const q of ['哺乳', '行政处罚']) {
    const r = await rt.engine.search({ query: q, limit: 5 });
    assert.equal(r.engine, 'sqlite-fts5');
    assert.ok(r.articleHits.length + r.modelHits.length > 0, `sqlite-fts5 搜「${q}」命中应非空`);
  }
  for (const engine of [scan, rt.engine]) {
    const r = await engine.search({ query: '两类协助', lawTitle: '反家庭暴力法', scope: 'models' });
    const match = r.modelHits.find(m => m.modelId.endsWith('.policeResponse'));
    assert.equal(match.edition, '2016-03-01');
    assert.equal(match.canonicalEdition, '2015-12-27');
  }
  await rt.close();

  const graph = await createShardedLawGraphEngine({ resources, sha256HexFn: sha256 });
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const byId = new Map(manifest.models.map((m) => [m.id, m]));
  const describeModel = async (id) => {
    const m = byId.get(id);
    return m ? { lawTitle: m.lawTitle, article: m.article, summary: String(m.conclusion || '').slice(0, 90) } : {};
  };
  const [source, other] = ['art28RereviewDeadlineCandidates', 'art26Llc']
    .map(name => 'CnLaw.Semantics.Economic.CertifiedPublicAccountant.Amendment2026.' + name);
  const knownModelIds = new Set(byId.keys());
  for (const modelIds of [[source], [source, other]]) {
    const report = await checkGraphGaps({ modelIds, strict: true }, { engine: graph, describeModel, knownModelIds });
    const gap = report.gaps.find(g => g.targetArticle === '26' && g.strictRelevant);
    assert.ok(gap && gap.edges.some(e => e.role === 'historicalText'));
    assert.ok(!gap.candidateModels.some(c => c.modelId === other));
  }
  const gapRes = await checkGraphGaps({ modelIds: [SEED_MODEL], strict: false, limit: 10 }, { engine: graph, describeModel, knownModelIds: new Set([SEED_MODEL]) });
  assert.equal(gapRes.strictEnabled, false);
  assert.equal(gapRes.strictOk, null);
  assert.ok(gapRes.strictGapCount >= 1);
  assert.ok(gapRes.totalGaps >= 1);
  assert.ok(Array.isArray(gapRes.notes) && gapRes.notes.length > 0);
});

test('真实目录查漏先过滤无效 ID，保留其余结果与全量计数，全部无效不宣称严格通过', async () => {
  const { createSearchGraphRuntime } = await import('../../cli/search-graph-runtime.mjs');
  const runtime = createSearchGraphRuntime({ resources: new LocalFsSource(PUBLIC_DIR) });
  const wrong = SEED_MODEL + 'X';
  const valid = await runtime.runCheckGaps({ modelIds: [SEED_MODEL], strict: true });
  assert.equal(valid.complete, true);
  assert.ok(valid.strictGapCount > 1);
  const mixed = await runtime.runCheckGaps({ modelIds: [SEED_MODEL, wrong], strict: true, limit: 1 });
  assert.equal(mixed.complete, false);
  assert.equal(mixed.strictOk, false);
  assert.equal(mixed.strictGapCount, valid.strictGapCount);
  assert.equal(mixed.truncated, true);
  assert.deepEqual(mixed.checkedModelIds, [SEED_MODEL]);
  assert.deepEqual(mixed.invalidModelIds, [wrong]);
  assert.deepEqual(mixed.gaps, valid.gaps.slice(0, 1));
  for (const strict of [true, false]) {
    const invalid = await runtime.runCheckGaps({ modelIds: [wrong], strict });
    assert.equal(invalid.complete, false);
    assert.equal(invalid.strictOk, strict ? false : null);
    assert.equal(invalid.strictGapCount, 0);
    assert.deepEqual(invalid.checkedModelIds, []);
    assert.deepEqual(invalid.invalidModelIds, [wrong]);
  }
});
