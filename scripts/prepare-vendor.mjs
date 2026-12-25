#!/usr/bin/env node
// Verify that locally cross-compiled WASM artifacts are present before dev/build/verify.
// These artifacts are produced from source by build:wasm and build:z3-wasm, never committed to git.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const required = [
  'public/wasm/bridge_models.mjs',
  'public/wasm/bridge_models.wasm',
  'public/wasm-z3/z3_bridge.mjs',
  'public/wasm-z3/z3_bridge.wasm',
];

const missing = required.filter((rel) => !fs.existsSync(path.join(root, rel)));
if (missing.length > 0) {
  console.error('[vendor] 缺少本地交叉编译的 WASM 产物：');
  for (const m of missing) console.error(`  - ${m}`);
  console.error('[vendor] 请先运行 npm run build:wasm 与 npm run build:z3-wasm（需 Emscripten 环境变量）。');
  process.exit(1);
}

// Remove legacy pthread npm z3-built files so they are never bundled into static deployments.
for (const stale of ['public/wasm-z3/z3-built.js', 'public/wasm-z3/z3-built.wasm']) {
  const p = path.join(root, stale);
  if (fs.existsSync(p)) fs.rmSync(p);
}
