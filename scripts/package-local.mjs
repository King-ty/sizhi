#!/usr/bin/env node
// Build Node SEA single executable and stage/tar two runtime packages:
// - small package: single binary + install scripts + docs (NO WASM/model resources; on-demand HTTP cache)
// - offline package: single binary + resources/ (runtime model-data index/spec-packs/corpus + all WASM packs, NO qa-data)

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { buildJsBundle, buildWithNodeSea } from './build-exe.mjs';
import { buildSqliteOfflineImportPack } from './package-search-sqlite.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function writeSha256Sums(dir, relFiles) {
  const lines = [];
  for (const rel of relFiles) {
    const full = path.join(dir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      lines.push(`${sha256File(full)}  ${rel.split(path.sep).join('/')}`);
    }
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), lines.join('\n') + '\n', 'utf8');
}

function copyRuntimeResourcesToResourcesDir(destResourcesDir) {
  const srcModel = path.join(ROOT, 'public/model-data');
  const srcWasm = path.join(ROOT, 'public/wasm');
  const dstModel = path.join(destResourcesDir, 'model-data');
  const dstWasm = path.join(destResourcesDir, 'wasm');
  fs.mkdirSync(dstModel, { recursive: true });
  fs.mkdirSync(dstWasm, { recursive: true });

  const runtimeModelNames = fs.readdirSync(srcModel).filter((n) => {
    if (n === 'manifest.json' || n === 'catalog.json' || n === 'summary.json' || n === 'verification-vectors.json') return false;
    if (n.startsWith('precompute-')) return false;
    return true;
  });
  for (const n of runtimeModelNames) {
    fs.cpSync(path.join(srcModel, n), path.join(dstModel, n), { recursive: true });
  }

  for (const n of fs.readdirSync(srcWasm)) {
    if (/\.(wasm|mjs)$/.test(n) || n === 'wasm-packs.json') {
      fs.cpSync(path.join(srcWasm, n), path.join(dstWasm, n));
    }
  }
}

function copyCommonFiles(stageDir, binPath, binName) {
  fs.mkdirSync(stageDir, { recursive: true });
  fs.copyFileSync(binPath, path.join(stageDir, binName));
  fs.chmodSync(path.join(stageDir, binName), 0o755);
  fs.copyFileSync(path.join(ROOT, 'packaging/install.sh'), path.join(stageDir, 'install.sh'));
  fs.chmodSync(path.join(stageDir, 'install.sh'), 0o755);
  fs.copyFileSync(path.join(ROOT, 'packaging/install.ps1'), path.join(stageDir, 'install.ps1'));
  for (const doc of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    if (fs.existsSync(path.join(ROOT, doc))) fs.copyFileSync(path.join(ROOT, doc), path.join(stageDir, doc));
  }
}

