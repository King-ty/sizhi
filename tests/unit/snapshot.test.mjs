import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zipSync } from 'fflate';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { requestConfirmation } from '../../adapters/node-confirmation.ts';
import { nodeSnapshotHost } from '../../adapters/node-snapshot.ts';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { createNodeRuntime } from '../../cli/node-runtime.mjs';
import { writePair } from '../../cli/snapshot.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { capture, replay } from '../../lib/snapshot/run.ts';
import { readSnapshot, digest, decode, encode } from '../../lib/snapshot/format.ts';
import { checkContainer, packSnapshot, unpackSnapshot, protect, openSnapshot } from '../../lib/snapshot/archive.ts';

const root = path.resolve(import.meta.dirname, '../..');
const file = (name = '') => path.join(root, 'skills/legal-verifier/examples', `selfcheck.${name}example.json`);
const sample = (name = '') => JSON.parse(fs.readFileSync(file(name), 'utf8'));
const source = new LocalFsSource(path.join(root, 'public'));
const host = await nodeSnapshotHost(source);
const offline = { ...host, source: {
  async readJson() { assert.fail('复算访问宿主数据'); },
  async readBytes() { assert.fail('复算访问宿主资源'); },
} };
const badHash = '0'.repeat(64);
const input = sample();
const original = createNodeRuntime('wasm', undefined, { resources: source });
const expected = await runSelfCheck(input, original.getDeps);
const full = await capture(host, input, { expected, includeCase: true });
const withoutExecution = { ...offline, create() { assert.fail('不可信快照不应启动 worker'); } };

for (const [name, overall, encrypted] of [['', 'pass', false], ['reject.', 'rejected', true]]) {
  for (const includeCase of [false, true]) {
    test(`${overall} · ${includeCase ? '完整' : '环境'} · 旧指纹、完整报告与实际使用的分包独立复算`, async () => {
      const request = sample(name);
      const marker = '仅在原始输入中出现-' + randomBytes(16).toString('hex');
      request.caseMaterials[0].text += marker;
      const report = await runSelfCheck(request, original.getDeps);
      assert.equal(report.overall, overall);
      const { files, manifest } = await capture(host, request, { expected: report, expectedHash: report.reportHash, includeCase });
      assert.equal(manifest.reportHash, report.reportHash);
      assert.equal(manifest.reportDigest, digest(report));
      assert.deepEqual([...files.keys()].sort(), [
        'snapshot.json', 'origin.json', 'runtime.mjs', ...manifest.assets.map(a => 'resources/' + a),
        ...(includeCase ? ['case/input.json', 'case/report.json'] : []),
      ].sort());
      assert.ok(manifest.assets.some(p => p.endsWith('.wasm')));
      assert.ok(manifest.assets.some(p => p.includes('spec-packs/')));
      assert.ok(manifest.assets.some(p => p.includes('corpus')));
      assert.equal([...files.values()].some(b => Buffer.from(b).includes(marker)), includeCase);
      if (!includeCase) {
        for (const b of files.values()) {
          for (const text of [request.caseMaterials[0].text.slice(0, 20), request.caseMaterials[0].title]) {
            assert.equal(Buffer.from(b).includes(text), false);
          }
        }
        await assert.rejects(replay(withoutExecution, files), /原始论据包/);
      }
      await assert.rejects(replay(withoutExecution, files, { input: {} }), /原输入不符/);
      const key = encrypted !== includeCase ? randomBytes(18).toString('hex') : undefined;
      const bytes = await protect(packSnapshot(files), key);
      const hash = host.hash(bytes);
      assert.equal(checkContainer(bytes, hash), Boolean(key));
      const recovered = await openSnapshot(bytes, hash + '\n', key);
      const replayed = await replay(offline, recovered, includeCase ? {} : { input: request });
      assert.equal(replayed.matching, true);
      assert.equal(replayed.report.overall, overall);
      assert.equal(replayed.assets, manifest.assets.length);
      assert.equal(replayed.reportDigest, manifest.reportDigest);
      assert.equal(replayed.reportHash, report.reportHash);
    });
  }
}

