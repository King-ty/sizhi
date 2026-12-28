import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { localInventory, checkResources, saveInventory, resourceFile } from '../../adapters/node-resource-inventory.ts';
import {
  componentOf, componentStatus, filesFor, inventoryIdentity, readInventory, selectInventory,
} from '../../lib/resources/manifest.ts';
import { switchStages } from '../../scripts/stage-resources.mjs';
import { currentRelease } from '../../scripts/runtime-hashes.mjs';
import { assertPortableBytes } from '../../scripts/release-privacy.mjs';

test('发行清单区分声明、安装和加载，标准版不携带扩展', () => {
  const m = localInventory('public', currentRelease);
  const base = selectInventory(m, 'standard');
  assert.ok(m.stats.models >= m.stats.linked && m.stats.linked > 0);
  assert.ok(m.stats.corpusFiles > m.stats.laws && m.stats.laws > 0);
  assert.ok(m.stats.wasmPacks > 0);
  assert.equal(filesFor(m, 'small').length, 0);
  assert.ok(Object.keys(base.files).every(f => !['sqlite', 'z3', 'proof'].includes(componentOf(f))));
  assert.throws(() => filesFor(base, 'full'), /search-sqlite.*wasm-z3.*proof/);
  const status = componentStatus(m, new Set(filesFor(base, 'standard')), new Set(['models']));
  assert.deepEqual(status.find(s => s.component === 'z3'), { component: 'z3', offered: true, installed: false, loaded: false, requires: ['wasm'] });
  assert.ok(status.find(s => s.component === 'models').loaded);
  assert.equal(status.find(s => s.component === 'wasm').loaded, false);
});

test('拒绝清单篡改、外部身份不匹配、非法路径和遗漏引用', (t) => {
  const m = localInventory('public', currentRelease);
  const original = m.identity;
  assert.throws(() => readInventory({ ...m, version: 1 }), /版本/);
  assert.throws(() => readInventory(m, { upstreamCommit: 'other' }), /上游/);
  m.applicationVersion += '.1';
  assert.throws(() => readInventory(m), /摘要/);
  m.identity = inventoryIdentity(m);
  assert.throws(() => readInventory(m, { identity: original }), /摘要/);
  for (const file of ['wasm/../qa-data/a.wasm', 'wasm/a\\b.mjs', '/root', 'model-data/manifest.json', 'model-data/precompute-x.json', 'proof/../x.json']) {
    assert.throws(() => componentOf(file));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-inventory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sqlite = selectInventory(m, 'sqlite');
  const name = 'model-data/search-sqlite/models-fts.sqlite.gz';
  fs.cpSync('public/model-data/search-sqlite', path.join(dir, 'model-data/search-sqlite'), { recursive: true });
  delete sqlite.files[name];
  delete sqlite.hashes[name];
  sqlite.components.sqlite.files--;
  sqlite.components.sqlite.bytes -= fs.statSync(path.join(dir, name)).size;
  sqlite.identity = inventoryIdentity(sqlite);
  saveInventory(dir, sqlite);
  assert.throws(() => checkResources(dir, 'sqlite'), /引用/);
  if (process.platform !== 'win32') {
    fs.unlinkSync(path.join(dir, name));
    fs.symlinkSync(path.resolve('public', name), path.join(dir, name));
    assert.throws(() => resourceFile(dir, name), /符号链接/);
  }
});

test('切换中途异常时恢复前一组完整目标', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-swap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pairs = ['a', 'b'].map(k => [path.join(dir, 'new-' + k), path.join(dir, 'old-' + k)]);
  for (const [src, dst] of pairs) {
    fs.writeFileSync(src, 'new');
    fs.writeFileSync(dst, 'old');
  }
  assert.throws(() => switchStages(pairs, (a, b) => {
    if (a === pairs[1][0]) throw new Error('busy');
    fs.renameSync(a, b);
  }), /busy/);
  for (const [, dst] of pairs) assert.equal(fs.readFileSync(dst, 'utf8'), 'old');
});

test('交付扫描拒绝个人路径与凭据且不在错误中回显', () => {
  for (const marker of [['', 'Users', 'synthetic', 'source.h'].join('/'), 'gh' + 'p_' + 'x'.repeat(39)]) {
    assert.throws(() => assertPortableBytes(Buffer.from(marker), 'sample.wasm'), err => !err.message.includes(marker));
  }
});
