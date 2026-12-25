#!/usr/bin/env node
// Download prebuilt WASM and model-data artifacts from a pinned GitHub Release, verify SHA-256 and
// archive member safety, verify upstream commit consistency, then install into public/ (or --dir).
// Public users need no gh CLI and no token; GitHub Actions / private builds can set GITHUB_TOKEN (uses gh release download).

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function validateArchiveEntriesList(entries, allowedTopDirs = ['model-data', 'wasm', 'wasm-z3']) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('产物压缩包为空');
  for (const entry of entries) {
    const norm = entry.replace(/^\.\//, '');
    if (!entry || entry.startsWith('/') || norm.split('/').includes('..')) {
      throw new Error(`压缩包含不安全路径（fail-closed）：${entry}`);
    }
    const top = norm.split('/')[0];
    if (!allowedTopDirs.includes(top)) {
      throw new Error(`压缩包含非预期目录（fail-closed）：${entry}`);
    }
  }
}

function checkArchiveEntries(tarPath, allowedTopDirs) {
  const out = execFileSync('tar', ['-tzf', tarPath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const entries = out.split('\n').map((s) => s.trim()).filter(Boolean);
  validateArchiveEntriesList(entries, allowedTopDirs);
}

export async function fetchArtifacts(opts = {}) {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/artifacts.json'), 'utf8'));
  const upstreamCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const destDir = path.resolve(opts.destDir || path.join(ROOT, 'public'));
  const force = Boolean(opts.force);

  if (cfg.sha256 === 'TO_BE_FILLED_ON_RELEASE' || !/^[0-9a-f]{64}$/.test(cfg.sha256)) {
    throw new Error('config/artifacts.json 尚未配置有效的产物 SHA-256（发布包未就绪），可自行构建：npm run build:models / build:wasm / build:z3-wasm');
  }

  const required = [
    'model-data/manifest.json',
    'model-data/corpus-bundle.json',
    'model-data/corpus-registry.json',
    'wasm/bridge_models.wasm',
    'wasm-z3/z3_bridge.wasm',
  ];
  if (!force && required.every((rel) => fs.existsSync(path.join(destDir, rel)))) {
    console.log('[fetch:artifacts] 本地构建产物已存在，跳过下载（加 --force 可强制重下）。');
    return { skipped: true, destDir };
  }

  const cacheDir = path.join(ROOT, '.cache', 'artifacts');
  fs.mkdirSync(cacheDir, { recursive: true });
  const archivePath = path.join(cacheDir, cfg.assetName);
  fs.rmSync(archivePath, { force: true });

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (token) {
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
  if (digest !== cfg.sha256) {
    fs.rmSync(archivePath, { force: true });
    throw new Error(`产物 SHA-256 校验失败（fail-closed）：期望 ${cfg.sha256}，实际 ${digest}`);
  }

  const allowed = ['model-data', 'wasm', 'wasm-z3'];
  checkArchiveEntries(archivePath, allowed);

  const stageDir = fs.mkdtempSync(path.join(cacheDir, 'stage-'));
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', stageDir], { stdio: 'inherit' });
    for (const rel of required) {
      if (!fs.existsSync(path.join(stageDir, rel))) throw new Error(`产物包缺少必需文件：${rel}`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(stageDir, 'model-data/manifest.json'), 'utf8'));
    if (manifest.upstreamCommit !== cfg.upstreamCommit || manifest.upstreamCommit !== upstreamCfg.commit) {
      throw new Error(`产物包上游 commit 与 config/upstream.json 不一致（fail-closed）：${manifest.upstreamCommit}`);
    }

    fs.mkdirSync(destDir, { recursive: true });
    for (const d of allowed) {
      const dst = path.join(destDir, d);
      fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(path.join(stageDir, d), dst, { recursive: true });
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  console.log(`[fetch:artifacts] 完成（SHA-256 核对通过，upstreamCommit=${upstreamCfg.commit.slice(0, 7)}）。`);
  return { skipped: false, destDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dirIdx = args.indexOf('--dir');
  fetchArtifacts({
    force: args.includes('--force'),
    destDir: dirIdx >= 0 ? args[dirIdx + 1] : undefined,
  }).catch((e) => {
    console.error(`[fetch:artifacts] 失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
