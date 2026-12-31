#!/usr/bin/env node
// Build local executable candidates (`sizhi` single binary via Bun --compile or Node SEA, plus JS bundle).
// Never commits binaries; outputs go to release-dist/ (gitignored).
// Usage:
//   node scripts/build-exe.mjs --target js|bun|sea|all [--out-dir release-dist] [--resources dir]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { buildInfo } from '../cli/build-info.mjs';
import { confirmationScript, portableBuild } from './portable-build.mjs';
import { extensionCatalog } from '../lib/resources/extensions.ts';
import { assertPortableBytes } from './release-privacy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/**
 * @param {string} envKey
 * @param {string} name
 * @param {string[]} [fallbacks]
 */
function findTool(envKey, name, fallbacks = []) {
  const configured = process.env[envKey];
  if (configured && fs.existsSync(configured)) return configured;
  for (const f of fallbacks) if (fs.existsSync(f)) return f;
  return name;
}

/**
 * @param {string} fromFile
 * @param {string} toFile
 */
function toPosixRel(fromFile, toFile) {
  const r = path.relative(path.dirname(fromFile), toFile).split(path.sep).join('/');
  return r.startsWith('.') ? r : `./${r}`;
}

/** @param {string} workDir */
export function generateBundleInputs(workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  const idxPath = path.join(ROOT, 'public/wasm/wasm-packs.json');
  /** @type {import('../lib/bridge/wasm-module.ts').WasmPackIndexFile} */
  const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const mjsNames = [...new Set((idx.packs || []).map((p) => p.mjs))];
  if (mjsNames.length === 0) throw new Error('public/wasm/wasm-packs.json 无分包，请先运行 build:wasm');

  const lines = [];
  mjsNames.forEach((mjs, i) => {
    const absMjs = path.join(ROOT, 'public/wasm', mjs);
    lines.push(`import g${i} from ${JSON.stringify(toPosixRel(path.join(workDir, 'glue-registry.mjs'), absMjs))};`);
  });
  lines.push(`export const glueRegistry = { ${mjsNames.map((m, i) => `${JSON.stringify(m)}: g${i}`).join(', ')} };`);
  const glueRegistryPath = path.join(workDir, 'glue-registry.mjs');
  fs.writeFileSync(glueRegistryPath, lines.join('\n') + '\n', 'utf8');

  const nodeRtAbs = path.join(ROOT, 'cli/node-runtime.mjs');
  const sizhiAbs = path.join(ROOT, 'cli/sizhi.mjs');
  const entryPath = path.join(workDir, 'entry.mjs');
  const entrySrc = [
    `import { glueRegistry } from './glue-registry.mjs';`,
    `import { setBundledGlueRegistry } from ${JSON.stringify(toPosixRel(entryPath, nodeRtAbs))};`,
    `import { runSizhiMain } from ${JSON.stringify(toPosixRel(entryPath, sizhiAbs))};`,
    `setBundledGlueRegistry(glueRegistry);`,
    `runSizhiMain(process.argv.slice(2)).then((code) => {`,
    `  if (typeof code === 'number') process.exitCode = code;`,
    `}).catch((e) => {`,
    `  process.stderr.write(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }) + '\\n');`,
    `  process.exitCode = 2;`,
    `});`,
  ].join('\n');
  fs.writeFileSync(entryPath, entrySrc + '\n', 'utf8');
  return { entryPath, glueRegistryPath };
}

