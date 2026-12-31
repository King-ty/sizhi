import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { replenish } from '../../cli/runtime-install.mjs';
import { CatalogSource } from '../../adapters/node-catalog-source.ts';
import { contentKey } from '../../adapters/node-resource-usage.ts';
import { localInventory, saveInventory } from '../../adapters/node-resource-inventory.ts';
import { componentDetails, inventoryIdentity, inventoryPath } from '../../lib/resources/manifest.ts';
import { planUpdates } from '../../lib/resources/updates.ts';

const file = i => `model-data/spec-packs/spec-pack-${i}.json`;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function corpus(revision) {
  const target = localInventory('public');
  const bytes = new Map();
  for (let i = 0; i < 51; i++) {
    const content = Buffer.from(JSON.stringify({ sample: i, revision: i < 8 || i === 50 ? revision : 0 }));
    const name = file(i);
    target.files[name].bytes = content.length;
    target.hashes[name] = digest(content);
    bytes.set(name, content);
  }
  target.components = componentDetails(target.files);
  target.identity = inventoryIdentity(target);
  return { target, bytes };
}
function environment(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-used-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let data = corpus(0);
  const requests = [];
  const opts = {
    cacheDir: path.join(root, 'local'), baseUrl: 'https://example.invalid/mirror/',
    fetchFn: async url => {
      const name = new URL(url).pathname.replace(/^\/mirror\//, '');
      requests.push(name);
      return new Response(name === inventoryPath ? JSON.stringify(data.target) : data.bytes.get(name));
    },
  };
  return { root, opts, requests, change: next => { data = next; requests.length = 0; } };
}

test('50 个已用资源中仅更新 8 个，未用分包即使发生变化也不下载，旧任务仍读旧内容', async t => {
  const { opts, requests, change } = environment(t);
  const original = new CatalogSource(opts);
  for (let i = 0; i < 50; i++) await original.readBytes(file(i));
  const history = original.usage.list();
  assert.equal(history.length, 50);
  assert.deepEqual(Object.keys(history[0]).sort(), ['digest', 'file', 'schema', 'upstreamCommit']);
  const next = corpus(1);
  change(next);
  const source = new CatalogSource({ ...opts, refresh: true });
  const result = await source.updateUsed();
  assert.equal(result.reused.length, 42);
  assert.equal(result.updated.length, 8);
  assert.equal(result.failed.length, 0);
  assert.deepEqual(requests.sort(), [inventoryPath, ...Array.from({ length: 8 }, (_, i) => file(i))].sort());
  const oldFile = path.join(opts.cacheDir, contentKey(file(0), (await original.inventory()).hashes[file(0)]));
  const current = path.join(opts.cacheDir, contentKey(file(0), next.target.hashes[file(0)]));
  assert.equal((await original.readJson(file(0))).revision, 0);
  assert.ok(fs.existsSync(oldFile));
  assert.ok(fs.existsSync(current));
  original.release();
  assert.equal(fs.existsSync(oldFile), false);
  assert.equal(fs.existsSync(oldFile + '.sizhi-meta.json'), false);
  assert.ok(fs.existsSync(current));
  assert.equal((await new CatalogSource({ ...opts, offline: true }).readJson(file(0))).revision, 1);
  assert.equal((await source.updateUsed()).updated.length, 0);
  assert.equal(requests.length, 9);
});

test('换源先确认目标清单，再跨源复用相同内容。损坏缓存拒绝离线命中，旧清单不能代替目标', async t => {
  const { opts, requests, change } = environment(t);
  const old = new CatalogSource(opts);
  await old.readBytes(file(12));
  await old.readBytes(file(2));
  const next = corpus(1);
  change(next);
  const other = { ...opts, baseUrl: 'https://other.invalid/mirror/' };
  await assert.rejects(new CatalogSource({ ...other, offline: true }).readJson(file(2)), /授权/);
  assert.equal(requests.length, 0);
  const fresh = new CatalogSource(other);
  await fresh.readBytes(file(12));
  assert.deepEqual(requests, [inventoryPath]);
  assert.equal((await fresh.readJson(file(2))).revision, 1);
  assert.deepEqual(requests, [inventoryPath, file(2)]);
  const key = contentKey(file(2), next.target.hashes[file(2)]);
  const damaged = path.join(opts.cacheDir, key);
  fs.writeFileSync(damaged, 'wrong');
  const meta = damaged + '.sizhi-meta.json';
  fs.writeFileSync(meta, JSON.stringify({ size: 5, sha256: digest('wrong') }));
  await assert.rejects(new CatalogSource({ ...other, offline: true }).readJson(file(2)), /授权/);
  assert.equal(requests.length, 2);
  assert.equal((await fresh.readJson(file(2))).revision, 1);
  assert.equal(requests.length, 3);
  await assert.rejects(new CatalogSource({ ...other, offline: true, identity: '0'.repeat(64) }).readJson(file(2)), /授权/);
  next.target.version = 1;
  await assert.rejects(new CatalogSource({ ...other, refresh: true }).inventory(), /版本/);
  assert.equal((await new CatalogSource({ ...other, offline: true }).readJson(file(2))).revision, 1);
});

test('离线目录导入不联网，可信摘要、来源版本和组件范围均受约束', async t => {
  const { root, opts, requests, change } = environment(t);
  const old = new CatalogSource(opts);
  await old.readBytes(file(1));
  const next = corpus(2);
  change(next);
  const dir = path.join(root, 'external');
  saveInventory(dir, next.target);
  const run = id => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'cli/sizhi.mjs', 'resources', 'update',
    '--from-dir', dir, '--cache-dir', opts.cacheDir, '--base-url', opts.baseUrl, '--identity', id, '--offline', '--json'], { encoding: 'utf8' });
  assert.equal(run('0'.repeat(64)).status, 2);
  assert.deepEqual(JSON.parse(run(next.target.identity).stdout).failed, [file(1)]);
  fs.mkdirSync(path.dirname(path.join(dir, file(1))), { recursive: true });
  fs.writeFileSync(path.join(dir, file(1)), next.bytes.get(file(1)));
  const imported = run(next.target.identity);
  assert.equal(imported.status, 0, imported.stderr);
  assert.deepEqual(JSON.parse(imported.stdout).updated, [file(1)]);
  assert.equal((await new CatalogSource({ ...opts, offline: true }).readJson(file(1))).revision, 2);
  assert.deepEqual(requests, []);
  const extension = 'wasm-z3/z3_bridge.wasm';
  const plan = planUpdates(next.target, [{ file: extension, digest: '0'.repeat(64), upstreamCommit: 'old', schema: 1 }]);
  assert.deepEqual(plan.skipped, [extension]);
});

