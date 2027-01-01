#!/usr/bin/env node
// Build Node SEA single executable and stage/tar two runtime packages:
// - small package: single binary + install scripts + docs (NO WASM/model resources; on-demand HTTP cache)
// - offline package: single binary + resources/ (runtime model-data index/spec-packs/corpus + all WASM packs, NO qa-data)

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { thirdPartyNotices } from './license-notices.mjs';
import { portableArchive } from './portable-archive.mjs';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { checkResources, copyResources } from '../adapters/node-resource-inventory.ts';
import { packageArtifact } from './package-artifacts.mjs';
import { selectInventory, profileName, extensions } from '../lib/resources/manifest.ts';
import { currentRelease } from './runtime-hashes.mjs';
import { inspectDelivery } from './release-privacy.mjs';
import { buildJsBundle, buildWithNodeSea } from './build-exe.mjs';
import { buildSqliteOfflineImportPack } from './package-search-sqlite.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} p */
function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

/**
 * @param {string} dir
 * @param {import('./package-types.ts').PackageId['profile']} profile
 * @param {import('../lib/resources/manifest.ts').Inventory} inventory
 * @param {import('./package-types.ts').PackageId} release
 */
function sealPackage(dir, profile, inventory, release) {
  const metadata = {
    format: 'sizhi-package', version: 1, ...currentRelease, ...release, profile,
    components: profile === 'small' ? {} : inventory.components,
    stats: inventory?.stats,
  };
  fs.writeFileSync(path.join(dir, 'package-info.json'), JSON.stringify(metadata, null, 2) + '\n');
  inspectDelivery(dir);
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
  const lines = files.filter(rel => fs.statSync(path.join(dir, rel)).isFile()).map(rel => {
    const name = rel.split(path.sep).join('/');
    if (name.startsWith('web-ui/') && (name.endsWith('.wasm') || /sqlite3-(worker|opfs)/.test(name))) {
      throw new Error(`网页内嵌未选择的扩展资源 ${name}`);
    }
    return `${sha256File(path.join(dir, rel))}  ${name}`;
  });
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), lines.join('\n') + '\n');
}

/**
 * @param {string} stageDir
 * @param {string} binPath
 * @param {string} binName
 */
function copyCommonFiles(stageDir, binPath, binName) {
  fs.mkdirSync(stageDir, { recursive: true });
  fs.copyFileSync(binPath, path.join(stageDir, binName));
  fs.chmodSync(path.join(stageDir, binName), 0o755);
  fs.copyFileSync(path.join(ROOT, 'packaging/install.sh'), path.join(stageDir, 'install.sh'));
  fs.chmodSync(path.join(stageDir, 'install.sh'), 0o755);
  fs.copyFileSync(path.join(ROOT, 'packaging/install.ps1'), path.join(stageDir, 'install.ps1'));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(stageDir, 'LICENSE'));
  fs.writeFileSync(path.join(stageDir, 'THIRD_PARTY_NOTICES.md'), thirdPartyNotices());
}

/** @param {string} stageDir */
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

