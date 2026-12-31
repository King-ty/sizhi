import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectResults, requireEntry, requireSuccess } from '../../scripts/native-results.ts';
import { buildLawGraphPacks, resolveGraphSources } from '../../scripts/build-law-graph.mjs';
import { buildLawTitleRegistries } from '../../scripts/law-source-titles.mjs';
import { decodeArticleBucket, decodeModelBucket } from '../../lib/graph/codec.ts';

test('原生批处理按键对应，空值、假值和执行错误保留不同含义', () => {
  const received = new Map();
  collectResults([{ key: 'a' }, { key: 'b' }, { key: 'c' }], { results: [
    { key: 'c', ok: false, error: '样本执行失败' },
    { key: 'b', ok: true, result: null },
    { key: 'a', ok: true, result: false },
  ] }, received);
  assert.equal(requireSuccess(received, 'a'), false);
  assert.equal(requireSuccess(received, 'b'), null);
  assert.equal(requireEntry(received, 'c').error, '样本执行失败');
  assert.throws(() => requireSuccess(received, 'c'), /执行失败/);
  assert.throws(() => requireSuccess(received, 'd'), /缺少/);
});

test('批处理少回、重复、跨批错配或缺失实际值都中止构建，错误批次不产生半份向量', () => {
  const received = new Map([['done', { ok: true, result: [] }]]);
  const a = { key: 'a', ok: true, result: 0 };
  const jobs = [{ key: 'a' }, { key: 'b' }];
  for (const batch of [
    {}, { results: [a] }, { results: [a, a] },
    { results: [a, { ...a, key: 'unexpected' }] },
    { results: [a, { key: 'b', ok: true }] },
    { results: [a, { key: 'b', ok: false }] },
    { results: [a, { key: 'b', ok: true, result: [Infinity] }] },
  ]) {
    assert.throws(() => collectResults(jobs, batch, received), /原生批处理/);
    assert.deepEqual([...received.keys()], ['done']);
  }
  assert.throws(() => collectResults([a, a], { results: [a] }, received), /重复/);
  assert.throws(() => collectResults([{ key: 'done' }], { results: [{ ...a, key: 'done' }] }, received), /重复/);
});

test('图分包先收齐所有反向引用，同一整编文件内两个目标条号和后出现的来源都保留', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-graph-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const folder of ['model-data', 'reports']) fs.mkdirSync(path.join(root, folder));
  for (const file of ['citation_index', 'national_300_skeleton_index']) {
    fs.writeFileSync(path.join(root, 'reports', file + '.json'), '{}');
  }
  const law = { key: 'sample', canonicalTitle: '虚构规范', pack: 'sample.json', titles: [], lawIds: [] };
  const files = [
    { file: 'corpus/sample/body.md', text: '第一条 甲。\n第二条 乙。' },
    { file: 'corpus/sample/第3条.md', text: '第三条 参照本法第一条、本法第二条。' },
  ];
  for (const order of [files, [...files].reverse()]) {
    fs.writeFileSync(path.join(root, 'model-data', law.pack), JSON.stringify({ files: order }));
    const index = buildLawGraphPacks({ publicDir: root, subRoot: root, upstreamCommit: 'fixture', models: [], sources: new Map(),
      corpusRegistry: { laws: [law] }, registries: buildLawTitleRegistries({}) });
    const nodes = Object.values(index.articleBuckets).flatMap(({ file }) =>
      decodeArticleBucket(fs.readFileSync(path.join(root, 'model-data', file))));
    const target = nodes.find(n => n.articleKey === files[0].file);
    const source = nodes.find(n => n.articleKey === files[1].file);
    assert.deepEqual(source.citesOut.map(c => [c.srcArticle, c.article]), [['3', '1'], ['3', '2']]);
    assert.deepEqual(target.citedBy.map(c => [c.article, c.srcArticle]), [['3', '1'], ['3', '2']]);
  }
});