test('第八个分包失败后有 7/8 持久进度，只补缺少的一包，重试与网络授权互不干扰', async t => {
  const { root, opts, requests, change } = environment(t);
  const old = new CatalogSource(opts);
  for (let i = 0; i < 8; i++) await old.readBytes(file(i));
  const next = corpus(1);
  change(next);
  const source = new CatalogSource({ ...opts, target: next.target, fetchFn: url => {
    if (requests.length === 7) { requests.push(new URL(url).pathname.slice(8)); throw new Error('offline'); }
    return opts.fetchFn(url);
  } });
  const result = await replenish(root, source);
  assert.equal(result.completed, 7);
  assert.equal(result.total, 8);
  assert.equal(requests.length, 8);
  assert.deepEqual(result.remaining, [requests[7]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.updates.json'), 'utf8')), result);
  requests.length = 0;
  const offline = new CatalogSource({ ...opts, target: next.target, offline: true });
  const needsApproval = await replenish(root, offline);
  assert.ok(needsApproval.authorization);
  assert.deepEqual(needsApproval.remaining, result.remaining);
  assert.equal(requests.length, 0);
  const available = new CatalogSource({ ...opts, target: next.target });
  assert.equal((await available.readJson(result.remaining[0])).revision, 1);
  assert.deepEqual(requests, result.remaining);
  const final = await replenish(root, available);
  assert.equal(final.completed, 8);
  assert.deepEqual(final.remaining, []);
  assert.equal(requests.length, 1);
  assert.equal((await old.readJson(file(0))).revision, 0);
});
