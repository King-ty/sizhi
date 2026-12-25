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
run('npm', ['run', 'build']);

if (!fs.existsSync(path.join(ROOT, 'dist-web/index.html'))) {
  throw new Error('dist-web/index.html 不存在');
}
if (!fs.existsSync(path.join(ROOT, 'dist-web/model-data/manifest.json'))) {
  throw new Error('dist-web/model-data/manifest.json 不存在');
}
console.log('\n[verify] 全部通过（类型、lint、单测、隐私历史检查、桥接与语料核验、WASM 存在性与静态构建）。');
