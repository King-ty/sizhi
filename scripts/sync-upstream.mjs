#!/usr/bin/env node
// Manual upstream submodule sync with commit pinning and diff reporting. Never auto-commits or pushes.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalKey } from '../lib/bridge/json-key.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = {
  ...process.env,
  PATH: `${process.env.PATH || ''}${path.delimiter}${path.join(os.homedir(), '.elan', 'bin')}`,
  PYTHONDONTWRITEBYTECODE: '1',
};

/** @param {string[]} argv */
export function parseSyncToArg(argv) {
  const i = argv.indexOf('--to');
  if (i < 0 || !argv[i + 1]) throw new Error('用法：npm run upstream:sync -- --to <40位上游commit>');
  const sha = argv[i + 1].trim();
  if (!/^[0-9a-f]{40}$/i.test(sha)) throw new Error(`--to 必须是 40 位十六进制 commit 哈希，收到：${sha}`);
  return sha.toLowerCase();
}

/**
 * @param {string} subRoot
 * @param {string[]} args
 */
function git(subRoot, args) {
  return execFileSync('git', ['-C', subRoot, ...args], { cwd: ROOT, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** @param {string} targetSha */
export function syncUpstream(targetSha) {
  const cfgPath = path.join(ROOT, 'config/upstream.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  if (!cfg.repoUrl.startsWith('https://') || cfg.repoUrl.includes('file:')) {
    throw new Error('upstream.json 中 repoUrl 必须是公开 https URL');
  }
  const subRoot = path.resolve(ROOT, cfg.submodulePath);
  const dirty = git(subRoot, ['status', '--short']);
  if (dirty) throw new Error(`submodule 工作区不干净，拒绝切换版本：\n${dirty}`);

  const prevQaManifest = path.join(ROOT, 'qa-data/manifest.json');
  const prevManifestPath = fs.existsSync(prevQaManifest) ? prevQaManifest : path.join(ROOT, 'public/model-data/manifest.json');
  const prevResults = new Map();
  if (fs.existsSync(prevManifestPath)) {
    const prevManifest = JSON.parse(fs.readFileSync(prevManifestPath, 'utf8'));
    for (const lf of prevManifest.lawFiles || []) {
      const p = path.join(ROOT, prevManifestPath.includes('/qa-data/') ? 'qa-data' : 'public/model-data', lf.file);
      if (!fs.existsSync(p)) continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      for (const [mid, payload] of Object.entries(j.models || {})) {
        for (const e of payload.entries.slice(0, 50)) prevResults.set(`${mid}|${canonicalKey(e.args)}`, canonicalKey(e.result));
      }
    }
  }

  console.log(`[sync] 拉取上游指定 commit ${targetSha}（公开地址 ${cfg.repoUrl}）…`);
  execFileSync('git', ['-C', subRoot, 'fetch', '--depth', '1', cfg.repoUrl, targetSha], { cwd: ROOT, env: ENV, stdio: 'inherit' });
  execFileSync('git', ['-C', subRoot, 'checkout', '--detach', targetSha], { cwd: ROOT, env: ENV, stdio: 'inherit' });
  const actual = git(subRoot, ['rev-parse', 'HEAD']);
  if (actual.toLowerCase() !== targetSha.toLowerCase()) throw new Error(`checkout 后 commit 不一致：${actual}`);

  cfg.commit = actual;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

  // Rebuild data and anchors via build script (re-verifies quotes verbatim).
  execFileSync(process.execPath, ['scripts/build-model-data.mjs', '--update-anchors'], { cwd: ROOT, env: ENV, stdio: 'inherit' });

  let changedOutputs = 0;
  let compared = 0;
  const afterDir = path.join(ROOT, 'qa-data');
  for (const lf of JSON.parse(fs.readFileSync(path.join(afterDir, 'manifest.json'), 'utf8')).lawFiles || []) {
    const j = JSON.parse(fs.readFileSync(path.join(afterDir, lf.file), 'utf8'));
    for (const [mid, payload] of Object.entries(j.models || {})) {
      for (const e of payload.entries.slice(0, 50)) {
        const k = `${mid}|${canonicalKey(e.args)}`;
        if (prevResults.has(k)) {
          compared += 1;
          if (prevResults.get(k) !== canonicalKey(e.result)) changedOutputs += 1;
        }
      }
    }
  }
  const report = { fromPrevious: true, toCommit: actual, comparedSampleEntries: compared, changedSampleOutputs: changedOutputs };
  fs.writeFileSync(path.join(ROOT, '.cache/upstream-sync-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`[sync] 完成。请人工检查 git diff（submodule gitlink 与 config/upstream.json）及 .cache/upstream-sync-report.json 后再手动提交。`);
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = parseSyncToArg(process.argv.slice(2));
  syncUpstream(target);
}
