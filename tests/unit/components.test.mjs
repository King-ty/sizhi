import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runNode } from '../cli-process.ts';
import { gzipSync, gunzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { CatalogSource } from '../../adapters/node-catalog-source.ts';
import { withAccess, readPreferences, setSearchEngine } from '../../adapters/node-network.ts';
import { parseComponentTar } from '../../adapters/component-archive.ts';
import {
  archiveFiles, fetchComponent, installPath, installedInfo, nodeExtensions, readInstalled, removeComponent, saveComponent,
} from '../../adapters/node-components.ts';
import { installComponent } from '../../adapters/node-component-service.ts';
import { localInventory, copyResources } from '../../adapters/node-resource-inventory.ts';
import { selectInventory, inventoryPath, extensions } from '../../lib/resources/manifest.ts';
import { runComponentCli } from '../../cli/components.mjs';
import { startSizhiServe } from '../../cli/serve.mjs';
import { buildSqliteOfflineImportPack } from '../../scripts/package-search-sqlite.mjs';
import { portableArchive, inspectArchiveHeaders } from '../../scripts/portable-archive.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const dir = path.join(root, 'public');
const publicSource = new LocalFsSource(dir);
const pins = nodeExtensions();
const before = process.env;
function environment(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-component-test-'));
  process.env = { ...before, HOME: home, USERPROFILE: home, SIZHI_CACHE_DIR: home, SIZHI_CONFIG_DIR: home, SIZHI_OFFLINE: '1' };
  delete process.env.SIZHI_SEARCH_SQLITE_DIR;
  t.after(() => { process.env = before; fs.rmSync(home, { recursive: true, force: true }); });
  return home;
}

async function cli(...args) {
  assert.ok(process.env.SIZHI_CONFIG_DIR && process.env.SIZHI_CONFIG_DIR === process.env.SIZHI_CACHE_DIR);
  const result = await runNode(['cli/sizhi.mjs', ...args, '--json'], {
    cwd: root, env: { ...process.env }, timeout: 90_000,
  });
  return { status: result.status, data: JSON.parse(result.stdout || result.stderr) };
}

for (const id of extensions) {
  test(`${id} 单独发布和导入，校验完整性，失败保留原件，卸载只处理白名单`, { skip: !pins[id] }, async t => {
    const home = environment(t);
    const stage = path.join(home, 'stage');
    copyResources(dir, stage, pins[id]);
    const archive = path.join(home, 'component.tar.gz');
    await portableArchive(archive, stage, fs.readdirSync(stage));
    const tar = fs.readFileSync(archive);
    const payload = archiveFiles(id, tar);
    const dest = installPath(id);
    const cmd = ['component', 'install', id, '--from-file', archive, '--offline'];
    assert.equal((await cli(...cmd)).status, 1);
    assert.equal((await cli(...cmd, '--dry-run')).status, 0);
    assert.ok(!fs.existsSync(dest));
    assert.equal((await cli(...cmd, '--yes')).status, 0);
    assert.equal(readPreferences().searchEngine, undefined);
    assert.ok(installedInfo(id, dest, true).installed);
    const [first] = payload.keys();
    const valid = readInstalled(dest, id, first);
    const damaged = new Map(payload);
    damaged.set(first, new Uint8Array(valid.byteLength));
    assert.throws(() => saveComponent(id, dest, damaged), /SHA-256/);
    assert.deepEqual(readInstalled(dest, id, first), valid);
    const other = id === 'sqlite' ? 'z3' : 'sqlite';
    if (pins[other]) assert.throws(() => archiveFiles(other, tar));
    const raw = gunzipSync(tar);
    const bad = Buffer.from(raw);
    bad.write('../unlisted', 0);
    bad.fill(32, 148, 156);
    const check = bad.subarray(0, 512).reduce((value, c) => value + c, 0);
    bad.write(check.toString(8).padStart(6, '0') + '\0 ', 148);
    assert.throws(() => parseComponentTar(bad, pins[id]), /归档/);
    bad.write('local-owner', 265);
    const unclean = path.join(home, 'unclean.tar.gz');
    fs.writeFileSync(unclean, gzipSync(bad));
    await assert.rejects(inspectArchiveHeaders(unclean), /归档头/);
    fs.unlinkSync(path.join(dest, first));
    assert.ok(installedInfo(id, dest).broken);
    assert.equal((await cli('component', 'update', id, '--from-file', archive, '--offline', '--yes')).status, 0);
    const unrelated = path.join(dest, 'keep.txt');
    fs.writeFileSync(unrelated, 'unrelated');
    const record = path.join(dest, 'installed.json');
    const changed = JSON.parse(fs.readFileSync(record));
    changed.files['keep.txt'] = { sha256: '0'.repeat(64) };
    fs.writeFileSync(record, JSON.stringify(changed));
    assert.equal(removeComponent(id, dest), payload.size);
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated');
    assert.equal(removeComponent(id, dest), 0);
  });
}

test('安装后才询问默认选择，展示排序区别，拒绝不改，非交互仅显式设置', async t => {
  environment(t);
  const questions = [];
  const sink = { write() {} };
  const install = answer => runComponentCli(['install', 'sqlite', '--yes', '--offline'], {
    isTTY: true, outStream: sink, errStream: sink,
    askFn(text) {
      assert.equal(installedInfo('sqlite', installPath('sqlite'), true).installed, true);
      questions.push(text);
      return answer;
    },
  }, true);
  assert.equal(await install('n'), 0);
  assert.equal(readPreferences().searchEngine, undefined);
  assert.equal(await install('y'), 0);
  assert.equal(readPreferences().searchEngine, 'sqlite-fts5');
  assert.equal(questions.length, 2);
  for (const q of questions) assert.match(q, /Scan.*BM25.*候选.*Lean/);
  assert.equal((await cli('config', 'get')).data.searchEngine, 'sqlite-fts5');
  setSearchEngine('scan');
  assert.equal((await cli('search-engine', 'install', 'sqlite', '--yes', '--offline', '--set-default')).data.defaultEngine, 'sqlite-fts5');
});

test('已选组件的离线缺件不会发出请求，未确认不写入，目标摘要不可被远程清单替换', async t => {
  const home = environment(t);
  const store = new CatalogSource({ offline: true, baseUrl: 'https://example.invalid/', cacheDir: home });
  await assert.rejects(withAccess({ extensions: ['z3'] }, () => installComponent(store, 'z3')), /授权/);
  assert.equal(fs.existsSync(installPath('z3')), false);
  const files = await fetchComponent(publicSource, 'z3');
  files.set('wasm-z3/extra.mjs', Buffer.from('extra'));
  assert.throws(() => saveComponent('z3', installPath('z3'), files), /未声明|不属于/);
  assert.equal(fs.existsSync(installPath('z3')), false);
});

test('显式 SQLite 失败时不暗换，CLI、HTTP、MCP 共享偏好且按实际语料回退，API 拒绝无令牌写入', async t => {
  const home = environment(t);
  const standard = path.join(home, 'standard');
  const m = selectInventory(localInventory(dir), 'standard');
  fs.mkdirSync(path.join(standard, 'model-data'), { recursive: true });
  fs.writeFileSync(path.join(standard, inventoryPath), JSON.stringify(m));
  for (const file of Object.keys(m.files).filter(f => m.files[f].component === 'scan')) {
    fs.mkdirSync(path.dirname(path.join(standard, file)), { recursive: true });
    fs.copyFileSync(path.join(dir, file), path.join(standard, file));
  }
  process.env.SIZHI_RESOURCES_DIR = standard;
  const handle = await startSizhiServe({ root, port: 0, resourcesDir: standard, sessionFile: path.join(home, 'session.json') });
  const headers = { Authorization: 'Bearer ' + handle.token };
  const client = new Client({ name: 'component-test', version: '1.0.0' });
  const query = '哺乳';
  const http = async (engine = '') => (await fetch(handle.url + '/api/search?' + new URLSearchParams({
    query, includeGuidance: 'false', limit: '1', ...(engine ? { engine } : {}),
  }), { headers })).json();
  const mcp = engine => client.callTool({ name: 'legal_search', arguments: { query, includeGuidance: false, limit: 1, ...(engine ? {engine} : {}) } });
  try {
    assert.equal((await fetch(handle.url + '/api/components')).status, 401);
    assert.equal((await fetch(handle.url + '/api/components/preference', { method: 'POST', headers, body: 'sqlite-fts5' })).status, 400);
    assert.equal((await http()).engine, 'scan');
    await client.connect(new StreamableHTTPClientTransport(new URL(handle.url + '/mcp'), { requestInit: { headers } }));
    const dest = installPath('sqlite');
    saveComponent('sqlite', dest, await fetchComponent(publicSource, 'sqlite'));
    setSearchEngine('sqlite-fts5');
    assert.equal((await http()).engine, 'sqlite-fts5');
    assert.equal((await http('scan')).engine, 'scan');
    assert.equal(JSON.parse((await mcp()).content[0].text).engine, 'sqlite-fts5');
    assert.equal((await cli('search', query, '--limit', '1')).data.engine, 'sqlite-fts5');
    const marker = path.join(dest, 'installed.json');
    const info = JSON.parse(fs.readFileSync(marker));
    info.upstreamCommit = '0'.repeat(40);
    fs.writeFileSync(marker, JSON.stringify(info));
    for (const result of [await http(), JSON.parse((await mcp()).content[0].text), (await cli('search', query, '--limit', '1')).data]) {
      assert.equal(result.engine, 'scan');
      assert.match(result.engineFallback.reason, /版本/);
      assert.equal(result.articleHits.length, 1);
    }
    assert.equal((await http('sqlite-fts5')).ok, false);
    assert.ok((await mcp('sqlite-fts5')).isError);
    assert.equal((await cli('search', query, '--engine', 'sqlite-fts5')).status, 2);
    assert.equal(readPreferences().searchEngine, 'sqlite-fts5');
    removeComponent('sqlite', dest);
    assert.equal((await http()).engineFallback.preferred, 'sqlite-fts5');
    assert.equal((await http('scan')).engineFallback, undefined);
  } finally {
    await client.close();
    await handle.close();
  }
});

test('旧 SQLite 包兼容 macOS 时间与来源元数据，拒绝改变路径和长度的 pax 属性', { skip: !pins.sqlite }, async t => {
  const home = environment(t);
  const legacy = await buildSqliteOfflineImportPack({ publicDir: dir, outDir: home });
  const data = gunzipSync(fs.readFileSync(legacy.path));
  const name = data.subarray(0, 100).toString().split('\0')[0];
  function metadata(kv) {
    const head = Buffer.from(data.subarray(0, 512));
    head.fill(0, 0, 100);
    head.write('PaxHeader/' + name);
    head[156] = 120;
    let length = kv.length + 4;
    while (length !== String(length).length + kv.length + 2) length = String(length).length + kv.length + 2;
    const payload = Buffer.alloc(512);
    payload.write(`${length} ${kv}\n`);
    head.write(length.toString(8).padStart(11, '0') + '\0', 124);
    head.fill(32, 148, 156);
    head.write(head.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    return Buffer.concat([head, payload, data]);
  }
  assert.equal(parseComponentTar(metadata('mtime=10.123456'), pins.sqlite).size, Object.keys(pins.sqlite.files).length);
  for (const bad of ['size=1', 'path=other', 'linkpath=target', 'unknown=1']) {
    assert.throws(() => parseComponentTar(metadata(bad), pins.sqlite), /归档/);
  }
});