test('多模型动态依赖按实际访问收集，漏掉任何一个 WASM 均拒绝，独立版本变化可见', async () => {
  const other = sample('elimination.');
  const combined = {
    ...input, claims: [...input.claims, { ...other.claims[0], id: 'c2' }],
    caseMaterials: [...input.caseMaterials, ...other.caseMaterials],
    quotes: [...input.quotes, ...other.quotes],
    logic: { op: 'or', args: [input.logic, { op: 'var', id: 'c2' }] },
  };
  const { files, manifest } = await capture(host, combined);
  const parts = manifest.assets.filter(p => p.endsWith('.wasm'));
  assert.ok(parts.length > 1);
  for (const p of parts) {
    const missing = new Map(files);
    missing.delete('resources/' + p);
    await assert.rejects(replay(withoutExecution, missing, { input: combined }), /缺少文件/);
  }
  const origin = { ...host.build.origin, applicationVersion: 'different-release' };
  const newer = { ...host, build: { ...host.build, origin, trusted: [...host.build.trusted, digest(origin)] } };
  const result = await replay(newer, files, { input: combined, current: true });
  assert.equal(result.current.matching, true);
  assert.equal(result.current.applicationVersion, 'different-release');
  assert.deepEqual(result.current.environmentChanged, ['applicationVersion']);
  assert.deepEqual(result.current.changed, []);
  assert.equal(result.current.reportHash, manifest.reportHash);
});

function replaceJson(files, name, fields) {
  const data = JSON.parse(decode(files.get(name)));
  return new Map(files).set(name, encode(JSON.stringify({ ...data, ...fields })));
}

test('复算前检查来源、程序、胶水、WASM、清单与完整原件，拒绝未声明文件', async () => {
  const files = full.files;
  const wrong = (name, edit) => replaceJson(files, name, edit);
  for (const [f, error] of [
    [wrong('origin.json', { applicationVersion: 'fake' }), /未受信任/],
    [wrong('snapshot.json', { version: 99 }), /清单/],
    [wrong('snapshot.json', { origin: badHash }), /发行来源/],
    [wrong('snapshot.json', { extra: '' }), /清单/],
    [wrong('snapshot.json', { assets: ['a', 'a'] }), /清单/],
    [wrong('case/report.json', { overall: 'rejected' }), /摘要不一致/],
    [wrong('case/input.json', { claims: [] }), /摘要不一致/],
    [new Map(files).set('case/note', encode('extra')), /清单以外/],
    [new Map(files).set('runtime.mjs', encode('invalid')), /程序摘要/],
  ]) await assert.rejects(replay(withoutExecution, f), error);
  for (const file of full.manifest.assets) {
    const f = new Map(files);
    const key = 'resources/' + file;
    const b = new Uint8Array(f.get(key));
    b[0] ^= 1;
    f.set(key, b);
    assert.throws(() => readSnapshot(f, host), /运行资源/);
  }
  const omitted = full.manifest.assets.find(p => p.endsWith('.wasm'));
  const incomplete = wrong('snapshot.json', { assets: full.manifest.assets.filter(p => p !== omitted) });
  incomplete.delete('resources/' + omitted);
  await assert.rejects(replay(offline, incomplete), /缺少运行分包/);
});

