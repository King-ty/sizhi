#!/usr/bin/env node
// Verify local runtime WASM/model-data artifacts exist; when missing, try downloading the pinned Release
// bundle (scripts/fetch-artifacts.mjs). Pass --include-qa to also ensure developer/CI QA data exists.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const includeQa = process.argv.includes('--include-qa');

const requiredRuntime = [
  'public/wasm/bridge_models.mjs',
  'public/wasm/bridge_models.wasm',
  'public/wasm/wasm-packs.json',
  'public/wasm-z3/z3_bridge.mjs',
  'public/wasm-z3/z3_bridge.wasm',
  'public/model-data/models-index.json',
  'public/model-data/corpus-bundle.json',
  'public/model-data/corpus-registry.json',
];

const requiredQa = [
  'qa-data/manifest.json',
  'qa-data/catalog.json',
  'qa-data/verification-vectors.json',
];

const missingNow = () => {
  const list = requiredRuntime.filter((rel) => !fs.existsSync(path.join(root, rel)));
  if (includeQa) list.push(...requiredQa.filter((rel) => !fs.existsSync(path.join(root, rel))));
  return list;
};
let missing = missingNow();

if (missing.length > 0) {
  console.log('[vendor] 本地缺少运行/验收产物，尝试从锁定 Release 拉取预编译包…');
  const args = ['scripts/fetch-artifacts.mjs', ...(includeQa ? ['--include-qa'] : [])];
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 300_000 });
  missing = missingNow();
  if (missing.length > 0 && r.status !== 0) {
    console.error('[vendor] 自动拉取预编译产物未成功（网络受限或尚未配置 Release 包）。');
  }
}

if (missing.length > 0) {
  console.error('[vendor] 缺少构建产物：');
  for (const m of missing) console.error(`  - ${m}`);
  console.error('[vendor] 可执行 npm run fetch:artifacts（加 -- --include-qa 含验收资源）下载，或自行构建：npm run build:models（模型数据），以及带 Emscripten 环境变量的 npm run build:wasm / build:z3-wasm。');
  process.exit(1);
}

for (const stale of ['public/wasm-z3/z3-built.js', 'public/wasm-z3/z3-built.wasm']) {
  const p = path.join(root, stale);
  if (fs.existsSync(p)) fs.rmSync(p);
}
