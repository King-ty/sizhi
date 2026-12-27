import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { LocalFsSource, CachedHttpSource } from '../../adapters/node-resource-sources.ts';
import { FetchResourceSource, MemoryCachedResourceSource, resolveHttpUrl } from '../../adapters/resource-sources.ts';
import { normalizeRelPath } from '../../lib/bridge/resource-source.ts';

test('normalizeRelPath / LocalFsSource 拒绝绝对路径与 .. 路径穿越', () => {
  assert.equal(normalizeRelPath('./model-data//models-index.json'), 'model-data/models-index.json');
  assert.throws(() => normalizeRelPath('../secret'), /..|相对/);
  assert.throws(() => normalizeRelPath('/etc/passwd'), /相对/);
  assert.throws(() => new LocalFsSource('/tmp').pathFor('../outside.json'), /相对|越界/);
});

test('CachedHttpSource：首次联网拉取校验 SHA-256 并原子写缓存，二次命中缓存不再发请求，--offline 可读缓存/拒绝未命中', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-chs-'));
  try {
    const body = Buffer.from(JSON.stringify({ format: 'test', values: [1, 2, 3] }), 'utf8');
    const sha = crypto.createHash('sha256').update(body).digest('hex');
    let fetchCalls = 0;
    const fetchFn = async () => {
      fetchCalls += 1;
      return { ok: true, status: 200, json: async () => JSON.parse(body.toString('utf8')), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
    };
    const cacheDir = path.join(root, 'cache');
    const online = new CachedHttpSource({
      baseUrl: 'https://example.invalid/sizhi/',
      cacheDir,
      fetchFn,
      hashes: { 'model-data/a.json': sha },
    });

    const j1 = await online.readJson('model-data/a.json');
    assert.equal(j1.values[2], 3);
    assert.equal(fetchCalls, 1);

    const j2 = await online.readJson('model-data/a.json');
    assert.equal(j2.values[2], 3);
    assert.equal(fetchCalls, 1, '命中已验证缓存不得重复联网下载');

    const offline = new CachedHttpSource({ baseUrl: 'https://example.invalid/sizhi/', cacheDir, offline: true });
    const j3 = await offline.readJson('model-data/a.json');
    assert.equal(j3.values[2], 3);
    await assert.rejects(() => offline.readJson('model-data/missing.json'), /--offline.*未命中/);

    // 磁盘缓存被篡改后校验失败，离线模式拒绝读取
    const cachedFile = path.join(cacheDir, 'model-data/a.json');
    fs.writeFileSync(cachedFile, 'tampered');
    await assert.rejects(() => offline.readJson('model-data/a.json'), /未命中/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CachedHttpSource：SHA-256 不匹配（fail-closed）拒绝返回也不写缓存', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-chs-bad-'));
  try {
    const body = Buffer.from('{"ok":true}', 'utf8');
    const s = new CachedHttpSource({
      baseUrl: 'https://example.invalid/',
      cacheDir: path.join(root, 'c'),
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) }),
      hashes: { 'model-data/bad.json': '0'.repeat(64) },
    });
    await assert.rejects(() => s.readJson('model-data/bad.json'), /SHA-256 校验失败/);
    assert.equal(fs.existsSync(path.join(root, 'c/model-data/bad.json')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('FetchResourceSource 与 MemoryCachedResourceSource：URL 拼接、JSON/字节读取与缓存复用', async () => {
  assert.equal(resolveHttpUrl('https://example.com/base/', 'model-data/a.json'), 'https://example.com/base/model-data/a.json');
  const urls = [];
  const fetchFn = async (u) => {
    urls.push(u);
    return { ok: true, status: 200, json: async () => ({ u }), arrayBuffer: async () => new TextEncoder().encode('abc').buffer };
  };
  const f = new FetchResourceSource({ baseUrl: 'https://example.com/base', fetchFn });
  await f.readJson('model-data/x.json');
  assert.deepEqual(urls, ['https://example.com/base/model-data/x.json']);

  let innerCalls = 0;
  const cached = new MemoryCachedResourceSource({
    inner: { name: 'mem', readJson: async () => ({ n: ++innerCalls }), readBytes: async () => new Uint8Array([1, 2]) },
    maxEntries: 4,
  });
  const a = await cached.readJson('a.json');
  const b = await cached.readJson('a.json');
  assert.equal(a.n, 1);
  assert.equal(b.n, 1);
  assert.equal(innerCalls, 1);
});
