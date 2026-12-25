#!/usr/bin/env node
// One-shot local verification gate (mirrors LifeLog's npm run verify idea).

import { execFileSync } from 'node:child_process';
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
run(process.execPath, ['--experimental-strip-types', '--test', ...unitFiles]);
run(process.execPath, ['--experimental-strip-types', 'scripts/smoke-bridge.mjs']);
run(process.execPath, ['scripts/check-wasm-native.mjs']);
run('npm', ['run', 'build']);
run('npm', ['run', 'verify:claim', '--', 'verify', 'skills/legal-verifier/examples/claim.example.json', '--compact']);

const builtArtifacts = [
  'dist-web/index.html',
  'dist-web/model-data/manifest.json',
  'dist-web/model-data/corpus-bundle.json',
  'dist-web/model-data/corpus-registry.json',
  'dist-web/wasm/bridge_models.wasm',
  'dist-web/wasm/bridge_models.mjs',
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
console.log('\n[verify] 全部通过（类型、lint、单测、隐私历史检查、桥接与语料核验、WASM/原生对拍、Agent 核验 CLI 示例与静态构建）。');
