import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { modelToIndexEntry, SPEC_PACK_SIZE } from '../../scripts/runtime-model-export.mjs';
import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import { describeModels } from '../../lib/app/model-list.ts';

const root = path.resolve(import.meta.dirname, '../..');
const index = 'model-data/models-index.json';
const read = file => fs.readFileSync(path.join(root, 'public', file));
const raw = JSON.parse(read(index));

test('v2 字典逐字段、逐 ID 和分包号回读，包含所有原始结论且没有胖清单字段', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'qa-data/catalog.json'), 'utf8'));
  const decoded = parseModelsIndex(raw);
  assert.equal(decoded.version, 2);
  assert.equal(decoded.models.length, catalog.models.length);
  assert.equal(decoded.upstreamCommit, catalog.upstreamCommit);
  for (const [i, entry] of decoded.models.entries()) {
    const expected = modelToIndexEntry(catalog.models[i], Math.floor(i / SPEC_PACK_SIZE));
    assert.deepEqual(entry, JSON.parse(JSON.stringify(expected)));
    assert.equal(entry.conclusion, catalog.models[i].conclusion);
    assert.ok(!('quote' in entry || 'params' in entry || 'dataFile' in entry));
  }
  assert.ok(read(index).length < 8 * 1024 * 1024);
  assert.throws(() => parseModelsIndex({ ...raw, version: 3 }), /更新资源/);
  assert.throws(() => parseModelsIndex({ ...raw, conclusions: [] }), /格式不兼容/);
  const broken = { ...raw, rows: [raw.rows[0], raw.rows[0]], conclusions: ['a', 'b'] };
  assert.throws(() => parseModelsIndex(broken), /索引损坏/);
});

test('v1 仍可定位，缺少上游结论时明确提示切换级别或更新', async () => {
  const previous = parseModelsIndex({ format: raw.format, version: 1, upstreamCommit: raw.upstreamCommit,
    specPacks: raw.specPacks, models: [{ id: 'old' }] });
  assert.equal((await describeModels({}, previous.models, 'basic'))[0].id, 'old');
  await assert.rejects(describeModels({}, previous.models), /更新索引/);
});

test('MCP 同一查询 basic 和默认 summary 只读目录，full 缺分包须报错、恢复后逐包去重', async t => {
  const requests = [];
  let missing = true;
  const resources = { async readJson(file) {
    requests.push(file);
    if (missing && file !== index) throw new Error('详情包暂不可用');
    return JSON.parse(read(file));
  } };
  const server = createVerifierMcpServer('wasm', { resources });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'model-details', version: '1' });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const query = detail => client.callTool({ name: 'legal_list_models', arguments: { query: '行政许可法', limit: 50, detail } });
  const result = response => JSON.parse(response.content[0].text);
  const basic = result(await query('basic'));
  const summary = result(await query());
  assert.ok(basic.models.length > 0 && basic.models.every(m => !('quote' in m || 'conclusion' in m)));
  assert.ok(summary.models.every(m => !('quote' in m) && typeof m.conclusion === 'string'));
  assert.deepEqual(summary.models.map(m => m.id), basic.models.map(m => m.id));
  assert.deepEqual(requests, [index]);
  const error = await query('full');
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /详情包暂不可用/);
  missing = false;
  requests.length = 0;
  const full = result(await query('full'));
  assert.deepEqual(full.models.map(m => m.conclusion), summary.models.map(m => m.conclusion));
  assert.ok(full.models.every(m => typeof m.quote === 'string' && m.sourceStatus));
  const decoded = parseModelsIndex(raw);
  const ids = new Set(summary.models.map(m => m.id));
  const expected = new Set(decoded.models.filter(m => ids.has(m.id)).map(m => 'model-data/' + decoded.specPacks[m.specPackIndex]));
  assert.deepEqual([...requests].sort(), [...expected].sort());
  const spec = result(await client.callTool({ name: 'legal_get_model_spec', arguments: { modelId: full.models[0].id } }));
  assert.equal(spec.params.length, full.models[0].paramCount);
  assert.equal(spec.conclusion, full.models[0].conclusion);
  assert.ok(Array.isArray(spec.assumptions));
  assert.equal(requests.length, expected.size);
  t.diagnostic(`目录 ${read(index).length} B，gzip ${gzipSync(read(index)).length} B。full 多取 ${requests.length} 包，gzip 共 ${requests.reduce((n, f) => n + gzipSync(read(f)).length, 0)} B。`);
});
