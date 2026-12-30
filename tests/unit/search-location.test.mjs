import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runNode } from '../cli-process.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { installSqliteFromSource } from '../../cli/search-engine-install.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { ScanSearchEngine } from '../../lib/search/scan-engine.ts';
import { locationSummary } from '../../lib/search/locator.ts';

const root = path.resolve(import.meta.dirname, '../..');
const queries = ['《行政处罚法》第三十二条', '行政处罚法第32条', '行政处罚法 第32条'];
function check(result, engine) {
  assert.equal(result.engine, engine);
  assert.equal(result.location?.status, 'matched');
  assert.deepEqual(result.articleHits.map(x => x.article), ['32']);
  assert.ok(result.articleHits[0].source.sha256);
  assert.deepEqual(result.modelHits.map(x => x.article), ['32']);
  assert.match(result.modelHits[0].modelId, /\.mitigationRequired$/);
  assert.equal(result.modelHits[0].supported, true);
  assert.equal(result.modelHits[0].primarySource?.status, 'located');
  assert.equal(typeof result.modelHits[0].quoteVerbatim, 'boolean');
  assert.equal(result.stats.matchedRecords, 2);
  assert.ok(result.related.modelHits.some(x => x.article === '33' && x.modelId.endsWith('.disposition')));
  assert.ok(result.related.modelHits.every(x => x.article !== '32'));
}

test('CLI、HTTP 与 MCP 三种第 32 条写法的直接与相关结果一致，两种真实检索引擎', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-locator-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installRoot = path.join(dir, 'sqlite');
  await installSqliteFromSource({ installRoot, source: new LocalFsSource(path.join(root, 'public')) });
  const old = process.env.SIZHI_SEARCH_SQLITE_DIR;
  process.env.SIZHI_SEARCH_SQLITE_DIR = installRoot;
  t.after(() => {
    if (old === undefined) delete process.env.SIZHI_SEARCH_SQLITE_DIR;
    else process.env.SIZHI_SEARCH_SQLITE_DIR = old;
  });
  const server = await startSizhiServe({ root, port: 0, sessionFile: path.join(dir, 'session.json') });
  const headers = { Authorization: 'Bearer ' + server.token };
  const client = new Client({ name: 'search-location', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url + '/mcp'), { requestInit: { headers } }));
    for (const engine of ['scan', 'sqlite-fts5']) {
      for (const query of queries) {
        const call = await runNode(['cli/sizhi.mjs', 'search', query, '--engine', engine, '--json', '--offline'],
          { cwd: root, env: { ...process.env, SIZHI_CONFIG_DIR: dir, SIZHI_CACHE_DIR: path.join(dir, 'cache') } });
        assert.equal(call.status, 0, call.stderr);
        check(JSON.parse(call.stdout), engine);
        const http = await fetch(server.url + '/api/search?' + new URLSearchParams({ query, engine }), { headers });
        assert.equal(http.status, 200);
        check(await http.json(), engine);
        const mcp = await client.callTool({ name: 'legal_search', arguments: { query, engine } });
        assert.ok(!mcp.isError, mcp.content[0].text.slice(0, 140));
        check(JSON.parse(mcp.content[0].text), engine);
      }
      const search = async query => (await fetch(server.url + '/api/search?' + new URLSearchParams({ query, engine }), { headers })).json();
      const exact = { engine, query: '赔偿 车', exactTotal: true, scope: 'articles', limit: 3, offset: 6 };
      const httpExact = await fetch(server.url + '/api/search?' + new URLSearchParams(exact), { headers });
      const tool = await client.callTool({ name: 'legal_search', arguments: exact });
      const cliExact = await runNode(['cli/sizhi.mjs', 'search', exact.query, '--exact-total',
        '--scope', 'articles', '--limit', '3', '--offset', '6', '--engine', engine, '--offline', '--json'],
        { cwd: root, env: { ...process.env, SIZHI_CONFIG_DIR: dir, SIZHI_CACHE_DIR: path.join(dir, 'cache') } });
      assert.equal(cliExact.status, 0, cliExact.stderr);
      for (const response of [await httpExact.json(), JSON.parse(tool.content[0].text), JSON.parse(cliExact.stdout)]) {
        assert.equal(response.stats.exact, true);
        assert.deepEqual(response.page.articles, { total: 50, hasMore: true, nextOffset: 9 });
        assert.equal(response.articleHits.length, 3);
      }
      const byParagraph = await search('行政处罚法 第三十三条 第二款');
      assert.equal(byParagraph.location.paragraph, '2');
      assert.ok(byParagraph.modelHits.length && byParagraph.modelHits.every(x => x.paragraph === '2'));
      assert.match(byParagraph.articleHits[0].snippet, /没有主观过错/);
      const inserted = await search('《刑法》第三十七条之一');
      assert.ok(inserted.articleHits.length && inserted.articleHits.every(h => h.article === '37_1'));
      assert.equal((await search('行政处罚法 第32条 第99款')).location.status, 'not-found');
    }
  } finally {
    await client.close();
    await server.close();
  }
});

test('不能从提及或部分法名推定归属，保留原文、模型和可算性各自状态', async () => {
  const articles = ['样例法', '样例法实施办法'].map(lawTitle => ({
    lawTitle, article: '2', edition: '2020', ref: lawTitle, text: '第二条 按《别的法》第三条办理。',
  }));
  const models = [{ lawTitle: '样例法', modelId: 'example', article: '3', text: '第三条 标题', supported: false }];
  const scan = new ScanSearchEngine({ articles, models });
  const lookup = query => scan.search({ query });
  const choices = await lookup('样例第2条');
  assert.equal(choices.location.status, 'choose-law');
  assert.deepEqual(choices.location.candidates, ['样例法', '样例法实施办法']);
  assert.equal(choices.articleHits.length, 0);
  const text = await lookup('样例法第2条');
  assert.equal(text.articleHits.length, 1);
  assert.match(locationSummary(text.location), /仅有原文/);
  const model = await lookup('样例法 3');
  assert.match(locationSummary(model.location), /仅有候选模型.*暂不可算/);
  assert.equal(model.related, undefined);
});
