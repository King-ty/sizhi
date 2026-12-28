import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { runVerifyCli } from '../../cli/verify.mjs';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';

const root = path.resolve(import.meta.dirname, '../..');
const example = name => path.join(root, 'skills/legal-verifier/examples', `selfcheck.${name}example.json`);
const pass = example('');
const reject = example('reject.');
const run = (...args) => spawnSync(process.execPath, ['cli/sizhi.mjs', ...args, '--offline', '--compact'],
  { cwd: root, encoding: 'utf8', maxBuffer: 4_000_000 });

test('八份自证交替使用同名材料，逐项与单文件报告完整一致，同进程索引只读取一次', async () => {
  const a = run('selfcheck', pass);
  const b = run('verify', reject);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 1, b.stderr);
  const singles = [JSON.parse(a.stdout), JSON.parse(b.stdout)];
  const files = Array.from({ length: 8 }, (_, i) => [pass, reject][i % 2]);
  class CountReads extends LocalFsSource {
    reads = new Map();
    async readJson(rel) {
      this.reads.set(rel, 1 + (this.reads.get(rel) ?? 0));
      return super.readJson(rel);
    }
  }
  const resources = new CountReads(path.join(root, 'public'));
  let output = '';
  const code = await runVerifyCli(['verify', ...files], {
    bridgeOpts: { resources }, stdout: { write(s) { output += s; } },
  });
  const result = JSON.parse(output);
  assert.equal(code, 1);
  assert.equal(result.format, 'sizhi-selfcheck-batch');
  assert.equal(result.version, 1);
  assert.deepEqual(result.totals, { pass: 4, rejected: 4, error: 0 });
  assert.equal(result.exitCode, code);
  assert.deepEqual(result.results, files.map((file, index) => ({
    index, source: path.basename(file), status: singles[index % 2].overall,
    exitCode: index % 2, report: singles[index % 2],
  })));
  for (const name of ['model-data/models-index.json', 'model-data/corpus-registry.json', 'wasm/wasm-packs.json']) {
    assert.equal(resources.reads.get(name), 1, name);
  }
});

test('全通过为零，文本逐份编号，管道不能夹带文件', () => {
  const success = run('selfcheck', pass, pass);
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(JSON.parse(success.stdout).totals, { pass: 2, rejected: 0, error: 0 });
  const text = run('verify', pass, reject, '--text');
  assert.equal(text.status, 1);
  assert.match(text.stdout, /\[1\/2\].* · pass[\s\S]*\[2\/2\].* · rejected/);
  for (const cmd of ['cli/sizhi.mjs', 'cli/verify.mjs']) {
    const mix = spawnSync(process.execPath, [cmd, 'selfcheck', pass, '--stdin'], { cwd: root, encoding: 'utf8' });
    assert.equal(mix.status, 2);
    assert.equal(mix.stdout, '');
    assert.match(mix.stderr, /--stdin 不能/);
  }
});
