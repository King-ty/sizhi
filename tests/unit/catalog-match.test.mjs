import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { IndexModelBridge } from '../../lib/bridge/index-model-bridge.ts';
import { modelPage } from '../../lib/app/model-list.ts';

const root = path.resolve(import.meta.dirname, '../..');
const index = 'model-data/models-index.json';
const requests = [];
const bridge = new IndexModelBridge({ source: { async readJson(file) {
  requests.push(file);
  assert.equal(file, index);
  return JSON.parse(fs.readFileSync(path.join(root, 'public', file), 'utf8'));
} } });

test('目录全范围无直接结果才补查结论，法名、款号、日期均生效，不加载详情包', async () => {
  const query = '联 合　办理';
  const hit = await modelPage(bridge, { query, lawTitle: '《行政许可法》', article: '第四十二条', paragraph: '第2款', edition: '2019-04-23' });
  assert.equal(hit.matchMode, 'conclusion');
  assert.match(hit.fallbackReason, /结论/);
  assert.equal(hit.total, 1);
  assert.match(hit.models[0].id, /art42JointTimeLimit$/);
  assert.deepEqual(hit.models[0].matchedFields, ['conclusion']);
  assert.match(hit.models[0].conclusion, /联合办理/);
  for (const filter of [{ lawTitle: '行政处罚法' }, { edition: '1999-01-01' }, { paragraph: 1 },
    { query: '没有此段模型说明的查询' }, { modelId: 'missing' }]) {
    assert.equal((await modelPage(bridge, { query, ...filter })).total, 0);
  }
  const result = await bridge.listModels({ text: query });
  assert.equal(result[0].id, hit.models[0].id);
  assert.deepEqual(requests, [index]);
});

test('直接命中不混入仅在说明中提及民法典的模型，尾页不二次查询', async () => {
  const first = await modelPage(bridge, { query: '民法典' });
  assert.equal(first.matchMode, 'direct');
  assert.equal(first.total, 509);
  assert.ok(first.models.every(m => m.lawId === 'cn_03_001' && m.matchedFields.includes('lawTitle')));
  const after = await modelPage(bridge, { query: '民法典', offset: first.total });
  assert.equal(after.matchMode, 'direct');
  assert.equal(after.fallbackReason, undefined);
  assert.equal(after.returned, 0);
  assert.equal(after.total, first.total);
  assert.deepEqual(requests, [index]);
});

test('MCP 查询与目录同语义，续查保持结构化条件，非法条号和日期不执行', async t => {
  const server = createVerifierMcpServer('wasm', { getModels: async () => ({ bridge }) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'catalog-query', version: '1' });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const query = args => client.callTool({ name: 'legal_list_models', arguments: args });
  const content = async args => JSON.parse((await query(args)).content[0].text);
  const direct = await content({ query: '行政许可法 第42条', limit: 1 });
  assert.equal(direct.matchMode, 'direct');
  assert.equal(direct.nextCall.query, '行政许可法 第42条');
  const more = await content(direct.nextCall);
  assert.notEqual(more.models[0].id, direct.models[0].id);
  const indirect = await content({ query: '联合办理', lawTitle: '行政许可法', article: 42 });
  assert.equal(indirect.matchMode, 'conclusion');
  for (const invalid of [{ article: '条一' }, { paragraph: 0 }, { edition: '2020-99-99' }, { all: true }]) {
    assert.equal((await query(invalid)).isError, true);
  }
  assert.deepEqual(requests, [index]);
});
