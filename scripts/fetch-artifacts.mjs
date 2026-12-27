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
import { exportRuntimeModelData, stripFactHintDeep } from './runtime-model-export.mjs';
import { writeResourceHashes } from './runtime-hashes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function validateArchiveEntriesList(entries, allowedTopDirs = ['model-data', 'qa-data', 'wasm', 'wasm-z3']) {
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

function isFatOrQaModelFile(name) {
  return name === 'manifest.json' || name === 'catalog.json' || name === 'summary.json'
    || name === 'verification-vectors.json' || name.startsWith('precompute-');
}

export function installModelDataFromStage({ stageDir, destDir, qaDir, includeQa = false, upstreamCommit }) {
  const stageModelDir = path.join(stageDir, 'model-data');
  const stageQaDir = fs.existsSync(path.join(stageDir, 'qa-data')) ? path.join(stageDir, 'qa-data') : stageModelDir;

  const srcManifestPath = fs.existsSync(path.join(stageQaDir, 'manifest.json'))
    ? path.join(stageQaDir, 'manifest.json')
    : path.join(stageModelDir, 'manifest.json');
  const indexJsonPath = path.join(stageModelDir, 'models-index.json');
  if (!fs.existsSync(indexJsonPath) && !fs.existsSync(srcManifestPath)) {
    throw new Error('产物包缺少模型索引（models-index.json 或 manifest.json）');
  }

  let commitInBundle = '';
  if (fs.existsSync(indexJsonPath)) {
    const idx = JSON.parse(fs.readFileSync(indexJsonPath, 'utf8'));
    commitInBundle = String(idx.upstreamCommit || '');
  } else {
    const m = JSON.parse(fs.readFileSync(srcManifestPath, 'utf8'));
    commitInBundle = String(m.upstreamCommit || '');
  }
  if (commitInBundle !== upstreamCommit) {
    throw new Error(`产物包上游 commit 与 config/upstream.json 不一致（fail-closed）：${commitInBundle} vs ${upstreamCommit}`);
  }

  const destModelDir = path.join(destDir, 'model-data');
  fs.rmSync(destModelDir, { recursive: true, force: true });
  fs.mkdirSync(destModelDir, { recursive: true });

  for (const name of ['corpus-bundle.json', 'corpus-registry.json']) {
    const s = path.join(stageModelDir, name);
    if (!fs.existsSync(s)) throw new Error(`产物包缺少必需语料文件：model-data/${name}`);
    fs.copyFileSync(s, path.join(destModelDir, name));
  }
  const corpusPacksSrc = path.join(stageModelDir, 'corpus-packs');
  if (fs.existsSync(corpusPacksSrc)) {
    fs.cpSync(corpusPacksSrc, path.join(destModelDir, 'corpus-packs'), { recursive: true });
  }

  if (fs.existsSync(indexJsonPath)) {
    fs.copyFileSync(indexJsonPath, path.join(destModelDir, 'models-index.json'));
    const specSrc = path.join(stageModelDir, 'spec-packs');
    if (!fs.existsSync(specSrc)) throw new Error('产物包含 models-index.json 但缺少 spec-packs 目录');
    fs.cpSync(specSrc, path.join(destModelDir, 'spec-packs'), { recursive: true });
    for (const name of fs.readdirSync(destModelDir)) {
      if (isFatOrQaModelFile(name)) fs.rmSync(path.join(destModelDir, name), { recursive: true, force: true });
    }
  } else {
    const catalogPath = fs.existsSync(path.join(stageModelDir, 'catalog.json'))
      ? path.join(stageModelDir, 'catalog.json')
      : srcManifestPath;
    const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const models = stripFactHintDeep(rawCatalog.models || []);
    const info = exportRuntimeModelData(destModelDir, upstreamCommit, models);
    console.log(`[fetch:artifacts] 检测到旧格式 Release 包：已在本地转换生成精简索引 models-index.json（${(info.indexBytes / 1024 / 1024).toFixed(2)} MB）与 ${info.specPackCount} 个参数分包（不含 fat 清单与 factHint）。`);
  }

  // Defensive post-condition: public model-data must never contain QA/fat files.
  for (const name of fs.readdirSync(destModelDir)) {
    if (isFatOrQaModelFile(name)) {
      throw new Error(`内部不变量失败：运行目录混入测试/胖清单文件 ${name}`);
    }
  }

  if (includeQa) {
    fs.rmSync(qaDir, { recursive: true, force: true });
    fs.mkdirSync(qaDir, { recursive: true });
    for (const name of ['manifest.json', 'catalog.json', 'verification-vectors.json']) {
      const s = path.join(stageQaDir, name);
      if (fs.existsSync(s)) {
        if (name.endsWith('.json') && (name === 'manifest.json' || name === 'catalog.json')) {
          const j = JSON.parse(fs.readFileSync(s, 'utf8'));
          if (Array.isArray(j.models)) j.models = stripFactHintDeep(j.models);
          fs.writeFileSync(path.join(qaDir, name), JSON.stringify(j), 'utf8');
        } else {
          fs.copyFileSync(s, path.join(qaDir, name));
        }
      }
    }
    for (const entry of fs.readdirSync(stageQaDir)) {
      if (entry.startsWith('precompute-') && entry.endsWith('.json')) {
        fs.copyFileSync(path.join(stageQaDir, entry), path.join(qaDir, entry));
      }
    }
    for (const name of ['manifest.json', 'catalog.json', 'verification-vectors.json']) {
      if (!fs.existsSync(path.join(qaDir, name))) throw new Error(`产物包缺少 --include-qa 所需的验收文件：${name}（请改用新版包或运行 npm run build:models）`);
    }
  }

  // Copy WASM dirs from stage (overwrite cleanly).
  for (const d of ['wasm', 'wasm-z3']) {
    const s = path.join(stageDir, d);
    if (!fs.existsSync(s)) continue;
    const dst = path.join(destDir, d);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(s, dst, { recursive: true });
  }
  writeResourceHashes(destDir);
}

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

  const runtimeRequired = [
    'model-data/models-index.json',
    'model-data/corpus-bundle.json',
    'model-data/corpus-registry.json',
    'wasm/bridge_models.wasm',
    'wasm-z3/z3_bridge.wasm',
  ];
  const qaRequired = ['manifest.json', 'catalog.json', 'verification-vectors.json'].map((f) => path.join(qaDir, f));
  const runtimeOk = runtimeRequired.every((rel) => fs.existsSync(path.join(destDir, rel)));
  const qaOk = qaRequired.every((p) => fs.existsSync(p));
  if (!force && runtimeOk && (!includeQa || qaOk)) {
    console.log('[fetch:artifacts] 本地运行产物已就绪' + (includeQa ? '（含 qa-data）' : '') + '，跳过下载（加 --force 可强制重下）。');
    return { skipped: true, destDir, qaDir: includeQa ? qaDir : undefined };
  }

  const cacheDir = path.join(ROOT, '.cache', 'artifacts');
  fs.mkdirSync(cacheDir, { recursive: true });
  const archivePath = path.join(cacheDir, cfg.assetName);
  fs.rmSync(archivePath, { force: true });

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (token && process.env.SIZHI_PREFER_HTTPS_FETCH !== '1') {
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

  const allowed = ['model-data', 'qa-data', 'wasm', 'wasm-z3'];
  checkArchiveEntries(archivePath, allowed);

  const stageDir = fs.mkdtempSync(path.join(cacheDir, 'stage-'));
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', stageDir], { stdio: 'inherit' });
    installModelDataFromStage({ stageDir, destDir, qaDir, includeQa, upstreamCommit: cfg.upstreamCommit });
    if (fs.existsSync(path.join(ROOT, 'config/upstream.json')) && destDir === path.join(ROOT, 'public')) {
      const checkCommit = upstreamCfg.commit;
      const installedIdx = JSON.parse(fs.readFileSync(path.join(destDir, 'model-data/models-index.json'), 'utf8'));
      if (installedIdx.upstreamCommit !== checkCommit) throw new Error('安装后模型索引 upstreamCommit 与 config/upstream.json 不一致');
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  console.log(`[fetch:artifacts] 完成（SHA-256 核对通过，upstreamCommit=${upstreamCfg.commit.slice(0, 7)}，includeQa=${includeQa}）。`);
  return { skipped: false, destDir, qaDir: includeQa ? qaDir : undefined };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dirIdx = args.indexOf('--dir');
  fetchArtifacts({
    force: args.includes('--force'),
    includeQa: args.includes('--include-qa'),
    destDir: dirIdx >= 0 ? args[dirIdx + 1] : undefined,
  }).catch((e) => {
    console.error(`[fetch:artifacts] 失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