/** @param {import('./package-types.ts').PackageOptions} [opts] */
export async function buildLocalPackages(opts = {}) {
  const source = path.join(ROOT, 'public');
  const profile = profileName(opts.profile || 'standard');
  if (profile !== 'standard' && profile !== 'full') throw new Error('离线包请选择 standard 或 full。');
  const offered = checkResources(source, profile, currentRelease);
  const inventory = selectInventory(offered, profile);
  const platformTarget = opts.platformTarget || `${process.platform}-${process.arch}`;
  if (!/^[\w.-]+$/.test(platformTarget)) throw new Error('非法平台标识。');
  const binName = platformTarget.startsWith('windows') || process.platform === 'win32' ? 'sizhi.exe' : 'sizhi';
  const stageRoot = path.resolve(opts.stageRoot || path.join(ROOT, '.cache/sizhi-packages'));
  const outDir = path.resolve(opts.outDir || path.join(ROOT, 'release-dist/packages'));
  fs.mkdirSync(stageRoot, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const bundleWork = path.join(ROOT, '.cache/sizhi-pack');
  const seaOut = path.join(ROOT, 'release-dist', binName);
  /**
   * @param {import('./package-types.ts').PackageId['profile']} kind
   * @param {import('../lib/resources/manifest.ts').Inventory} catalog
   * @param {string} dest
   */
  async function buildEntry(kind, catalog, dest) {
    const release = { releaseId: crypto.randomUUID(), profile: kind, resourceIdentity: catalog.identity };
    const { bundleFile, sizeBytes } = await buildJsBundle({ workDir: bundleWork, release });
    const sea = buildWithNodeSea(bundleFile, dest);
    console.log(`[package:local] ${kind} 独立入口 ${release.releaseId}（${(sea.sizeBytes / 1048576).toFixed(2)} MB）`);
    return { sea, bundleBytes: sizeBytes, release };
  }
  const { sea, bundleBytes, release: light } = await buildEntry('small', offered, seaOut);
  const { sea: offlineSea, release: complete } = await buildEntry(profile, inventory, path.join(bundleWork, binName));

  const smallName = `sizhi-${platformTarget}-small`;
  const offlineName = `sizhi-${platformTarget}-${profile === 'standard' ? 'offline' : 'full'}`;
  const smallStage = path.join(stageRoot, smallName);
  const offlineStage = path.join(stageRoot, offlineName);
  fs.rmSync(smallStage, { recursive: true, force: true });
  fs.rmSync(offlineStage, { recursive: true, force: true });

  copyCommonFiles(smallStage, sea.file, binName);
  copyCommonFiles(offlineStage, offlineSea.file, binName);
  fs.writeFileSync(path.join(smallStage, 'runtime-index.json'), JSON.stringify(offered) + '\n');
  await buildLightweightWebUiToStage(smallStage);
  fs.cpSync(path.join(smallStage, 'web-ui'), path.join(offlineStage, 'web-ui'), { recursive: true });
  const agentHelp = '首次接入默认使用通用目录 .agents/skills。终端可分步选择。脚本用 --setup-agent --scope user --yes，PowerShell 用 -SetupAgent -Scope user -Yes。选装专用 Skill 和 MCP 可追加 --agent cursor --with-mcp 或 -Agent cursor -WithMcp。';
  fs.writeFileSync(path.join(smallStage, 'README-PACKAGE.txt'), [
    '司直 sizhi 小首包（不含模型 WASM 分包；首次调用自动从静态资源站拉取并缓存）',
    agentHelp,
    `安装：bash install.sh [--prefix ~/.local] [--setup-agent]  或直接运行 ./${binName}`,
    '本地试算：./' + binName + ' selfcheck <bundle.json> --base-url <静态资源URL> --cache-dir <缓存目录>',
    '断网复跑：./' + binName + ' selfcheck <bundle.json> --offline --cache-dir <缓存目录>',
    '默认公网资源地址：https://king-ty.github.io/sizhi/ （也可用环境变量 SIZHI_BASE_URL / SIZHI_OFFLINE=1 / SIZHI_CACHE_DIR）',
    '本地网页 + API + Streamable HTTP MCP 一体化服务：./' + binName + ' serve（内置 web-ui 页面，仅监听本机回环，API/MCP 需 token）',
  ].join('\n') + '\n', 'utf8');
  sealPackage(smallStage, 'small', offered, light);

  const resources = path.join(offlineStage, 'resources');
  copyResources(source, resources, inventory);
  checkResources(resources, profile, { ...currentRelease, identity: inventory.identity });
  fs.writeFileSync(path.join(offlineStage, 'README-PACKAGE.txt'), [
    profile === 'full' ? '司直 sizhi 完整离线包（包括所有扩展）' : '司直 sizhi 标准离线包（Scan、模型、语料与图，SQLite、Z3、证明引擎另装）',
    agentHelp,
    `安装：bash install.sh [--prefix ~/.local] [--setup-agent]  或直接运行 ./${binName}（自动查找同级 resources/）`,
    '强制离线自证：./' + binName + ' selfcheck <bundle.json> --offline；离线网页+API+MCP：./' + binName + ' serve --offline',
    '注意：包内 resources/ 只含运行时资源（索引、参数分包、锁定语料与 WASM），不含任何测试向量或预计算表（qa-data）。',
  ].join('\n') + '\n', 'utf8');
  sealPackage(offlineStage, profile, inventory, complete);

  // 目录布局防呆：两个运行包内都不允许出现 qa-data / manifest.json / catalog.json / precompute-* / verification-vectors.json
  for (const base of [smallStage, offlineStage]) {
    /**
     * @param {string} d
     * @returns {string[]}
     */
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
  await portableArchive(smallTar, stageRoot, [smallName]);
  await portableArchive(offlineTar, stageRoot, [offlineName]);

  const archiveHashes = { small: sha256File(smallTar), [profile]: sha256File(offlineTar) };
  for (const [file, digest] of [[smallTar, archiveHashes.small], [offlineTar, archiveHashes[profile]]]) {
    fs.writeFileSync(`${file}.sha256`, `${digest}  ${path.basename(file)}\n`);
  }
  /** @param {string} f */
  const relative = (f) => path.relative(ROOT, f).split(path.sep).join('/');
  /** @type {import('./package-types.ts').PackageSummary} */
  const summary = {
    ...currentRelease, profile, resourceIdentity: inventory.identity, stats: inventory.stats,
    platformTarget,
    binName,
    bundleBytes,
    seaBinary: relative(sea.file),
    seaBytes: sea.sizeBytes,
    smallStageDir: relative(smallStage),
    offlineStageDir: relative(offlineStage),
    archiveHashes,
    smallTar: relative(smallTar),
    smallTarBytes: fs.statSync(smallTar).size,
    offlineTar: relative(offlineTar),
    offlineTarBytes: fs.statSync(offlineTar).size,
  };
  // Optional import packs are independently requested and validated.
  if (opts.extensions) {
    /** @type {NonNullable<import('./package-types.ts').PackageSummary['extensions']>} */
    const archives = {};
    for (const id of extensions) {
      const file = await packageArtifact(id, false, outDir);
      archives[id] = relative(file);
      summary.archiveHashes[id] = sha256File(file);
    }
    summary.extensions = archives;
  }
  if (opts.sqlite) {
    const sqlite = await buildSqliteOfflineImportPack({ publicDir: source, outDir: path.join(ROOT, 'release-dist') });
    summary.sqliteSearchPackTar = relative(sqlite.path);
    summary.sqliteSearchPackSha256 = relative(sqlite.sha256File);
    summary.sqliteSearchPackBytes = sqlite.bytes;
  }
  fs.writeFileSync(path.join(outDir, 'packages-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const tIdx = args.indexOf('--platform-target');
  const profile = args.indexOf('--profile');
  buildLocalPackages({
    profile: profile >= 0 ? profileName(args[profile + 1]) : 'standard',
    sqlite: args.includes('--with-sqlite-pack'), extensions: args.includes('--with-extensions'),
    platformTarget: tIdx >= 0 ? args[tIdx + 1] : undefined,
  })
    .then((s) => {
      console.log(`[package:local] 完成：小首包 ${(s.smallTarBytes / 1048576).toFixed(2)} MB，${s.profile} 离线包 ${(s.offlineTarBytes / 1048576).toFixed(2)} MB`);
    })
    .catch((e) => {
      console.error(`[package:local] 失败：${e?.stack || e?.message || e}`);
      process.exit(1);
    });
}
