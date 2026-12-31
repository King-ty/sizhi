#!/usr/bin/env node
// Verify the serialized files, including multiple articles in a single document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { decodeArticleBucket } from '../lib/graph/codec.ts';

const root = path.resolve(import.meta.dirname, '../public/model-data');
/** @type {import('../lib/graph/law-graph.ts').GraphPackManifest} */
const index = JSON.parse(fs.readFileSync(path.join(root, 'graph-pack-index.json'), 'utf8'));
assert.equal(index.format, 'sizhi-law-graph-packs');
assert.equal(Object.keys(index.articleBuckets).length, index.bucketCount);
const forward = new Set();
const reverse = new Set();
const nodes = new Set();
for (const entry of Object.values(index.articleBuckets)) {
  assert.match(entry.file, /^graph-packs\/article-b[0-9]+\.bin$/);
  const bytes = fs.readFileSync(path.join(root, entry.file));
  assert.equal(bytes.byteLength, entry.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
  for (const node of decodeArticleBucket(bytes)) {
    assert.ok(!nodes.has(node.articleKey), '图分包重复收录同一节点');
    nodes.add(node.articleKey);
    for (const c of node.citesOut) forward.add(JSON.stringify([node.articleKey, c.srcArticle ?? '', c.articleKey, c.article]));
    for (const c of node.citedBy) reverse.add(JSON.stringify([c.articleKey, c.article, node.articleKey, c.srcArticle ?? '']));
  }
}
assert.equal(nodes.size, index.stats?.articleNodeCount);
assert.equal(forward.size, index.stats?.articleCitesEdgeCount);
assert.equal(reverse.size, forward.size);
for (const edge of forward) assert.ok(reverse.has(edge), '图分包缺少对应的反向引用');
console.log(`[graph] ${nodes.size} 个节点，${forward.size} 条法条引用反向逐条一致。`);
