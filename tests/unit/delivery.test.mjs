import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readyService, stopService } from '../../scripts/verify-runtime.mjs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { anchors, filesFor, inventoryPath, profiles } from '../../lib/resources/manifest.ts';
import { budgets, checkContents, checkSize, limitsFor, DeliveryError, deliveryDiagnostic, targets } from '../../scripts/delivery.ts';
import { extractLocalArchive, inspectArchiveHeaders, listLocalArchive, portableArchive } from '../../scripts/portable-archive.mjs';
import { fetchArtifacts, sha256File } from '../../scripts/fetch-artifacts.mjs';

// Minimal metadata for checking archive policy. No test substitutes a model execution.
const inventory = { files: Object.fromEntries(Object.entries(anchors)
  .flatMap(([component, list]) => list.map(file => [file, { component, bytes: 1 }]))) };
function entries(profile) {
  const executable = ['small', 'standard', 'full'].includes(profile);
  const prefix = executable ? 'resources/' : '';
  const list = executable ? ['sizhi', 'package-info.json', 'install.sh', 'install.ps1', 'LICENSE',
    'README-PACKAGE.txt', 'THIRD_PARTY_NOTICES.md', 'web-ui/index.html', 'SHA256SUMS', 'web-ui/assets/index.js'] : [];
  list.push(...filesFor(inventory, profile).map(name => prefix + name));
  list.push(profile === 'small' ? 'runtime-index.json' : prefix + inventoryPath);
  return new Map(list.map(name => [name, 1]));
}
const check = (profile, map) => checkContents(profile, map, inventory, 'sizhi');
const violation = (profile, reason) => e => e instanceof DeliveryError && e.profile === profile && e.reason === reason;

test('四种交付独立检查，资源缺失只影响扩展及包含它的完整包', () => {
  const summary = { profile: 'standard', extensions: {} };
  assert.deepEqual(targets(summary), ['small', 'standard', 'sqlite', 'z3', 'proof']);
  assert.deepEqual(targets(summary, 'standard'), ['standard']);
  assert.throws(() => targets(summary, 'full'));
  for (const profile of Object.keys(budgets)) {
    const map = entries(profile);
    const result = check(profile, map);
    assert.deepEqual(result.components, profiles[profile]);
    for (const [name] of map) {
      const missing = new Map(map);
      missing.delete(name);
      assert.throws(() => check(profile, missing), violation(profile, 'missing'));
    }
    for (const [name, reason] of [
      ['web-ui/assets/sqlite3.wasm', 'unexpected'], ['unrelated.bin', 'unexpected'],
      ['qa-data/input.json', 'qa'], ['resources/manifest.json', 'qa'], ['web-ui/precompute-full.json', 'qa'],
    ]) assert.throws(() => check(profile, new Map(map).set(name, 128)), violation(profile, reason));
    const sqlite = [...map.keys()].find(k => k.endsWith(anchors.sqlite[0]));
    if (sqlite) {
      assert.ok(['sqlite', 'full'].includes(profile));
      assert.throws(() => check(profile, new Map(map).set(sqlite, 2)), violation(profile, 'integrity'));
    } else {
      assert.ok(!['sqlite', 'full'].includes(profile));
      assert.throws(() => check(profile, new Map(map).set('resources/' + anchors.sqlite[0], 1)), violation(profile, 'unexpected'));
    }
  }
});

test('体积按原始字节判定，压缩包、展开文件和单 JSON 各有独立上限', () => {
  const unit = 1024 * 1024;
  for (const [profile, [zip, raw]] of Object.entries(budgets)) {
    checkSize(profile, zip * unit, raw * unit);
    assert.throws(() => checkSize(profile, zip * unit + 1, raw * unit), violation(profile, 'size'));
    assert.throws(() => checkSize(profile, zip * unit, raw * unit + 1), violation(profile, 'size'));
    const map = entries(profile);
    const key = profile === 'small' ? 'runtime-index.json' : [...map.keys()].find(k => k.endsWith(inventoryPath));
    check(profile, map.set(key, 8 * unit));
    assert.throws(() => check(profile, map.set(key, 8 * unit + 1)), violation(profile, 'size'));
  }
});