/** @param {{workDir?: string, outFile?: string, release?: import('./package-types.ts').PackageId}} [opts] */
export async function buildJsBundle(opts = {}) {
  const workDir = opts.workDir || path.join(ROOT, '.cache/sizhi-pack');
  fs.mkdirSync(workDir, { recursive: true });
  const { entryPath } = generateBundleInputs(workDir);
  const outFile = opts.outFile || path.join(workDir, 'bundle.cjs');
  const skillMd = fs.readFileSync(path.join(ROOT, 'skills/legal-verifier/SKILL.md'), 'utf8');
  const examplesDir = path.join(ROOT, 'skills/legal-verifier/examples');
  /** @type {Record<string, string>} */
  const skillExamples = {};
  for (const name of ['selfcheck.example.json', 'selfcheck.reject.example.json', 'selfcheck.elimination.example.json']) {
    skillExamples[name] = fs.readFileSync(path.join(examplesDir, name), 'utf8');
  }

  const inventory = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/model-data/resource-hashes.json'), 'utf8'));
  const hashes = inventory.hashes ?? {};
  const proofPins = Object.fromEntries(['proof/index.json', 'wasm-z3/z3_bridge.mjs', 'wasm-z3/z3_bridge.wasm']
    .map(file => [file, hashes[file]]));
  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: outFile,
    minify: true,
    legalComments: 'none',
    banner: { js: 'const __SIZHI_BUNDLE_META_URL__ = require("node:url").pathToFileURL(__filename).href;' },
    define: {
      'import.meta.url': '__SIZHI_BUNDLE_META_URL__',
      'globalThis.__SIZHI_BUNDLED__': 'true',
      'globalThis.__SIZHI_CONFIRMATION__': JSON.stringify(confirmationScript()),
      'globalThis.__SIZHI_PORTABLE__': JSON.stringify(portableBuild(inventory)),
      'globalThis.__SIZHI_EXTENSIONS__': JSON.stringify(extensionCatalog(inventory)),
      'globalThis.__SIZHI_PROOF_PINS__': JSON.stringify(proofPins),
      'globalThis.__SIZHI_BUILD_INFO__': JSON.stringify({ ...buildInfo(), ...opts.release }),
      'globalThis.__SIZHI_VERSION__': JSON.stringify(PKG.version),
      'globalThis.__SIZHI_EMBEDDED_SKILL_MD__': JSON.stringify(skillMd),
      'globalThis.__SIZHI_EMBEDDED_SKILL_EXAMPLES__': JSON.stringify(skillExamples),
    },
    logLevel: 'warning',
  });
  return { bundleFile: outFile, sizeBytes: fs.statSync(outFile).size };
}

/**
 * @param {string} bundleFile
 * @param {string} outFile
 */
export function buildWithBun(bundleFile, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const bunBin = findTool('BUN_BIN', 'bun', [
    '/tmp/sizhi-poc-tools/node_modules/.bin/bun',
    path.join(os.homedir(), '.bun/bin/bun'),
  ]);
  execFileSync(bunBin, ['build', '--compile', bundleFile, '--outfile', outFile], {
    cwd: ROOT,
    stdio: 'pipe',
    timeout: 300_000,
    encoding: 'utf8',
  });
  fs.chmodSync(outFile, 0o755);
  return { file: outFile, sizeBytes: fs.statSync(outFile).size };
}

