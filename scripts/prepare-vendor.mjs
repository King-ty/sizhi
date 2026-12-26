#!/usr/bin/env node
// Verify local WASM/model-data artifacts exist; when missing, try downloading the pinned Release bundle
// (scripts/fetch-artifacts.mjs) so external users do not need Lean or Emscripten to run the web app.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const required = [
  'public/wasm/bridge_models.mjs',
  'public/wasm/bridge_models.wasm',
  'public/wasm/wasm-packs.json',
  'public/wasm-z3/z3_bridge.mjs',
  'public/wasm-z3/z3_bridge.wasm',
  'public/model-data/manifest.json',
  'public/model-data/catalog.json',
  'public/model-data/corpus-bundle.json',
  'public/model-data/corpus-registry.json',
];

const missingNow = () => required.filter((rel) => !fs.existsSync(path.join(root, rel)));
let missing = missingNow();

if (missing.length > 0) {
  console.log('[vendor] 本地缺少模型/WASM 产物，尝试从锁定 Release 拉取预编译包…');
  const r = spawnSync(process.execPath, ['scripts/fetch-artifacts.mjs'], { cwd: root, stdio: 'inherit', timeout: 180_000 });
  missing = missingNow();
  if (missing.length > 0 && r.status !== 0) {
    console.error('[vendor] 自动拉取预编译产物未成功（网络受限或尚未配置 Release 包）。');
  }
}

if (missing.length > 0) {
  console.error('[vendor] 缺少构建产物：');
  for (const m of missing) console.error(`  - ${m}`);
  console.error('[vendor] 可执行 npm run fetch:artifacts 下载，或自行构建：npm run build:models（模型数据），以及带 Emscripten 环境变量的 npm run build:wasm / build:z3-wasm。');
  process.exit(1);
}

// Remove legacy pthread npm z3-built files so they are never bundled into static deployments.
for (const stale of ['public/wasm-z3/z3-built.js', 'public/wasm-z3/z3-built.wasm']) {
  const p = path.join(root, stale);
  if (fs.existsSync(p)) fs.rmSync(p);
}