test('沿用旧 reportHash 不能掩盖完整报告、检查、前提或版本变化，错误的保存请求不生成文件', async () => {
  const forgedReport = { ...expected, overall: 'rejected' };
  await assert.rejects(capture(host, input, { expected: forgedReport }), /与提供的原报告不一致/);
  await assert.rejects(capture(host, input, { expectedHash: badHash }), /与提供的原报告不一致/);
  const fake = replaceJson(full.files, 'case/report.json', forgedReport);
  const misreported = replaceJson(fake, 'snapshot.json', {
    reportDigest: digest(forgedReport), checksDigest: badHash, factsDigest: badHash, versionsDigest: badHash,
  });
  await assert.rejects(replay(offline, misreported), /reportDigest.*checksDigest.*factsDigest.*versionsDigest/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(replay(withoutExecution, full.files, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(capture(host, input, { timeoutMs: 1 }), /超时/);
});

test('外部摘要校验先于解密，密码错误、空密码、破损归档和非法路径均不执行', async () => {
  const zip = packSnapshot(new Map([['runtime.mjs', encode('test')]]));
  const key = randomBytes(24).toString('hex');
  const bytes = await protect(zip, key);
  const hash = host.hash(bytes);
  await assert.rejects(openSnapshot(bytes, badHash), /外部文件摘要/);
  await assert.rejects(openSnapshot(bytes, hash), /在本机输入密码/);
  await assert.rejects(openSnapshot(bytes, hash, randomBytes(28).toString('hex')), /解密失败/);
  await assert.rejects(protect(zip, '   '), /不能为空/);
  const parts = zipSync({ 'case/input.json': encode('a'), 'case/other.json': encode('b') });
  const duplicate = Buffer.from(Buffer.from(parts).toString('latin1').replaceAll('case/other.json', 'case/input.json'), 'latin1');
  const oversize = Buffer.from(zip);
  oversize.writeUInt32LE(0x7fffffff, 22);
  oversize.writeUInt32LE(0x7fffffff, oversize.readUInt32LE(oversize.length - 6) + 24);
  for (const bad of [duplicate, oversize, parts, bytes, zip.slice(0, -1), zipSync({ '../snapshot.json': encode('x') }),
    zipSync({ 'resources/wasm/../file.mjs': encode('x') })]) assert.throws(() => unpackSnapshot(bad), /ZIP/);
});

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-snapshot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('CLI 不接受密码参数，不回显不存在的路径，无本机确认不写文件，离线复算不需要缓存', t => {
  const home = temporary(t);
  const env = { ...process.env, HOME: home, USERPROFILE: home, SIZHI_CACHE_DIR: home, SIZHI_CONFIG_DIR: home,
    SIZHI_OFFLINE: '1', SIZHI_BASE_URL: 'http://127.0.0.1:1/' };
  const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'cli/sizhi.mjs'), 'snapshot', ...args], {
    env, cwd: home, encoding: 'utf8', timeout: 45_000,
  });
  const marker = 'fixture-' + randomBytes(10).toString('hex');
  for (const args of [['save', file()], ['save', file(), '--password', marker],
    ['request', file()], ['request', file(), '--user-requested', '--path', marker],
    ['replay', marker, '--sha256', badHash]]) {
    const r = cli(...args);
    assert.equal(r.status, 2);
    assert.ok(!r.stderr.includes(marker) && !r.stderr.includes(home));
    assert.equal(r.stdout, '');
  }
  assert.deepEqual(fs.readdirSync(home), []);
  const name = path.join(home, 'fixture.sizhi.zip');
  const data = packSnapshot(full.files);
  const hash = writePair(name, data);
  assert.equal(fs.readFileSync(name + '.sha256', 'utf8').trim(), hash);
  const good = cli('replay', name, '--receipt', name + '.sha256', '--offline');
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).reportHash, expected.reportHash);
  const bad = cli('replay', name, '--sha256', badHash);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /外部文件摘要/);
  assert.equal(bad.stdout, '');
});

test('CLI 独占保存并分离 SHA-256，重名时不覆盖且撤回未完成的写入', t => {
  const dir = temporary(t);
  const name = path.join(dir, 'sample');
  const receipt = name + '.sha256';
  fs.writeFileSync(receipt, 'original');
  assert.throws(() => writePair(name, encode('blob')), /重名/);
  assert.deepEqual(fs.readdirSync(dir), ['sample.sha256']);
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'original');
  fs.unlinkSync(receipt);
  writePair(name, encode('first'));
  assert.throws(() => writePair(name, encode('second')), /重名/);
  assert.equal(fs.readFileSync(name, 'utf8'), 'first');
  if (process.platform !== 'win32') {
    for (const p of [name, receipt]) assert.equal(fs.statSync(p).mode & 0o777, 0o600);
  }
});

test('本机确认页拒绝错误票据、跨源请求、上传正文、重复生成，超时或取消不准备归档', async () => {
  let calls = 0;
  const base = {
    input, timeoutMs: 5000,
    prepare: async () => { calls++; return encode('fixture'); },
  };
  assert.equal(await requestConfirmation({ ...base, launch: async () => false }), 'unavailable');
  assert.equal(await requestConfirmation({ ...base, launch: async () => true, timeoutMs: 30 }), 'timeout');
  const cancel = new AbortController();
  assert.equal(await requestConfirmation({ ...base, signal: cancel.signal, launch: async () => {
    cancel.abort();
    return true;
  } }), 'cancelled');
  let check;
  const launch = done => async url => {
    const { hash, origin } = new URL(url);
    const call = async (path, opts = {}) => {
      const r = await fetch(origin + path, { method: 'POST', headers: {
        Origin: origin, Authorization: 'Bearer ' + hash.slice(1), ...opts.headers,
      }, body: opts.body });
      await r.arrayBuffer();
      return r.status;
    };
    check = (async () => {
      assert.equal(await requestConfirmation(base), 'unavailable');
      assert.equal(await call('/preview'), 200);
      assert.equal(await call('/done'), 409);
      assert.equal(await call('/full', { headers: { Origin: 'https://example.invalid' } }), 403);
      assert.equal(await call('/environment', { headers: { Authorization: 'Bearer invalid' } }), 403);
      assert.equal(await call('/environment', { body: 'no user fields here' }), 403);
      if (done) {
        assert.equal(await call('/environment'), 200);
        assert.equal(await call('/full'), 409);
      }
      assert.equal(await call(done ? '/done' : '/cancel'), 200);
    })();
    await check;
    return true;
  };
  const first = await requestConfirmation({ ...base, launch: launch(false) });
  await check;
  assert.equal(first, 'cancelled');
  assert.equal(calls, 0);
  const second = await requestConfirmation({ ...base, launch: launch(true) });
  await check;
  assert.equal(second, 'download_requested');
  assert.equal(calls, 1);
});

