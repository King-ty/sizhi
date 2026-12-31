import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectResults, requireEntry, requireSuccess } from '../../scripts/native-results.ts';
import { buildLawGraphPacks } from '../../scripts/build-law-graph.mjs';
import { buildLawTitleRegistries } from '../../scripts/law-source-titles.mjs';
import { decodeArticleBucket } from '../../lib/graph/codec.ts';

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
    const index = buildLawGraphPacks({ publicDir: root, subRoot: root, upstreamCommit: 'fixture', models: [],
      corpusRegistry: { laws: [law] }, registries: buildLawTitleRegistries({}) });
    const nodes = Object.values(index.articleBuckets).flatMap(({ file }) =>
      decodeArticleBucket(fs.readFileSync(path.join(root, 'model-data', file))));
    const target = nodes.find(n => n.articleKey === files[0].file);
    const source = nodes.find(n => n.articleKey === files[1].file);
    assert.deepEqual(source.citesOut.map(c => [c.srcArticle, c.article]), [['3', '1'], ['3', '2']]);
    assert.deepEqual(target.citedBy.map(c => [c.article, c.srcArticle]), [['3', '1'], ['3', '2']]);
  }
});