test('读取归档通过文件句柄，写入使用本地文件名，盘符不作远端主机', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '归档 测试-'));
  const archive = path.join(dir, '输入 文件.tar.gz');
  const destDir = path.join(dir, '安装 目标');
  const calls = [];
  const exec = childProcess.execFileSync;
  // Observe the real tar calls even on POSIX, where drive-letter parsing does not normally occur.
  const observer = t.mock.method(childProcess, 'execFileSync', (file, args, options) => {
    if (file === 'tar' && !args.includes('--version')) {
      const flag = args.find(arg => /^-[ctxv]+zf$/.test(arg));
      const name = args[args.indexOf(flag) + 1];
      const writing = flag === '-czf';
      const local = writing ? name === './' + path.basename(archive) : name === '-' && Number.isInteger(options.stdio[0]);
      calls.push([flag, local]);
    }
    return exec(file, args, options);
  });
  syncBuiltinESMExports();
  try {
    fs.mkdirSync(path.join(dir, 'model-data'));
    fs.writeFileSync(path.join(dir, 'model-data', 'models-index.json'), '{"upstreamCommit":"wrong"}');
    await portableArchive(archive, dir, ['model-data']);
    await assert.rejects(fetchArtifacts({ archive, destDir, sha256: sha256File(archive) }), /上游提交不一致/);
    assert.equal(fs.existsSync(destDir), false);
    assert.deepEqual(calls, ['-czf', '-tzf', '-tvzf', '-xzf'].map(flag => [flag, true]));
  } finally {
    observer.mock.restore();
    syncBuiltinESMExports();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('按名展开仅保留所选文件的原始字节，归档损坏时不回显本机路径', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tar-local-'));
  try {
    const archive = path.join(root, 'files.tar.gz');
    const target = path.join(root, 'target');
    fs.mkdirSync(target);
    const payload = Buffer.from([0, 255, 13, 10, 26, 10, 0]);
    fs.writeFileSync(path.join(root, 'input'), payload);
    fs.writeFileSync(path.join(root, 'other'), 'other');
    await portableArchive(archive, root, ['input', 'other']);
    // bsdtar can pad stdout after the gzip footer. Web imports reject trailing bytes.
    const bytes = fs.readFileSync(archive);
    const decoded = gunzipSync(bytes, { info: true });
    assert.equal(decoded.engine.bytesWritten, bytes.length);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    assert.deepEqual(Buffer.from(await new Response(stream).arrayBuffer()), decoded.buffer);
    extractLocalArchive(archive, target, ['input']);
    assert.deepEqual(fs.readdirSync(target), ['input']);
    assert.deepEqual(fs.readFileSync(path.join(target, 'input')), payload);
    fs.writeFileSync(archive, 'invalid');
    assert.throws(() => listLocalArchive(archive), error =>
      error.message.includes('无法处理本地归档') && !error.message.includes(root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('在解包前拒绝越界、重名、链接、截断、损坏的头和过量数据', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-test-'));
  try {
    const archive = path.join(root, 'example.tar.gz');
    for (const name of ['first', 'second']) fs.writeFileSync(path.join(root, name), name);
    await portableArchive(archive, root, ['first', 'second']);
    const index = await inspectArchiveHeaders(archive);
    assert.deepEqual(index.files, new Map([['first', 5], ['second', 6]]));
    assert.equal(index.bytes, 11);
    await assert.rejects(inspectArchiveHeaders(archive, 10), /体积/);
    const buffer = gunzipSync(fs.readFileSync(archive));
    async function deny(bytes) {
      fs.writeFileSync(archive, gzipSync(bytes));
      await assert.rejects(inspectArchiveHeaders(archive), /归档头/);
    }
    await deny(buffer.subarray(0, 520));
    const broken = Buffer.from(buffer);
    broken[12] ^= 1;
    await deny(broken);
    for (const [name, type] of [['../first', 48], ['/abs', 48], ['a\\b', 48], ['C:drive', 48],
      ['con.txt', 48], ['first', 48], ['FIRST', 48], ['link', 50], ['device', 51]]) {
      const bytes = Buffer.from(buffer);
      const header = bytes.subarray(1024, 1536);
      header.fill(0, 0, 100);
      header.write(name);
      header[156] = type;
      header.fill(32, 148, 156);
      const sum = header.reduce((total, n) => total + n, 0);
      header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
      await deny(bytes);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('成品服务由系统分配端口，等待完整一行且只接受本机地址与完整令牌', async () => {
  const emitter = new EventEmitter();
  const child = Object.assign(emitter, { exitCode: null, signalCode: null, stderr: new PassThrough() });
  const token = 'a'.repeat(48);
  const line = '[sizhi-serve] 已启动（仅监听本机回环）：';
  const input = child.stderr;
  let done = false;
  const ready = readyService(child, 2000).then(value => { done = true; return value; });
  input.write('unrelated http://127.0.0.1:13/?token=' + token + '\n');
  for (const origin of ['http://example.invalid:80', 'http://127.0.0.1:65536', 'http://127.0.0.1:0']) {
    input.write(line + origin + '/?token=' + token + '\n');
  }
  input.write(line + 'http://127.0.0.1:12/?token=aaa\n');
  input.write(line + 'http://127.0.0.1:4');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  input.write('2190/?token=' + token.slice(0, 10));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  input.write(token.slice(10) + '\r\n');
  assert.deepEqual(await ready, { address: 'http://127.0.0.1:42190', token });
  assert.equal(child.listenerCount('exit'), 0);
  assert.equal(child.listenerCount('error'), 0);
  input.end();
});

test('成品服务提前退出、启动失败和超时都结束等待并清理监听器', async () => {
  for (const event of ['exit', 'error', 'timeout', 'already']) {
    const child = Object.assign(new EventEmitter(), {
      exitCode: event === 'already' ? 1 : null, signalCode: null, stderr: new PassThrough(),
    });
    const ready = readyService(child, event === 'timeout' ? 10 : 2000);
    if (event === 'exit') {
      child.exitCode = 1;
      child.emit('exit', 1);
    }
    if (event === 'error') child.emit('error', new Error('sensitive-arguments'));
    const code = event === 'error' ? 'SERVICE_START' : event === 'timeout' ? 'ETIMEDOUT' : 'SERVICE_EXIT';
    await assert.rejects(ready, err => err.code === code && !err.message.includes('sensitive-arguments'));
    assert.equal(child.listenerCount('error'), 0);
    assert.equal(child.listenerCount('exit'), 0);
    await stopService(child);
    child.stderr.end();
  }
});

test('交付故障只记录已知异常代码和检查位置，去掉命令、路径、输出与未知标记', () => {
  const inner = Object.assign(new Error('private arguments'), { code: 'ECONNRESET' });
  const failure = Object.assign(new Error('private output', { cause: inner }), { code: 'SENSITIVE_CODE' });
  const location = new URL('../../scripts/verify-exe.mjs', import.meta.url);
  failure.stack = ['Error: private message', '    at test (' + location.href + ':347:20)',
    '    at test (' + new URL('./personal.ts', location).href + ':5:2)', '    at run (node:internal/example:45:22)'].join('\n');
  assert.equal(deliveryDiagnostic(failure), 'ECONNRESET / verify-exe.mjs:347');
  assert.equal(deliveryDiagnostic({ code: 'SECRET', stack: 'not a stack' }), 'verification');
  assert.equal(deliveryDiagnostic('raw child output'), 'verification');
  assert.match(deliveryDiagnostic(new DeliveryError('sqlite', 'integrity')), /^sqlite\.integrity\b/);
  assert.doesNotMatch(deliveryDiagnostic(new DeliveryError('private', 'sensitive')), /private|sensitive/);
});


test('仅分包证明与含该组件的完整离线包增加预算，旧版和其他规格保留原限额', () => {
  const unit = 2 ** 20;
  const first = { small:[64,192], standard:[200,768], full:[246,824], sqlite:[40,45], proof:[12,18], z3:[14,32] };
  for (const [profile, [zip, raw]] of Object.entries(first)) {
    assert.deepEqual(limitsFor(profile, false),[zip,raw]);
    if (profile !== 'full' && profile !== 'proof') assert.deepEqual(limitsFor(profile, true),[zip,raw]);
    assert.throws(() => checkSize(profile, zip*unit+1, raw*unit, false), violation(profile, 'size'));
    assert.throws(() => checkSize(profile, zip*unit, raw*unit+1, false), violation(profile, 'size'));
  }
  assert.equal(budgets.full[1], first.full[1]);
  assert.equal(budgets.full[0]-first.full[0], budgets.proof[0]-first.proof[0]);
  checkSize('proof', 96*unit, 97*unit, true);
  assert.throws(() => checkSize('proof', 96*unit, 97*unit, false), violation('proof','size'));
});
