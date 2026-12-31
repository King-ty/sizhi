import { buildSync } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex, canonicalJson } from '../lib/selfcheck/sha256.ts';
import { readInventory } from '../lib/resources/manifest.ts';
import fs from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** @satisfies {import('esbuild').BuildOptions} */
const options = {
  absWorkingDir: root, bundle: true, write: false, platform: 'browser', target: 'es2022',
  legalComments: 'none', charset: 'utf8', minify: true, sourcemap: false,
};

export function archiveWorker() {
  return buildSync({ ...options, format: 'iife', entryPoints: ['web/snapshot-codec.ts'] }).outputFiles[0].text;
}

export function confirmationScript() {
  return buildSync({ ...options, format: 'iife', entryPoints: ['web/snapshot-confirm.ts'] }).outputFiles[0].text;
}

/**
 * @param {unknown} raw
 * @returns {import("../lib/snapshot/format.ts").PortableBuild}
 */
export function portableBuild(raw) {
  const m = readInventory(raw);
  const program = buildSync({ ...options, format: 'esm', entryPoints: ['adapters/portable-check.ts'] }).outputFiles[0].text;
  /** @type {import('../lib/snapshot/format.ts').Origin['files']} */
  const files = {};
  for (const file of Object.keys(m.files).sort()) {
    const row = m.files[file];
    if (['models', 'wasm', 'corpus'].includes(row.component)) files[file] = [row.bytes, m.hashes[file]];
  }
  /** @type {import('../lib/snapshot/format.ts').Origin} */
  const origin = {
    format: 'sizhi-portable-origin', version: 1, upstreamCommit: m.upstreamCommit,
    applicationVersion: m.applicationVersion, program: sha256Hex(program), files,
  };
  const trusted = JSON.parse(fs.readFileSync(path.join(root, 'config/snapshot-origins.json'), 'utf8'));
  if (!Array.isArray(trusted) || trusted.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw new Error('历史快照发行来源摘要无效。');
  return { program, origin, trusted: [sha256Hex(canonicalJson(origin)), ...trusted] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = JSON.parse(fs.readFileSync(path.join(root, 'public/model-data/resource-hashes.json'), 'utf8'));
  console.log(portableBuild(source).trusted[0]);
}
