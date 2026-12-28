import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { runGapsCli, runSearchCli } from '../../cli/search-cli.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { validateValueAgainstParam } from '../../lib/bridge/schema-validate.ts';
import { validateSelfCheckRequest } from '../../lib/selfcheck/engine.ts';
import { extraField } from '../../lib/bridge/field-names.ts';

const root = path.resolve(import.meta.dirname, '../..');
const valid = { query: '赔偿', scope: 'articles', lawTitle: '劳动合同法', limit: 2, includeGuidance: false };
const invalid = { ...valid, law_title: '劳动合同法' };
const assertScoped = result => {
  assert.ok(result.articleHits.length > 0);
  assert.ok(result.articleHits.every(h => h.lawTitle.includes(valid.lawTitle)));
  assert.ok(!('guidance' in result));
};

test('HTTP GET/POST 与 MCP 保留法名筛选，拒绝错误字段、重复别名、字符串布尔及非法分页', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-input-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const server = await startSizhiServe({ root, port: 0, sessionFile: path.join(dir, 'session.json') });
  const headers = { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' };
  const client = new Client({ name: 'sizhi-schema-test', version: '1.0.0' });
  try {
    const get = q => fetch(server.url + '/api/search?' + new URLSearchParams(q), { headers });
    const post = (api, value) => fetch(server.url + '/api/' + api, { headers, method: 'POST', body: JSON.stringify(value) });
    assertScoped(await (await get(valid)).json());
    assertScoped(await (await post('search', valid)).json());
    for (const response of [await get(invalid), await post('search', invalid)]) {
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /law_title.*lawTitle/);
    }
    for (const q of [{ q: 'test' }, { limit: '' }, { limit: '1e1' }, { offset: '-2' }, { offset: '1000001' }, { includeGuidance: 'no' }]) {
      assert.equal((await get({ ...valid, ...q })).status, 400, JSON.stringify(q));
    }
    for (const q of [{ query: 7 }, { includeGuidance: 'false' }, { limit: '1' }, { offset: 0.5 }, { limit: 201 }, { lawTitle: '' }]) {
      assert.equal((await post('search', { ...valid, ...q })).status, 400);
    }
    for (const payload of [{ strcit: true }, { strict: 'false' }, { maxDepth: 4 }, { modelIds: [false] }]) {
      assert.equal((await post('gaps', { modelIds: ['a'], ...payload })).status, 400);
    }
    assert.equal((await post('run', { modelId: 'a', args: { wrongName: 1 } })).status, 400);
    assert.equal((await fetch(server.url + '/api/models?include_unsupported=1', { headers })).status, 400);
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url + '/mcp'), { requestInit: { headers } }));
    const result = await client.callTool({ name: 'legal_search', arguments: valid });
    assertScoped(JSON.parse(result.content[0].text));
    const miss = await client.callTool({ name: 'legal_search', arguments: invalid });
    assert.equal(miss.isError, true);
    assert.match(miss.content[0].text, /law_title.*lawTitle/);
  } finally {
    await client.close();
    await server.close();
  }
});

test('错误 MCP 参数在加载依赖之前失败，不用默认值执行全库搜索或关闭严格检查', async () => {
  let loads = 0;
  const rejectLoad = () => { loads++; throw new Error('不应加载'); };
  const server = createVerifierMcpServer('wasm', { getSearchGraphRuntime: rejectLoad, getDeps: rejectLoad });
  const client = new Client({ name: 'schema-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(a);
    await client.connect(b);
    for (const [name, args] of [
      ['legal_search', { query: valid.query, law_title: valid.lawTitle }],
      ['legal_search', invalid], ['legal_search', { ...valid, limit: '1' }],
      ['legal_check_gaps', { modelIds: ['a'], strcit: true }],
      ['legal_check_gaps', { modelIds: ['a'], strict: 'false' }],
      ['legal_run_model', { modelId: 'a', args: [], named_args: { bad: true } }],
      ['legal_list_models', { include_unsupported: true }],
    ]) assert.equal((await client.callTool({ name, arguments: args })).isError, true);
    assert.equal(loads, 0);
  } finally { await client.close(); await server.close(); }
});

test('CLI 保留连字符开关，建议拼写，错误输入退出 2', async () => {
  let text = '';
  const stream = { write: line => { text += line; } };
  const run = async (fn, args) => {
    text = '';
    return fn([...args, '--json'], { root, outStream: stream, errStream: stream });
  };
  assert.equal(await run(runSearchCli, ['赔偿', '--law-title', '劳动合同法', '--scope', 'articles', '--no-guidance']), 0);
  assertScoped(JSON.parse(text));
  assert.equal(await run(runSearchCli, ['赔偿', '--law_title', '劳动合同法']), 2);
  assert.match(text, /--law_title.*--law-title/);
  assert.equal(await run(runGapsCli, ['a', '--strcit']), 2);
  assert.match(text, /--strict/);
  for (const flags of [['--strict=maybe'], ['--strict', 'false'], ['--limit', '0'], ['--limit', '2', '--limit', '4'], ['--max-depth', '1.5']]) {
    assert.equal(await run(runGapsCli, ['a', ...flags]), 2);
  }
});

test('近似字段可以同时存在。结构体与论据字段只接受精确名称', () => {
  const fields = ['fooBar', 'foo_bar', 'FooBar'];
  const data = { fooBar: true, foo_bar: false, FooBar: true };
  assert.equal(extraField(data, fields), null);
  const struct = { kind: 'struct', fields: fields.map(name => ({ name, kind: 'bool' })) };
  assert.equal(validateValueAgainstParam(struct, data), null);
  assert.match(validateValueAgainstParam(struct, { ...data, 'foo-bar': false }), /未知字段.*foo-bar/);
  const request = JSON.parse(fs.readFileSync(path.join(root, 'skills/legal-verifier/examples/selfcheck.example.json'), 'utf8'));
  request.claims[0].evidence[0].arg_index = 1;
  assert.throws(() => validateSelfCheckRequest(request), /arg_index.*argIndex/);
});