async function buildLightweightWebUiToStage(stageDir) {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-webui-vite-'));
  try {
    await viteBuild({
      configFile: path.join(ROOT, 'vite.config.ts'),
      root: path.join(ROOT, 'web'),
      base: './',
      publicDir: false,
      logLevel: 'warn',
      build: {
        outDir: tmpOut,
        emptyOutDir: true,
        target: 'es2022',
      },
    });
    const dest = path.join(stageDir, 'web-ui');
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(path.join(tmpOut, 'index.html'), path.join(dest, 'index.html'));
    if (fs.existsSync(path.join(tmpOut, 'assets'))) {
      fs.cpSync(path.join(tmpOut, 'assets'), path.join(dest, 'assets'), { recursive: true });
    }
    if (!fs.existsSync(path.join(dest, 'index.html'))) throw new Error('web-ui 构建缺少 index.html');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}

export async function buildLocalPackages(opts = {}) {
  const platformTarget = opts.platformTarget || `${process.platform}-${process.arch}`;
  const binName = platformTarget.startsWith('windows') || process.platform === 'win32' ? 'sizhi.exe' : 'sizhi';
  const stageRoot = path.resolve(opts.stageRoot || path.join(ROOT, '.cache/sizhi-packages'));
  const outDir = path.resolve(opts.outDir || path.join(ROOT, 'release-dist/packages'));
  fs.mkdirSync(stageRoot, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const bundleWork = path.join(ROOT, '.cache/sizhi-pack');
  const { bundleFile, sizeBytes: bundleBytes } = await buildJsBundle({ workDir: bundleWork });
  const seaOut = path.join(ROOT, 'release-dist', platformTarget.startsWith('darwin') || process.platform === 'darwin' ? binName : binName);
  const sea = buildWithNodeSea(bundleFile, seaOut);
  console.log(`[package:local] Node SEA 二进制就绪：${seaOut}（${(sea.sizeBytes / 1048576).toFixed(2)} MB，JS bundle ${(bundleBytes / 1048576).toFixed(2)} MB）`);

  const smallName = `sizhi-${platformTarget}-small`;
  const offlineName = `sizhi-${platformTarget}-offline`;
  const smallStage = path.join(stageRoot, smallName);
  const offlineStage = path.join(stageRoot, offlineName);
  fs.rmSync(smallStage, { recursive: true, force: true });
  fs.rmSync(offlineStage, { recursive: true, force: true });

  copyCommonFiles(smallStage, sea.file, binName);
  copyCommonFiles(offlineStage, sea.file, binName);
  await buildLightweightWebUiToStage(smallStage);
  fs.cpSync(path.join(smallStage, 'web-ui'), path.join(offlineStage, 'web-ui'), { recursive: true });
  fs.writeFileSync(path.join(smallStage, 'README-PACKAGE.txt'), [
    '司直 sizhi 小首包（不含模型 WASM 分包；首次调用自动从静态资源站拉取并缓存）',
    `安装：bash install.sh [--prefix ~/.local] [--setup-agent]  或直接运行 ./${binName}`,
    '本地试算：./' + binName + ' selfcheck <bundle.json> --base-url <静态资源URL> --cache-dir <缓存目录>',
    '断网复跑：./' + binName + ' selfcheck <bundle.json> --offline --cache-dir <缓存目录>',
    '默认公网资源地址：https://king-ty.github.io/sizhi/ （也可用环境变量 SIZHI_BASE_URL / SIZHI_OFFLINE=1 / SIZHI_CACHE_DIR）',
    '接入 Agent MCP 与 Skill：./' + binName + ' install（支持 --agent 与 --config 指定目标配置）',
    '本地网页 + API + Streamable HTTP MCP 一体化服务：./' + binName + ' serve（内置 web-ui 页面，仅监听本机回环，API/MCP 需 token）',
  ].join('\n') + '\n', 'utf8');
  writeSha256Sums(smallStage, [binName, 'install.sh', 'install.ps1', 'web-ui/index.html']);

  copyRuntimeResourcesToResourcesDir(path.join(offlineStage, 'resources'));
  fs.writeFileSync(path.join(offlineStage, 'README-PACKAGE.txt'), [
    '司直 sizhi 全量离线包（内置全部运行资源，适合律所/司法内网隔离环境，零联网）',
    `安装：bash install.sh [--prefix ~/.local] [--setup-agent]  或直接运行 ./${binName}（自动查找同级 resources/）`,
    '强制离线自证：./' + binName + ' selfcheck <bundle.json> --offline；离线网页+API+MCP：./' + binName + ' serve --offline',
    '注意：包内 resources/ 只含运行时资源（索引、参数分包、锁定语料与 WASM），不含任何测试向量或预计算表（qa-data）。',
  ].join('\n') + '\n', 'utf8');
  writeSha256Sums(offlineStage, [
    binName,
    'install.sh',
    'install.ps1',
    'web-ui/index.html',
    'resources/model-data/models-index.json',
    'resources/wasm/wasm-packs.json',
  ]);

  // 目录布局防呆：两个运行包内都不允许出现 qa-data / manifest.json / catalog.json / precompute-* / verification-vectors.json
  for (const base of [smallStage, offlineStage]) {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(d, e.name);
      return e.isDirectory() ? walk(p) : [p];
    });
    for (const f of walk(base)) {
      const bn = path.basename(f);
      if (bn === 'manifest.json' || bn === 'catalog.json' || bn === 'precompute-cn' || bn.startsWith('precompute-') || bn === 'verification-vectors.json') {
        throw new Error(`运行包内混入 QA/胖清单文件（拒绝打包）：${f}`);
      }
    }
  }

  const smallTar = path.join(outDir, `${smallName}.tar.gz`);
  const offlineTar = path.join(outDir, `${offlineName}.tar.gz`);
  execFileSync('tar', ['-czf', path.basename(smallTar), '-C', stageRoot, smallName], { cwd: outDir, stdio: 'pipe', timeout: 180_000 });
  execFileSync('tar', ['-czf', path.basename(offlineTar), '-C', stageRoot, offlineName], { cwd: outDir, stdio: 'pipe', timeout: 300_000 });

  const sqliteImportPack = buildSqliteOfflineImportPack({ publicDir: path.join(ROOT, 'public'), outDir: path.join(ROOT, 'release-dist') });
  console.log(`[package:local] SQLite 离线一键导入包：${sqliteImportPack.path}（${(sqliteImportPack.bytes / 1048576).toFixed(2)} MB）`);

  const summary = {
    sqliteSearchPackTar: sqliteImportPack.path,
    sqliteSearchPackSha256: sqliteImportPack.sha256File,
    sqliteSearchPackBytes: sqliteImportPack.bytes,
    platformTarget,
    binName,
    bundleBytes,
    seaBinary: sea.file,
    seaBytes: sea.sizeBytes,
    smallStageDir: smallStage,
    offlineStageDir: offlineStage,
    smallTar,
    smallTarBytes: fs.statSync(smallTar).size,
    offlineTar,
    offlineTarBytes: fs.statSync(offlineTar).size,
  };
  fs.writeFileSync(path.join(outDir, 'packages-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const tIdx = args.indexOf('--platform-target');
  buildLocalPackages({ platformTarget: tIdx >= 0 ? args[tIdx + 1] : undefined })
    .then((s) => {
      console.log(`[package:local] 完成：小首包 ${(s.smallTarBytes / 1048576).toFixed(2)} MB，全量离线包 ${(s.offlineTarBytes / 1048576).toFixed(2)} MB`);
    })
    .catch((e) => {
      console.error(`[package:local] 失败：${e?.stack || e?.message || e}`);
      process.exit(1);
    });
}
