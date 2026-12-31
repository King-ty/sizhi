#!/usr/bin/env node
// Download prebuilt WASM and model-data artifacts from a pinned GitHub Release, verify SHA-256 and
// archive member safety, verify upstream commit consistency, then install RUNTIME resources into public/
// (default) and optional developer/CI QA resources into qa-data/ (--include-qa).
// Supports both new-layout archives (models-index.json + spec-packs + qa-data) and legacy v0.3.x archives
// (fat manifest.json/catalog.json/precompute-*) by converting legacy model-data locally without ever
// placing fat manifest/catalog/precompute/vector files into public/.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkResources } from '../adapters/node-resource-inventory.ts';
import { profileName } from '../lib/resources/manifest.ts';
import { currentRelease } from './runtime-hashes.mjs';
import { installModelDataFromStage, qaFiles } from './stage-resources.mjs';
export { installModelDataFromStage };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} p */
export function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

/** @param {string[]} entries */
export function validateArchiveEntriesList(entries, allowedTopDirs = ['model-data', 'qa-data', 'wasm', 'wasm-z3', 'proof']) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('产物压缩包为空');
  for (const entry of entries) {
    const norm = entry.replace(/^\.\//, '');
    if (!/^[\w./-]+$/.test(norm) || norm.replace(/\/$/, '').split('/').some(s => !s || s === '.' || s === '..')) {
      throw new Error(`压缩包含不安全路径（fail-closed）：${entry}`);
    }
    const top = norm.split('/')[0];
    if (!allowedTopDirs.includes(top)) {
      throw new Error(`压缩包含非预期目录（fail-closed）：${entry}`);
    }
  }
}

/**
 * @param {string} tarPath
 * @param {string[]} allowedTopDirs
 */
function checkArchiveEntries(tarPath, allowedTopDirs) {
  const out = execFileSync('tar', ['-tzf', tarPath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const entries = out.split('\n').map((s) => s.trim()).filter(Boolean);
  validateArchiveEntriesList(entries, allowedTopDirs);
  const types = execFileSync('tar', ['-tvzf', tarPath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .split('\n').filter(Boolean);
  if (types.length !== entries.length || types.some(line => !/^[-d]/.test(line))) {
    throw new Error('资源归档包含链接或特殊文件（fail-closed）');
  }
}

/**
 * @param {{destDir?:string, qaDir?:string, force?:boolean, includeQa?:boolean, profile?:string, archive?:string, sha256?:string, identity?:string}} [opts]
 */
export async function fetchArtifacts(opts = {}) {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/artifacts.json'), 'utf8'));
  const upstreamCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const destDir = path.resolve(opts.destDir || path.join(ROOT, 'public'));
  const qaDir = path.resolve(opts.qaDir || (destDir === path.join(ROOT, 'public') ? path.join(ROOT, 'qa-data') : path.join(destDir, 'qa-data')));
  const force = Boolean(opts.force);
  const includeQa = Boolean(opts.includeQa);

  if (cfg.sha256 === 'TO_BE_FILLED_ON_RELEASE' || !/^[0-9a-f]{64}$/.test(cfg.sha256)) {
    throw new Error('config/artifacts.json 尚未配置有效的产物 SHA-256（发布包未就绪），可自行构建：npm run build:models / build:wasm / build:z3-wasm');
  }

  const profile = profileName(opts.profile || (includeQa ? 'developer' : 'standard'));
  if (cfg.upstreamCommit !== upstreamCfg.commit) throw new Error('下载配置和上游锁定提交不一致。');
  if (profile === 'small') return { skipped: true, destDir };
  if (!force && !opts.archive) {
    try {
      checkResources(destDir, profile, currentRelease);
      if (!includeQa || qaFiles.every(f => fs.statSync(path.join(qaDir, f), { throwIfNoEntry: false })?.size)) {
        return { skipped: true, destDir, qaDir: includeQa ? qaDir : undefined };
      }
    } catch { /* User explicitly requested fetch. Verify the replacement before switching. */ }
  }

  const cacheDir = path.join(ROOT, '.cache', 'artifacts');
  fs.mkdirSync(cacheDir, { recursive: true });
  const archivePath = opts.archive ? path.resolve(opts.archive) : path.join(cacheDir, cfg.assetName);
  const expectedDigest = (opts.archive && opts.sha256) || cfg.sha256;
  if (!/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error('请给出可信的 SHA-256 摘要。');

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (opts.archive) {
    console.log('[fetch:artifacts] 验证本地文件，不联网。');
  } else if (token && process.env.SIZHI_PREFER_HTTPS_FETCH !== '1') {
    console.log(`[fetch:artifacts] 使用认证 gh release download 拉取 ${cfg.releaseTag}…`);
    execFileSync('gh', [
      'release', 'download', cfg.releaseTag,
      '--repo', cfg.ownerRepo,
      '--pattern', cfg.assetName,
      '--dir', cacheDir,
      '--clobber',
    ], { stdio: 'inherit', env: { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token } });
  } else {
    const url = `https://github.com/${cfg.ownerRepo}/releases/download/${encodeURIComponent(cfg.releaseTag)}/${encodeURIComponent(cfg.assetName)}`;
    console.log(`[fetch:artifacts] 免登录下载预编译产物：${url}`);
    const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'sizhi-fetch-artifacts' } });
    if (!res.ok) {
      throw new Error(`下载预编译产物失败（HTTP ${res.status}）：${url}。请检查网络或手动执行 npm run build:models / build:wasm / build:z3-wasm`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(archivePath, buf);
  }

  if (!fs.existsSync(archivePath)) throw new Error('下载完成但未找到产物文件');
  const digest = sha256File(archivePath);
  if (digest !== expectedDigest) {
    if (!opts.archive) fs.rmSync(archivePath, { force: true });
    throw new Error(`产物 SHA-256 校验失败（fail-closed）：期望 ${expectedDigest}，实际 ${digest}`);
  }

  const allowed = ['model-data', 'qa-data', 'wasm', 'wasm-z3', 'proof'];
  checkArchiveEntries(archivePath, allowed);

  const stageDir = fs.mkdtempSync(path.join(cacheDir, 'stage-'));
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', stageDir], { stdio: 'inherit' });
    installModelDataFromStage({
      stageDir, destDir, qaDir, includeQa, upstreamCommit: cfg.upstreamCommit, profile,
      trustedLegacy: digest === cfg.sha256, identity: opts.identity,
    });
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  console.log(`[fetch:artifacts] 完成（SHA-256 核对通过，upstreamCommit=${upstreamCfg.commit.slice(0, 7)}，includeQa=${includeQa}）。`);
  return { skipped: false, destDir, qaDir: includeQa ? qaDir : undefined };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  /** @param {string} flag */
  const value = (flag) => {
    const i = args.indexOf(flag);
    if (i < 0) return undefined;
    if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`缺少 ${flag} 的值`);
    return args[i + 1];
  };
  fetchArtifacts({
    force: args.includes('--force'),
    includeQa: args.includes('--include-qa'),
    destDir: value('--dir'), profile: value('--profile'), archive: value('--archive'),
    sha256: value('--sha256'), identity: value('--identity'),
  }).catch((e) => {
    console.error(`[fetch:artifacts] 失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
