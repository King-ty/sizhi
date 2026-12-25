#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules/z3-solver/build/z3-built.wasm');
const dstDir = path.join(root, 'public/wasm-z3');
fs.mkdirSync(dstDir, { recursive: true });
if (fs.existsSync(src)) {
  fs.copyFileSync(src, path.join(dstDir, 'z3-built.wasm'));
} else {
  console.warn('[vendor] 未找到 z3-built.wasm，请先 npm ci');
}