test('图主条与支撑分别核对来源、日期别名、历史正文、歧义和缺版', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-edition-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const folder of ['model-data', 'reports']) fs.mkdirSync(path.join(root, folder));
  for (const name of ['citation_index', 'national_300_skeleton_index']) {
    fs.writeFileSync(path.join(root, 'reports', name + '.json'), '{}');
  }
  const lawTitle = '虚构规范', lawId = 'sample', old = '2014-08-31', next = '2027-01-01';
  const law = (key, edition, effective) => ({ key, edition, effective, pack: key + '.json',
    lawIds: [lawId], canonicalTitle: lawTitle, titles: [] });
  const laws = [law('old', old, '2014-10-01'), law('new', next, next)];
  const quote = '虚构条文正文供测试使用。';
  const file = (key, text) => ({ file: 'corpus/sample/' + key + '.md', sha256: 'a'.repeat(64), text });
  const packs = new Map([
    ['old.json', [file('old', '第一条 ' + quote + '\n第二条 ' + quote + '\n第三条\n第四条 示例。'), file('dup', '第四条 示例。')]],
    ['new.json', [file('new', '第二条 新版正文。')]],
  ]);
  for (const [pack, files] of packs) fs.writeFileSync(path.join(root, 'model-data', pack), JSON.stringify({ files }));
  const registries = buildLawTitleRegistries({ nationalTitleMap: new Map([[lawId, lawTitle]]) });
  const resolver = { registry: { laws }, async loadPackFiles(pack) { return packs.get(pack); } };
  const base = { lawId, lawTitle, quote, quoteSourceFile: 'corpus/sample/old.md', article: '1', edition: next };
  const ref = (article, edition) => ({ lawId, article, edition, role: 'historicalText', quote });
  const models = [
    { ...base, id: 'wrong', supporting: [ref('1', old), ref('2', old), ref('2', '2014-10-01'), ref('3', old),
      ref('1', ''), ref('1', '2010-01-01'), ref('1', '2011-01-01')] },
    { ...base, id: 'alias', edition: '2014-10-01' },
    { ...base, id: 'new', article: '2' },
    { ...base, id: 'empty', article: '3', edition: old },
    { ...base, id: 'ambiguous', article: '4', edition: old },
    { ...base, id: 'absent', edition: '2024-01-01' },
    { ...base, id: 'other', lawId: 'other' },
  ];
  const sources = new Map();
  for (const m of models) sources.set(m.id, await resolveGraphSources(m, resolver, registries));
  assert.deepEqual([...sources.values()].map(s => s.main.info.status),
    ['missing-article', 'located', 'located', 'empty-body', 'ambiguous', 'missing-edition', 'missing-law']);
  const index = buildLawGraphPacks({ publicDir: root, subRoot: root, upstreamCommit: 'fixture',
    models, sources, corpusRegistry: resolver.registry, registries });
  const decode = (buckets, fn) => Object.values(buckets).flatMap(b => fn(fs.readFileSync(path.join(root, 'model-data', b.file))));
  const nodes = decode(index.articleBuckets, decodeArticleBucket);
  assert.deepEqual(nodes.find(n => n.articleKey.endsWith('old.md')).mainModelIds, ['alias']);
  assert.deepEqual(nodes.find(n => n.articleKey.endsWith('new.md')).mainModelIds, ['new']);
  const entries = decode(index.modelBuckets, decodeModelBucket);
  const links = entries.find(m => m.modelId === 'wrong').links;
  assert.equal(links.filter(l => l.edgeKind === 'model-main').length, 0);
  assert.deepEqual(links.filter(l => l.targetArticleKey.endsWith('old.md')).map(l => l.targetArticle).sort(), ['1', '2']);
  assert.equal(links.filter(l => l.targetArticleKey.startsWith('external:')).length, 4);
  assert.equal(links.filter(l => l.evidence.includes('缺同版原文')).length, 2);
  assert.ok(links.some(l => l.evidence.includes('正文为空')));
  assert.ok(links.some(l => l.evidence.includes('版次不明')));
});
