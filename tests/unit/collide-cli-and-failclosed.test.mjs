import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCorpusRegistry } from '../../scripts/build-corpus-packs.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('CLI collide 内置 3 个虚构示例（含冲突与无冲突）结果符合预期且经真实模型复核', () => {
  const r = spawnSync(process.execPath, [
    '--experimental-strip-types', '--no-warnings',
    path.join(ROOT, 'cli/sandbox.mjs'), 'collide', '--json',
  ], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.examples.length, 3);
  assert.ok(out.examples.every((e) => e.ok));
  assert.ok(out.examples.some((e) => e.conflictCount > 0 && e.evidenceLevel === 'counterexample-confirmed'));
  assert.ok(out.examples.some((e) => e.conflictCount === 0 && e.evidenceLevel === 'exhaustive'));
});

test('语料哈希被人为改坏时全语料分包构建如期 fail-closed 报错（正常样例可打包）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-corpus-test-'));
  try {
    const subRoot = path.join(tmp, 'sub');
    const artDir = path.join(subRoot, 'corpus', 'national', 'cn_test', 'articles');
    fs.mkdirSync(artDir, { recursive: true });
    const content = '# 第一条\n\n这是用于测试的虚构法条文本。\n';
    fs.writeFileSync(path.join(artDir, '第001条.md'), content, 'utf8');
    const goodHash = crypto.createHash('sha256').update(content).digest('hex');

    fs.writeFileSync(path.join(subRoot, 'corpus', 'national', 'cn_test', 'source.json'), JSON.stringify([
      { law_id: 'cn_test', title_zh: '虚构测试法', files_sha256: { '第001条.md': goodHash } },
    ]), 'utf8');

    // Valid build first.
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const reg = buildCorpusRegistry(subRoot, { commit: 'test-commit' }, outDir);
    assert.equal(reg.laws.length, 1);
    assert.equal(fs.existsSync(path.join(outDir, reg.laws[0].pack)), true);

    // Now tamper the expected hash in source.json to simulate corrupted/mismatched corpus.
    fs.writeFileSync(path.join(subRoot, 'corpus', 'national', 'cn_test', 'source.json'), JSON.stringify([
      { law_id: 'cn_test', title_zh: '虚构测试法', files_sha256: { '第001条.md': '0'.repeat(64) } },
    ]), 'utf8');
    assert.throws(() => buildCorpusRegistry(subRoot, { commit: 'test-commit' }, outDir), /fail-closed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