test('MCP 含七个只读工具，只有独立请求、明确意愿和报告指纹才能启动确认', async t => {
  let launches = 0;
  const server = createVerifierMcpServer('wasm', { resources: source, launchConfirmation: async () => { launches++; return false; } });
  const client = new Client({ name: 'snapshot-fixture', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const { tools } = await client.listTools();
  const readOnly = tools.filter(tool => tool.annotations?.readOnlyHint);
  assert.equal(readOnly.length, 7);
  assert.ok(readOnly.some(tool => tool.name === 'legal_read_report'));
  const name = 'legal_request_snapshot';
  assert.deepEqual(tools.filter(tool => !tool.annotations?.readOnlyHint).map(t => t.name), [name]);
  const request = { request: input, reportHash: expected.reportHash };
  const call = args => client.callTool({ name, arguments: args });
  const marker = 'sample-' + randomBytes(18).toString('hex');
  for (const extra of [{}, { userRequested: false }, { userRequested: true, reportHash: '' },
    { userRequested: true, path: marker }, { userRequested: true, password: marker }]) {
    const result = await call({ ...request, ...extra });
    assert.equal(result.isError, true);
    assert.ok(!JSON.stringify(result).includes(marker));
  }
  assert.equal(launches, 0);
  const response = await call({ ...request, userRequested: true });
  assert.equal(launches, 1);
  const data = JSON.parse(response.content[0].text);
  assert.equal(data.outcome, 'unavailable');
  assert.deepEqual(Object.keys(data).sort(), ['message', 'ok', 'outcome']);
});

test('区间字段排序不影响完整快照、环境快照或打回报告的逐字复算', async () => {
  const examples = [
    [{ unit: 'fen', gte: 18000, lte: 19000 }, '拟罚款金额为180元至190元。', 'established', 'pass'],
    [{ unit: 'fen', lte: 22000, gte: 18000 }, '拟罚款金额为180元至220元。', 'established', 'rejected'],
    [{ unit: 'fen', gt: 20000 }, '拟罚款金额超过200元。', 'negated', 'pass'],
    [{ unit: 'fen', lt: 20001, gt: 20000 }, '拟罚款金额大于200元且小于200.01元。', 'negated', 'rejected'],
  ];
  for (const [interval, text, conclusion, overall] of examples) {
    const request = {
      claims: [{ id: 'A', modelId: 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.spotAmount',
        args: [{ interval }], expectedConclusion: conclusion,
        evidence: [{ argIndex: 0, materialId: 'm', excerpt: text }] }],
      logic: { op: 'var', id: 'A' }, conclusion, caseMaterials: [{ id: 'm', text }],
    };
    const report = await runSelfCheck(request, original.getDeps);
    assert.equal(report.overall, overall);
    const reordered = structuredClone(request);
    reordered.claims[0].args[0].interval = Object.fromEntries(Object.entries(interval).reverse());
    assert.equal(digest(reordered), digest(request));
    const { files } = await capture(host, request, { includeCase: true, expected: report });
    const restored = await replay(offline, files);
    assert.equal(restored.reportDigest, digest(report));
    assert.equal(restored.report.textDiagnostic, report.textDiagnostic);
    const env = await capture(host, request, { includeCase: false, expected: report });
    const again = await replay(offline, env.files, { input: reordered });
    assert.equal(again.reportDigest, digest(report));
    assert.equal(again.reportHash, report.reportHash);
  }
});

test('完整输出不匹配时，诊断原因保持与归档后的字段顺序无关', async () => {
  const request = sample();
  request.claims[0].expectedResult = { z: 1, a: { y: 3, b: 2 } };
  const before = await runSelfCheck(request, original.getDeps);
  assert.equal(before.overall, 'rejected');
  request.claims[0].expectedResult = { a: { b: 2, y: 3 }, z: 1 };
  const after = await runSelfCheck(request, original.getDeps);
  assert.equal(digest(after), digest(before));
});