function resolvePostjectRunner() {
  if (process.env.POSTJECT_BIN && fs.existsSync(process.env.POSTJECT_BIN)) {
    return process.env.POSTJECT_BIN.endsWith('.js')
      ? { cmd: process.execPath, prefix: [process.env.POSTJECT_BIN] }
      : { cmd: process.env.POSTJECT_BIN, prefix: [] };
  }
  const candidates = [];
  try {
    candidates.push(path.join(path.dirname(require.resolve('postject/package.json')), 'dist', 'cli.js'));
  } catch {}
  candidates.push(path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js'));
  for (const cli of candidates) {
    if (fs.existsSync(cli)) return { cmd: process.execPath, prefix: [cli] };
  }
  return { cmd: 'postject', prefix: [] };
}

/**
 * @param {string} bundleFile
 * @param {string} outFile
 */
export function buildWithNodeSea(bundleFile, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const workDir = path.dirname(bundleFile);
  const blobPath = path.join(workDir, 'sea-prep.blob');
  const cfgPath = path.join(workDir, 'sea-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    main: path.basename(bundleFile),
    output: path.basename(blobPath),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  }, null, 2));

  execFileSync(process.execPath, ['--experimental-sea-config', path.basename(cfgPath)], { cwd: workDir, stdio: 'pipe', timeout: 120_000 });
  assertPortableBytes(fs.readFileSync(blobPath), 'SEA');
  fs.copyFileSync(process.execPath, outFile);
  fs.chmodSync(outFile, 0o755);

  if (process.platform === 'darwin') {
    try { execFileSync('codesign', ['--remove-signature', outFile], { stdio: 'pipe' }); } catch { /* unsigned copy ok */ }
  }

  const postjectRunner = resolvePostjectRunner();
  const args = [...postjectRunner.prefix, outFile, 'NODE_SEA_BLOB', blobPath, '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'];
  if (process.platform === 'darwin') args.push('--macho-segment-name', 'NODE_SEA');
  execFileSync(postjectRunner.cmd, args, { stdio: 'pipe', timeout: 120_000, encoding: 'utf8' });

  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--sign', '-', '--force', outFile], { stdio: 'pipe', timeout: 60_000 });
  }
  assertPortableBytes(fs.readFileSync(outFile), 'sizhi', true);
  return { file: outFile, sizeBytes: fs.statSync(outFile).size };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const targetIdx = args.indexOf('--target');
  const target = targetIdx >= 0 ? args[targetIdx + 1] : 'all';
  const outIdx = args.indexOf('--out-dir');
  const outDir = path.resolve(outIdx >= 0 ? args[outIdx + 1] : path.join(ROOT, 'release-dist'));
  fs.mkdirSync(outDir, { recursive: true });

  const run = async () => {
    const t0 = Date.now();
    const { bundleFile, sizeBytes } = await buildJsBundle();
    console.log(`[build:exe] esbuild JS bundle 完成：${(sizeBytes / 1024 / 1024).toFixed(2)} MB（${Date.now() - t0} ms）`);
    /**
     * @type {{bundleBytes:number, bun?:ReturnType<typeof buildWithBun>, sea?:ReturnType<typeof buildWithNodeSea>, bunError?:string, seaError?:string}}
     */
    const summary = { bundleBytes: sizeBytes };
    if (target === 'bun' || target === 'all') {
      try {
        const r = buildWithBun(bundleFile, path.join(outDir, 'sizhi-bun'));
        summary.bun = r;
        console.log(`[build:exe] Bun 单文件产出：${(r.sizeBytes / 1024 / 1024).toFixed(2)} MB -> ${r.file}`);
      } catch (e) {
        summary.bunError = e instanceof Error ? e.message : String(e);
        console.error(`[build:exe] Bun --compile 失败：${summary.bunError.slice(0, 500)}`);
      }
    }
    if (target === 'sea' || target === 'all') {
      try {
        const r = buildWithNodeSea(bundleFile, path.join(outDir, 'sizhi-sea'));
        summary.sea = r;
        console.log(`[build:exe] Node SEA 单文件产出：${(r.sizeBytes / 1024 / 1024).toFixed(2)} MB -> ${r.file}`);
      } catch (e) {
        summary.seaError = e instanceof Error ? e.message : String(e);
        console.error(`[build:exe] Node SEA 失败：${summary.seaError.slice(0, 500)}`);
      }
    }
    if (summary.seaError || (target === 'bun' && summary.bunError)) process.exitCode = 1;
    if (summary.sea) summary.sea.file = path.basename(summary.sea.file);
    if (summary.bun) summary.bun.file = path.basename(summary.bun.file);
    fs.writeFileSync(path.join(outDir, 'build-summary.json'), JSON.stringify(summary, null, 2));
  };
  run().catch((e) => {
    console.error(`[build:exe] 失败：${e?.stack || e?.message || e}`);
    process.exit(1);
  });
}
