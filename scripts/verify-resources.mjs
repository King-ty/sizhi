#!/usr/bin/env node
// Exercise installation in disposable directories, with no project/public or user-cache fallback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkResources, localInventory, requireFiles } from '../adapters/node-resource-inventory.ts';
import { filesFor, inventoryPath, profileName } from '../lib/resources/manifest.ts';
import { fetchArtifacts, installModelDataFromStage } from './fetch-artifacts.mjs';
import { currentRelease } from './runtime-hashes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-check-install-'));
const stage = path.join(ROOT, 'public');
const profile = profileName(process.argv.includes('--full') ? 'full' : 'developer');

/**
 * @param {string} dir
 * @param {import('../lib/resources/manifest.ts').Profile} kind
 */
function offlineCheck(dir, kind) {
  return execFileSync(process.execPath, ['--experimental-strip-types', '--import', './deny.mjs',
    path.join(ROOT, 'scripts/prepare-vendor.mjs'), '--dir', dir, '--profile', kind],
  { cwd: tmp, stdio: 'pipe', env: { ...process.env, HOME: tmp, USERPROFILE: tmp, SIZHI_CACHE_DIR: path.join(tmp, 'cache') } });
}

try {
  fs.writeFileSync(path.join(tmp, 'deny.mjs'), [
    "import net from 'node:net';",
    'const deny = () => process.exit(29);',
    'globalThis.fetch = deny;',
    'net.Socket.prototype.connect = deny;',
  ].join('\n'));
  const destDir = path.join(tmp, 'resources');
  const options = { stageDir: stage, destDir, ...currentRelease };
  const m = installModelDataFromStage({ ...options, profile });
  const required = filesFor(m, profile);
  assert.equal(checkResources(destDir, profile).identity, m.identity);
  assert(!fs.existsSync(path.join(destDir, 'qa-data')));
  for (const relative of required) {
    const file = path.join(destDir, relative);
    fs.renameSync(file, file + '.hidden');
    try {
      assert.throws(() => requireFiles(destDir, required), e => e instanceof Error && e.message.includes(relative));
    } finally { fs.renameSync(file + '.hidden', file); }
  }
  console.log(`[resources] ${profile} 全部 ${required.length} 个必需文件逐一移除，全部被拒绝。`);
  /** @type {[import('../lib/resources/manifest.ts').Extension, string][]} */
  const faults = [['sqlite', 'model-data/search-sqlite/sqlite3.wasm'], ['z3', 'wasm-z3/z3_bridge.wasm']];
  if (profile === 'full') faults.push(['proof', 'proof/index.json']);
  for (const [component, file] of faults) {
    const full = path.join(destDir, file);
    fs.renameSync(full, full + '.hidden');
    try {
      for (const blocked of [component, profile]) assert.throws(() => checkResources(destDir, blocked), e => e instanceof Error && e.message.includes(file));
      offlineCheck(destDir, 'standard');
      offlineCheck(path.join(tmp, 'empty'), 'small');
    } finally { fs.renameSync(full + '.hidden', full); }
  }
  const standard = path.join(tmp, 'standard');
  const clean = installModelDataFromStage({ ...options, stageDir: destDir, destDir: standard, profile: 'standard' });
  assert(!fs.existsSync(path.join(standard, 'wasm-z3')));
  assert(!fs.existsSync(path.join(standard, 'proof')));
  assert(!fs.existsSync(path.join(standard, 'model-data/search-sqlite')));
  offlineCheck(standard, 'standard');
  const part = required.find(f => f.startsWith('model-data/spec-packs/'));
  assert.ok(part);
  fs.appendFileSync(path.join(destDir, part), 'x');
  assert.throws(() => installModelDataFromStage({ ...options, stageDir: destDir, destDir: standard, profile: 'standard' }), /摘要/);
  assert.equal(checkResources(standard, 'standard').identity, clean.identity);
  fs.rmSync(path.join(standard, inventoryPath));
  assert.throws(() => localInventory(standard), /resource-hashes/);
  assert(!fs.existsSync(path.join(tmp, 'cache')));
  console.log('[resources] 标准版无扩展、无网、无缓存可用。损坏输入未覆盖原版本。');

  const report = process.argv.indexOf('--report');
  if (report >= 0) {
    const file = process.argv[report + 1];
    if (!file) throw new Error('缺少 --report 文件名。');
    fs.writeFileSync(file, JSON.stringify({ profile, required: required.length, missingDetected: required.length,
      isolated: faults.map(([component]) => component), preserved: true, offlineConnections: 0 }), { flag: 'wx' });
  }

  const pinned = process.argv.indexOf('--pinned');
  if (pinned >= 0) {
    const archive = process.argv[pinned + 1];
    if (!archive) throw new Error('--pinned 需要已下载的锁定归档文件。');
    const legacy = path.join(tmp, 'pinned');
    await fetchArtifacts({ archive, destDir: legacy, profile: 'legacy' });
    const old = checkResources(legacy, 'legacy', currentRelease);
    console.log(`[resources] 锁定包的原有模型和语料 ${old.stats.models}/${old.stats.corpusFiles}。`);
    try {
      await fetchArtifacts({ archive, destDir: legacy, profile: 'standard' });
      offlineCheck(legacy, 'standard');
      console.log('[resources] 当前锁定包可用于标准版。');
    } catch (error) {
      if (!(error instanceof Error) || !/缺少必需资源|清单缺少必需项/.test(error.message)) throw error;
      assert.equal(localInventory(legacy).identity, old.identity);
      console.log(`[resources] 锁定包不可用于标准版，已阻止切换。${error.message}`);
    }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
