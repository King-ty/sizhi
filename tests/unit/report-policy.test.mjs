import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startSizhiServe } from '../../cli/serve.ts';

const run = promisify(execFile);
const flags = ['--experimental-strip-types', '--no-warnings'];
const request = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));

function isolate(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-policy-'));
  const previous = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

for (const channel of ['stdio', 'HTTP']) {
  test(channel + ' 已连接的 MCP 按最新许可访问磁盘，内存可读、关闭期间不补存', { timeout: 120_000 }, async t => {
    const dir = isolate(t);
    // HTTP 服务与测试共用事件循环，慢机器上同步等待 CLI 会阻塞连接保活。
    const set = value => run(process.execPath, [...flags, 'cli/sizhi.mjs', 'config', 'set', 'save-reports', value]);
    const files = () => fs.readdirSync(path.join(dir, 'reports-v1')).sort();
    fs.writeFileSync(path.join(dir, 'preferences.json'), JSON.stringify({ network: 'offline', reportLimit: 1, saveReports: true }));
    const server = channel === 'HTTP' ? await startSizhiServe({ port: 0, sessionFile: path.join(dir, 'session.json') }) : undefined;
    const transport = server
      ? new StreamableHTTPClientTransport(new URL(server.url + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + server.token } } })
      : new StdioClientTransport({ command: process.execPath, args: [...flags, 'cli/mcp-server.mjs'], stderr: 'pipe',
        env: { ...process.env, SIZHI_CONFIG_DIR: dir } });
    const client = new Client({ name: 'policy-test', version: '1' });
    t.after(async () => { await client.close(); await server?.close(); });
    await client.connect(transport);
    const add = async () => {
      const result = await client.callTool({ name: 'legal_selfcheck', arguments: { request, proveDependence: false } });
      assert.notEqual(result.isError, true, result.content[0].text.slice(0, 180));
      const summary = JSON.parse(result.content[0].text);
      assert.equal(summary.overall, 'pass');
      return summary.reportId;
    };
    const read = id => client.callTool({ name: 'legal_read_report', arguments: { reportId: id, view: 'summary' } });
    const a = await add();
    assert.deepEqual(files(), [a + '.json']);
    await set('off');
    assert.notEqual((await read(a)).isError, true);
    const b = await add();
    assert.deepEqual(files(), [a + '.json']);
    assert.equal((await read(a)).isError, true);
    assert.notEqual((await read(b)).isError, true);
    await set('on');
    assert.notEqual((await read(a)).isError, true);
    assert.equal((await read(b)).isError, true);
    const c = await add();
    assert.deepEqual(files(), [a + '.json', c + '.json'].sort());
    if (server) await transport.terminateSession();
  });
}

test('配置未变复用缓存，等长同时间替换、无效配置、移除、恢复均重新判断许可', async t => {
  const { sessionPreferences } = await import('../../adapters/node-network.ts');
  const dir = isolate(t);
  const file = path.join(dir, 'preferences.json');
  const current = sessionPreferences();
  const stamp = new Date('2025-01-01T00:00:00Z');
  const replace = data => {
    const temp = file + '.new';
    fs.writeFileSync(temp, data);
    fs.utimesSync(temp, stamp, stamp);
    fs.renameSync(temp, file);
  };
  assert.equal(current(), undefined);
  replace('{"network":"offline","saveReports":true }');
  const on = current();
  assert.equal(on.saveReports, true);
  if (fs.statSync(file, { bigint: true }).ino) assert.equal(current(), on);
  replace('{"network":"offline","saveReports":false}');
  assert.equal(current().saveReports, false);
  for (const invalid of ['{', '{"saveReports":true}', '{"network":"offline","saveReports":"true"}',
    '{"network":"offline","saveReports":true,"reportLimit":0}']) {
    replace('{"network":"offline","saveReports":true}');
    assert.equal(current().saveReports, true);
    replace(invalid);
    assert.equal(current(), undefined);
  }
  replace('{"network":"offline","saveReports":true}');
  assert.equal(current().saveReports, true);
  fs.unlinkSync(file);
  assert.equal(current(), undefined);
  fs.mkdirSync(file);
  assert.equal(current(), undefined);
  fs.rmdirSync(file);
  replace('{"network":"offline","saveReports":true}');
  assert.equal(current().saveReports, true);
});
