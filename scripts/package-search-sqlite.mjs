#!/usr/bin/env node
// Build the local offline one-click SQLite FTS5 engine import tarball (pure Node builtins, no TS imports needed):
//   release-dist/sizhi-sqlite-search-pack.tar.gz (+ .sha256 sidecar)
// Contents: sqlite3.wasm, articles-fts.sqlite.gz, models-fts.sqlite.gz, pack-index.json, SHA256SUMS (top-level).

import fs from 'node:fs';
import { checkResources } from '../adapters/node-resource-inventory.ts';
import { currentRelease } from './runtime-hashes.mjs';
import { inspectDelivery } from './release-privacy.mjs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { portableArchive } from './portable-archive.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} p */
function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

/** @param {{ publicDir?: string, outDir?: string }} [opts] */
export async function buildSqliteOfflineImportPack(opts = {}) {
  const publicDir = path.resolve(opts.publicDir || path.join(ROOT, 'public'));
  const outDir = path.resolve(opts.outDir || path.join(ROOT, 'release-dist'));
  checkResources(publicDir, 'sqlite', currentRelease);
  const srcDir = path.join(publicDir, 'model-data', 'search-sqlite');
  const required = ['sqlite3.wasm', 'articles-fts.sqlite.gz', 'models-fts.sqlite.gz', 'pack-index.json'];
  for (const f of required) {
    if (!fs.existsSync(path.join(srcDir, f))) {
      throw new Error(`生成 SQLite 一键导入离线包缺少文件：${path.join(srcDir, f)}（请先运行 npm run build:models）`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const outTarPath = path.join(outDir, 'sizhi-sqlite-search-pack.tar.gz');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-sqlite-pack-stage-'));
  try {
    const sums = [];
    for (const f of required) {
      const dest = path.join(tmp, f);
      fs.copyFileSync(path.join(srcDir, f), dest);
      sums.push(`${sha256File(dest)}  ${f}`);
    }
    fs.writeFileSync(path.join(tmp, 'SHA256SUMS'), sums.join('\n') + '\n', 'utf8');
    inspectDelivery(tmp);
    await portableArchive(outTarPath, tmp, fs.readdirSync(tmp).sort());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const tarSha = sha256File(outTarPath);
  fs.writeFileSync(`${outTarPath}.sha256`, `${tarSha}  ${path.basename(outTarPath)}\n`, 'utf8');
  return { path: outTarPath, sha256File: `${outTarPath}.sha256`, sha256: tarSha, bytes: fs.statSync(outTarPath).size };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = await buildSqliteOfflineImportPack();
    console.log(`[sqlite-search-pack] 离线一键导入包已生成：${path.relative(ROOT, r.path)}（${(r.bytes / 1048576).toFixed(2)} MB，sha256=${r.sha256.slice(0, 16)}…）`);
  } catch (e) {
    console.error(`[sqlite-search-pack] 失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
