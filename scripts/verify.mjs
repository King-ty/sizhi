#!/usr/bin/env node
// One-shot local verification gate.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'node_modules/.bin');
const ENV = {
  ...process.env,
  PATH: `${process.env.PATH || ''}${path.delimiter}${path.join(os.homedir(), '.elan', 'bin')}`,
  PYTHONDONTWRITEBYTECODE: '1',
};

function run(cmd, args) {
  console.log(`\n[verify] $ ${path.basename(cmd)} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd: ROOT, env: ENV, stdio: 'inherit' });
}

const unitFiles = fs.readdirSync(path.join(ROOT, 'tests/unit'))
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => path.join('tests/unit', f))
  .sort();

run(process.execPath, ['scripts/prepare-vendor.mjs']);
run(process.execPath, ['scripts/check-source-privacy.mjs', '--history']);
run(path.join(BIN, 'tsc'), ['--noEmit']);
run(path.join(BIN, 'oxlint'), ['--deny-warnings']);
run(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', ...unitFiles]);
run(process.execPath, ['--experimental-strip-types', '--no-warnings', 'scripts/smoke-bridge.mjs']);
run(process.execPath, ['--experimental-strip-types', '--no-warnings', 'scripts/check-wasm-native.mjs']);
run('npm', ['run', 'build']);
run(process.execPath, ['--experimental-strip-types', '--no-warnings', 'cli/verify.mjs', 'selfcheck', 'skills/legal-verifier/examples/selfcheck.example.json', '--compact']);

// CLI rejected example must exit with code 1 and overall rejected.
const rejectExample = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.reject.example.json');
if (fs.existsSync(rejectExample)) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'cli/verify.mjs', 'selfcheck', rejectExample, '--compact'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 1) throw new Error(`打回示例应以退出码 1 结束，实际 ${r.status}：${r.stderr}`);
  const parsed = JSON.parse(r.stdout);
  if (parsed.overall !== 'rejected' || !Array.isArray(parsed.checks) || !parsed.checks.some((c) => !c.ok && c.help)) {
    throw new Error('打回示例输出不符合 rejected + help 契约');
  }
  console.log('[verify] 打回示例退出码 1 且 overall=rejected 符合预期。');
}

const builtArtifacts = [
  'dist-web/index.html',
  'dist-web/model-data/manifest.json',
  'dist-web/model-data/summary.json',
  'dist-web/model-data/catalog.json',
  'dist-web/model-data/corpus-bundle.json',
  'dist-web/model-data/corpus-registry.json',
  'dist-web/wasm/bridge_models.wasm',
  'dist-web/wasm/bridge_models.mjs',
  'dist-web/wasm/wasm-packs.json',
  'dist-web/wasm-z3/z3_bridge.wasm',
  'dist-web/wasm-z3/z3_bridge.mjs',
];
for (const rel of builtArtifacts) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) throw new Error(`构建产物缺失：${rel}`);
  if (fs.statSync(p).size === 0) throw new Error(`构建产物为空：${rel}`);
}
if (fs.existsSync(path.join(ROOT, 'dist-web/wasm-z3/z3-built.wasm'))) {
  throw new Error('dist-web 中不应包含 pthread 版 z3-built.wasm');
}
console.log('\n[verify] 全部通过（类型、lint、单测、隐私历史检查、引文与哈希核对、原生/WASM 全量向量对拍与 Lean 公式对拍、CLI 通过与打回示例、Vite 静态构建）。');
