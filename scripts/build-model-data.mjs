#!/usr/bin/env node
// Full-library bridge builder for upstream LegalModel models.
// 1. Scans all CnLaw .lean module names (not whitelist); builds missing upstream .olean via batched `lake build +Mod`.
// 2. Extracts signatures & generates recursive JSON codecs in shards of 100 modules (resumable).
// 3. Generates multi-file Batch wrappers + binary-search dispatch root (pure prelude, no Std.HashMap runtime imports).
// 4. Compiles native bridge executable directly from .lean/.c (no concurrent Lake lock needed).
// 5. Runs real native model executions for ≥5 schema test vectors per model and precompute bundles.
// 6. Marks quoteVerbatim via locked corpus, emits catalog/manifest and full-corpus packs.

import { loadUnitRegistry } from './quantity-table.ts';
import { applyUnitRegistry } from './quantity-coverage.ts';
import { saveBuildReview } from './quantity-upgrade.ts';
import { reportSources, reviewQuantities } from './quantity-review.ts';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { linkModelEditions } from '../lib/verify/edition.ts';
import { locateModelSource } from '../lib/verify/model-source.ts';
import { collectResults, requireEntry, requireSuccess } from './native-results.ts';
import { buildCorpusRegistry } from './build-corpus-packs.mjs';
import { loadUpstreamLawRegistries, resolveLawTitlesOrThrow, quoteVerbatimCorpusCandidates } from './law-source-titles.mjs';
import { exportRuntimeModelData, stripFactHintDeep, SPEC_PACK_SIZE } from './runtime-model-export.mjs';
import { certifyIntervals } from './build-intervals.mjs';
import { writeResourceHashes } from './runtime-hashes.mjs';
import { buildSearchTextPacks, buildSqliteFts5Packs, buildModelTextRows, collectCorpusArticleRows } from './build-search-packs.mjs';
import { buildLawGraphPacks, resolveGraphSources } from './build-law-graph.mjs';
import { buildLawBasisPack } from './build-law-basis.mjs';

export { SPEC_PACK_SIZE, exportRuntimeModelData };
import { generateInputCombinations, generateSchemaSamples, cartesian, domainForParam } from './schema-samples.mjs';
import {
  leanEnv, leanPrefix, mapPool, computeModuleClosure, leanCompileFile, leancToObj,
} from './bridge-compile.mjs';

export { cartesian, generateInputCombinations, domainForParam };

/** @typedef {import('../lib/bridge/types.ts').ModelSpec} ModelSpec */
/** @typedef {import('./bridge-types.ts').Extraction} Extraction */
/** @typedef {import('./bridge-types.ts').ReadyModel} ReadyModel */
/** @typedef {import('./bridge-types.ts').QuoteMatch} QuoteMatch */

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = leanEnv();
const SHARD_SIZE = 100;
const EXTRACT_VERSION = 'sizhi-bridge-extract-v4';
const PRECOMPUTE_SAMPLE_LIMIT = 32;
const PRECOMPUTE_EXHAUSTIVE_LIMIT = 512;

/**
 * @param {string} outDir
 * @param {{upstreamCommit:string}} manifestObj
 * @param {ModelSpec[]} fullModels
 */
export function exportSpecSummaryFiles(outDir, manifestObj, fullModels) {
  return exportRuntimeModelData(outDir, manifestObj?.upstreamCommit || '', fullModels);
}

export { stripFactHintDeep };

/** @param {unknown} s */
export function normWs(s) {
  return String(s).replace(/[\s\u3000\u00a0\u200b]+/g, '');
}

/** @param {Buffer} buf */
function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {Omit<import('node:child_process').ExecFileSyncOptions,'encoding'>} [opts]
 */
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: ROOT, env: ENV, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
}

/**
 * @param {string} dir
 * @param {string} ext
 * @returns {string[]}
 */
function walkFiles(dir, ext) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p, ext));
    else if (ent.isFile() && (!ext || ent.name.endsWith(ext))) out.push(p);
  }
  return out.sort();
}

/** @param {string} subRoot */
export function listUpstreamModules(subRoot) {
  const dirs = fs.readdirSync(subRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('Cn') && e.name !== '.lake' && e.name !== 'CnLawNormVerify')
    .map((e) => path.join(subRoot, e.name));
  const files = dirs.flatMap((d) => walkFiles(d, '.lean')).sort();
  return [...new Set(files.map((abs) => path.relative(subRoot, abs).split(path.sep).join('/').replace(/\.lean$/, '').replace(/\//g, '.')))].sort();
}

/**
 * @param {string} src
 * @param {string} dst
 */
function copyIfChanged(src, dst) {
  const content = fs.readFileSync(src);
  if (fs.existsSync(dst) && fs.readFileSync(dst).equals(content)) return;
  fs.writeFileSync(dst, content);
}

/** @param {string[]} mods */
function modListHashOf(mods) {
  return sha256(Buffer.from(mods.join('\n'), 'utf8'));
}

/**
 * @param {string} subRoot
 * @param {string} lawId
 * @param {string} article
 */
export function findCorpusFile(subRoot, lawId, article) {
  const base = String(article).split(/[_.]/)[0];
  const candidates = [
    path.join(subRoot, 'corpus', 'national', lawId, 'articles'),
    path.join(subRoot, 'corpus', 'administrative_penalty_law'),
    path.join(subRoot, 'corpus', 'legal_aid_law'),
  ];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    const re = new RegExp(`^第0*${base}条\\.md$`);
    const hit = files.find((f) => re.test(f));
    if (hit) return path.join(dir, hit);
  }
  return null;
}

/**
 * @param {string} subRoot
 * @returns {import('./bridge-types.ts').CorpusIndex}
 */
function buildLawCorpusIndex(subRoot) {
  /** @type {Map<string, string>} */
  const titleMap = new Map();
  /** @type {import('./bridge-types.ts').CorpusIndex['filesByLaw']} */
  const filesByLaw = new Map();
  const natRoot = path.join(subRoot, 'corpus', 'national');
  if (fs.existsSync(natRoot)) {
    for (const lawId of fs.readdirSync(natRoot).sort()) {
      const dir = path.join(natRoot, lawId);
      if (!fs.statSync(dir).isDirectory()) continue;
      const metaPath = path.join(dir, 'source.json');
      if (fs.existsSync(metaPath)) {
        try {
          const metas = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          const meta = Array.isArray(metas) ? metas[0] : metas;
          if (meta && meta.title_zh) titleMap.set(lawId, meta.title_zh);
        } catch { /* ignore malformed source metadata */ }
      }
      const absFiles = [
        ...walkFiles(path.join(dir, 'articles'), '.md'),
        ...fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => path.join(dir, f)),
      ].sort();
      const items = [];
      for (const abs of absFiles) {
        const buf = fs.readFileSync(abs);
        const text = buf.toString('utf8');
        const am = /第0*(\d+)条/.exec(path.basename(abs));
        items.push({
          file: path.relative(subRoot, abs).split(path.sep).join('/'),
          article: am ? String(Number(am[1])) : undefined,
          text,
          ntext: normWs(text),
          sha256: sha256(buf),
        });
      }
      filesByLaw.set(lawId, items);
    }
  }
  return { titleMap, filesByLaw };
}

/**
 * @param {import('./bridge-types.ts').CorpusIndex} index
 * @param {string} lawId
 * @param {string} article
 * @param {string | undefined} quote
 * @returns {QuoteMatch}
 */
function lookupQuoteVerbatim(index, lawId, article, quote) {
  const nq = normWs(quote || '');
  if (!nq) return { quoteVerbatim: false };
  const items = index.filesByLaw.get(lawId);
  if (!items || items.length === 0) {
    return { quoteVerbatim: false };
  }
  const baseArt = String(article || '').split(/[_.]/)[0];
  const inArticle = items.filter((f) => f.article === baseArt && f.ntext.includes(nq));
  if (inArticle.length > 0) {
    return { quoteVerbatim: true, quoteSourceFile: inArticle[0].file, quoteFileSha256: inArticle[0].sha256 };
  }
  const inLaw = items.find((f) => f.ntext.includes(nq));
  if (inLaw) return { quoteVerbatim: true, quoteSourceFile: inLaw.file, quoteFileSha256: inLaw.sha256 };
  return { quoteVerbatim: false };
}

/**
 * @param {string} subRoot
 * @param {string[]} allModules
 * @param {boolean} skipUpstreamBuild
 */
function ensureUpstreamOLeans(subRoot, allModules, skipUpstreamBuild) {
  /** @param {string} m */
  const oleanPath = (m) => path.join(subRoot, '.lake', 'build', 'lib', 'lean', `${m.replace(/\./g, '/')}.olean`);
  /** @param {string} m */
  const cPath = (m) => path.join(subRoot, '.lake', 'build', 'ir', `${m.replace(/\./g, '/')}.c`);
  const missing = allModules.filter((m) => !fs.existsSync(oleanPath(m)) || !fs.existsSync(cPath(m)));
  if (missing.length === 0) {
    console.log(`[bridge] 上游 ${allModules.length} 个模块 .olean/.c 已全部就绪。`);
    return;
  }
  if (skipUpstreamBuild) {
    console.log(`[bridge] 跳过上游编译，当前缺失 ${missing.length} 个模块 .olean/.c，将仅处理已就绪模块。`);
    return;
  }
  console.log(`[bridge] 分批显式 lake build 缺失上游模块：${missing.length} 个...`);
  const batches = [];
  for (let i = 0; i < missing.length; i += SHARD_SIZE) batches.push(missing.slice(i, i + SHARD_SIZE));
  /** @type {Array<{module:string,error:string}>} */
  const failed = [];
  batches.forEach((batch, bi) => {
    try {
      run('lake', ['build', '--quiet', ...batch.map((m) => `+${m}`)], {
        cwd: subRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60 * 60 * 1000,
      });
    } catch (e) {
      console.warn(`[bridge] 批次 ${bi + 1} 整体失败，降级逐模块编译：${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
      for (const m of batch) {
        if (fs.existsSync(oleanPath(m)) && fs.existsSync(cPath(m))) continue;
        try {
          run('lake', ['build', '--quiet', `+${m}`], { cwd: subRoot, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30 * 60 * 1000 });
        } catch (err) {
          failed.push({ module: m, error: (err instanceof Error ? err.message : String(err)).slice(-600) });
        }
      }
    }
    if ((bi + 1) % 2 === 0 || bi + 1 === batches.length) {
      console.log(`[bridge] 上游编译进度 ${bi + 1}/${batches.length} 批`);
    }
  });
  fs.writeFileSync(path.join(ROOT, '.cache/bridge/upstream-build-failures.json'), JSON.stringify(failed, null, 2), 'utf8');
  console.log(`[bridge] 上游分批编译结束，未成功模块 ${failed.length} 个。`);
}

/**
 * @param {string[]} parts
 * @returns {string}
 */
function balancedConcat(parts) {
  if (parts.length === 0) return '#[]';
  if (parts.length === 1) return parts[0];
  const mid = Math.floor(parts.length / 2);
  return `(${balancedConcat(parts.slice(0, mid))} ++ ${balancedConcat(parts.slice(mid))})`;
}

/**
 * @param {import('./bridge-types.ts').DispatchEntry[]} entries
 * @param {string} cliTailText
 * @param {{noMain?:boolean}} [opts]
 */
function generateRootWrapperSource(entries, cliTailText, opts = {}) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (let i = 1; i < sorted.length; i += 1) {
    if (!(sorted[i - 1].id < sorted[i].id)) throw new Error(`dispatch 表排序不满足码元严格递增：${sorted[i - 1].id} vs ${sorted[i].id}`);
  }
  const batchMods = [...new Set(sorted.map((e) => e.wrapperModule || `Batch_${e.batchTag}`))].sort();
  const imports = ['import BJson', 'import BridgeRuntime', ...batchMods.map((m) => `import ${m}`), 'set_option maxRecDepth 200000', 'set_option maxHeartbeats 8000000'].join('\n');
  const lines = sorted.map((e) => {
    const ns = e.wrapperNamespace || `RuleSandbox.Batch_${e.batchTag}`;
    const fnName = e.runFnName || `run_${e.localRunIdx}`;
    return `  (${JSON.stringify(e.id)}, ${ns}.${fnName})`;
  });
  const chunks = [];
  for (let i = 0; i < lines.length; i += 80) chunks.push(`#[\n${lines.slice(i, i + 80).join(',\n')}\n]`);
  const arrExpr = balancedConcat(chunks);
  const entriesDef = `def allTableArr : Array (String × RuleSandbox.Bridge.ModelRunner) :=\n  ${arrExpr}\n`;
  const lookup = `
def findModelRunnerFuel (arr : Array (String × RuleSandbox.Bridge.ModelRunner)) (id : String) (fuel : Nat) (lo hi : Nat) : Option RuleSandbox.Bridge.ModelRunner :=
  match fuel with
  | 0 => none
  | fuel + 1 =>
    if lo >= hi then none
    else
      let mid := lo + (hi - lo) / 2
      if h : mid < arr.size then
        let p := arr[mid]
        if p.1 == id then some p.2
        else if p.1 < id then findModelRunnerFuel arr id fuel (mid + 1) hi
        else findModelRunnerFuel arr id fuel lo mid
      else none

def findModelRunner (arr : Array (String × RuleSandbox.Bridge.ModelRunner)) (id : String) : Option RuleSandbox.Bridge.ModelRunner :=
  findModelRunnerFuel arr id (arr.size + 1) 0 arr.size

def dispatchById (modelId : String) (args : Array RuleSandbox.BJson.Val) : Except String RuleSandbox.BJson.Val :=
  match findModelRunner allTableArr modelId with
  | some f => f args
  | none => .error ("未接入的可算模型 id: " ++ modelId)
`;
  const tail = opts.noMain ? cliTailText.replace(/def main \(args : List String\) : IO UInt32 := do[\s\S]*$/, '') : cliTailText;
  return `${imports}\n\n${entriesDef}\n${lookup}\n${tail}\n`;
}

export { generateRootWrapperSource };

/**
 * @param {string} subRoot
 * @param {string} oleanDir
 */
function makeBridgeLeanEnv(subRoot, oleanDir) {
  const prefix = leanPrefix();
  return leanEnv({
    LEAN_PATH: [oleanDir, path.join(subRoot, '.lake/build/lib/lean'), path.join(prefix, 'lib', 'lean')].join(path.delimiter),
  });
}

/** @param {{updateAnchors?:boolean,skipUpstreamBuild?:boolean,forceExtract?:boolean}} [opts] */
export async function buildModelData(opts = {}) {
  const updateAnchors = Boolean(opts.updateAnchors);
  const skipUpstreamBuild = Boolean(opts.skipUpstreamBuild || process.env.SIZHI_SKIP_UPSTREAM_BUILD === '1');
  const forceExtract = Boolean(opts.forceExtract || process.env.SIZHI_FORCE_EXTRACT === '1');

  const upstreamCfgPath = path.join(ROOT, 'config/upstream.json');
  /** @type {import('./bridge-types.ts').BridgeConfig} */
  const cfg = JSON.parse(fs.readFileSync(upstreamCfgPath, 'utf8'));
  const subRoot = path.resolve(ROOT, cfg.submodulePath);
  const actualCommit = run('git', ['-C', subRoot, 'rev-parse', 'HEAD']).trim();
  if (actualCommit !== cfg.commit) {
    throw new Error(`submodule commit ${actualCommit} 与 config/upstream.json 的 ${cfg.commit} 不一致，拒绝构建`);
  }

  const cacheDir = path.join(ROOT, '.cache/bridge');
  const srcDir = path.join(cacheDir, 'gen-src');
  const extractDir = path.join(srcDir, 'extract');
  const oleanDir = path.join(cacheDir, 'gen-olean');
  const cDir = path.join(cacheDir, 'gen-c');
  const objDir = path.join(cacheDir, 'native-obj');
  const binDir = path.join(cacheDir, 'bin');
  const shardDir = path.join(cacheDir, 'shards');
  for (const d of [cacheDir, srcDir, extractDir, oleanDir, cDir, objDir, binDir, shardDir]) fs.mkdirSync(d, { recursive: true });

  const allModules = listUpstreamModules(subRoot);
  console.log(`[bridge] 上游全库模块数：${allModules.length}`);
  ensureUpstreamOLeans(subRoot, allModules, skipUpstreamBuild);

  const readyModules = allModules.filter((m) => {
    const rel = `${m.replace(/\./g, '/')}`;
    return fs.existsSync(path.join(subRoot, '.lake/build/lib/lean', `${rel}.olean`))
      && fs.existsSync(path.join(subRoot, '.lake/build/ir', `${rel}.c`));
  });
  console.log(`[bridge] 具备 .olean 与 .c 的可提取模块数：${readyModules.length}`);

  for (const f of ['BJson.lean', 'BridgeRuntime.lean', 'BridgeMeta.lean']) {
    copyIfChanged(path.join(ROOT, 'bridge/lean', f), path.join(srcDir, f));
  }
  const bridgeEnv = makeBridgeLeanEnv(subRoot, oleanDir);
  const leanPrefixDir = leanPrefix();

  console.log('[bridge] 编译基础桥接 Lean 模块（BJson / BridgeRuntime / BridgeMeta）...');
  await leanCompileFile({ leanFile: path.join(srcDir, 'BJson.lean'), moduleName: 'BJson', rootDir: srcDir, oleanDir, cDir, env: bridgeEnv, useCache: true });
  await Promise.all([
    leanCompileFile({ leanFile: path.join(srcDir, 'BridgeRuntime.lean'), moduleName: 'BridgeRuntime', rootDir: srcDir, oleanDir, cDir, env: bridgeEnv, useCache: true, cacheDeps: [path.join(oleanDir, 'BJson.olean')] }),
    leanCompileFile({ leanFile: path.join(srcDir, 'BridgeMeta.lean'), moduleName: 'BridgeMeta', rootDir: srcDir, oleanDir, cDir, env: bridgeEnv, useCache: true, cacheDeps: [path.join(oleanDir, 'BJson.olean')] }),
  ]);

  const shardVersion = sha256(Buffer.from([
    EXTRACT_VERSION,
    fs.readFileSync(path.join(srcDir, 'BridgeMeta.lean'), 'utf8'),
    fs.readFileSync(path.join(srcDir, 'BridgeRuntime.lean'), 'utf8'),
    fs.readFileSync(path.join(srcDir, 'BJson.lean'), 'utf8'),
  ].join('\n'), 'utf8'));

  const moduleBatches = [];
  for (let i = 0; i < readyModules.length; i += SHARD_SIZE) moduleBatches.push(readyModules.slice(i, i + SHARD_SIZE));
  console.log(`[bridge] 元程序分片提取：共 ${moduleBatches.length} 片（每片 ${SHARD_SIZE} 模块）`);

  const shardInfos = moduleBatches.map((mods, bi) => {
    const tag = `b${String(bi).padStart(3, '0')}`;
    return {
      tag,
      mods,
      metaPath: path.join(shardDir, `${tag}.meta.json`),
      markPath: path.join(shardDir, `${tag}.mark.json`),
      extractLean: path.join(extractDir, `Extract_${tag}.lean`),
    };
  });

  /** @param {{metaPath:string}} s */
  function shardWrapperOutputsExist(s) {
    if (!fs.existsSync(s.metaPath)) return false;
    try {
      /** @type {Extraction[]} */
      const meta = JSON.parse(fs.readFileSync(s.metaPath, 'utf8'));
      return meta.filter((m) => m.typeSupported === true).every((m) => fs.existsSync(path.join(srcDir, `Batch_${m.batchTag}.lean`)));
    } catch { return false; }
  }

  /** @type {Map<string, { hash:string, mtimeMs:number }>} */
  const batchWrapperSnapshot = new Map();
  for (const fn of fs.readdirSync(srcDir)) {
    if (!/^Batch_.*\.lean$/.test(fn)) continue;
    const p = path.join(srcDir, fn);
    const oleanP = path.join(oleanDir, fn.replace(/\.lean$/, '.olean'));
    const cP = path.join(cDir, fn.replace(/\.lean$/, '.c'));
    if (!fs.existsSync(oleanP) || !fs.existsSync(cP)) continue;
    batchWrapperSnapshot.set(fn, { hash: sha256(fs.readFileSync(p)), mtimeMs: fs.statSync(p).mtimeMs });
  }

  await mapPool(shardInfos, 4, async (s) => {
    if (!forceExtract && fs.existsSync(s.markPath) && shardWrapperOutputsExist(s)) {
      try {
        const mark = JSON.parse(fs.readFileSync(s.markPath, 'utf8'));
        if (mark.version === shardVersion && mark.modListHash === modListHashOf(s.mods)) return { tag: s.tag, skipped: true };
      } catch { /* fall through to re-extract */ }
    }
    const importLines = s.mods.map((m) => `import ${m}`).join('\n');
    const modsLit = JSON.stringify(s.mods);
    const src = `import BridgeMeta\n${importLines}\nopen Lean.Elab.Command\nrun_cmd Lean.Elab.Command.liftTermElabM (RuleSandbox.BridgeMeta.runBatchExtraction ${modsLit} ${JSON.stringify(s.metaPath)} ${JSON.stringify(srcDir)} ${JSON.stringify(s.tag)})\n`;
    fs.writeFileSync(s.extractLean, src, 'utf8');
    try {
      await execFileAsync('lean', [`--root=${extractDir}`, s.extractLean], { env: bridgeEnv });
    } catch (e) {
      const detail = e instanceof Error
        ? ['stdout' in e && e.stdout, 'stderr' in e && e.stderr].filter(Boolean).join('\n') || e.message
        : String(e);
      throw new Error(`分片 ${s.tag} 提取失败: ${String(detail).slice(-2000)}`);
    }
    /** @type {Extraction[]} */
    const metaArr = JSON.parse(fs.readFileSync(s.metaPath, 'utf8'));
    const supCount = metaArr.filter((x) => x.typeSupported === true).length;
    fs.writeFileSync(s.markPath, JSON.stringify({ version: shardVersion, modListHash: modListHashOf(s.mods), modCount: s.mods.length, metaCount: metaArr.length, supportedCount: supCount }), 'utf8');
    return { tag: s.tag, skipped: false, metaCount: metaArr.length, supCount };
  });

  let keptWrapperCacheCount = 0;
  for (const [fn, prev] of batchWrapperSnapshot) {
    const p = path.join(srcDir, fn);
    if (!fs.existsSync(p)) continue;
    if (sha256(fs.readFileSync(p)) !== prev.hash) continue;
    const oleanP = path.join(oleanDir, fn.replace(/\.lean$/, '.olean'));
    const cP = path.join(cDir, fn.replace(/\.lean$/, '.c'));
    if (!fs.existsSync(oleanP) || !fs.existsSync(cP)) continue;
    const minOutMtime = Math.min(fs.statSync(oleanP).mtimeMs, fs.statSync(cP).mtimeMs);
    if (minOutMtime < prev.mtimeMs) continue;
    fs.utimesSync(p, new Date(prev.mtimeMs), new Date(prev.mtimeMs));
    keptWrapperCacheCount += 1;
  }
  if (keptWrapperCacheCount > 0) {
    console.log(`[bridge] 分片重提取后 ${keptWrapperCacheCount} 个 Batch wrapper 源码字节未变，保留原 mtime 以复用已编译缓存。`);
  }

  /** @type {Extraction[]} */
  const allMeta = [];
  for (const s of shardInfos) {
    allMeta.push(...JSON.parse(fs.readFileSync(s.metaPath, 'utf8')));
  }
  /** @type {Map<string, Extraction>} */
  const dedupMetaMap = new Map();
  for (const m of allMeta) if (!dedupMetaMap.has(m.id)) dedupMetaMap.set(m.id, m);
  let mergedMeta = [...dedupMetaMap.values()];
  let typeSupported = mergedMeta.filter((m) => m.typeSupported === true);
  console.log(`[bridge] 元程序扫描到 LegalModel 常量 ${mergedMeta.length} 个，类型支持 ${typeSupported.length} 个。`);

  const moduleOfId = new Map(mergedMeta.map((m) => [m.id, m.module]));
  const isoMetaDir = path.join(cacheDir, 'iso-meta');
  fs.mkdirSync(isoMetaDir, { recursive: true });
  let isoCounter = 0;

  /**
   * @param {string} tag
   * @param {boolean} useCache
   * @returns {Promise<import('./bridge-types.ts').CompileResult>}
   */
  const compileOneTag = async (tag, useCache) => {
    try {
      await leanCompileFile({
        leanFile: path.join(srcDir, `Batch_${tag}.lean`),
        moduleName: `Batch_${tag}`,
        rootDir: srcDir,
        oleanDir,
        cDir,
        env: bridgeEnv,
        useCache,
        cacheDeps: [path.join(oleanDir, 'BridgeRuntime.olean'), path.join(oleanDir, 'BJson.olean')],
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e instanceof Error ? e.message : String(e)) };
    }
  };

  /** @param {string} msg */
  const cleanErrorSummary = (msg) => {
    const errLines = String(msg).split('\n').filter((l) => l.includes('error'));
    return (errLines.length ? errLines : [String(msg).split('\n')[0]]).slice(0, 4).join(' | ').slice(0, 700);
  };

  const initialBatchTags = [...new Set(typeSupported.map((m) => m.batchTag))].sort();
  console.log(`[bridge] 首轮并行编译小粒度 wrapper 模块 ${initialBatchTags.length} 个（每批 ≤50 模型）...`);
  const firstResults = await mapPool(initialBatchTags, 6, (tag) => compileOneTag(tag, true));
  const failedInitial = initialBatchTags.filter((_, i) => !firstResults[i].ok);
  console.log(`[bridge] 首轮编译失败子批 ${failedInitial.length} 个，开始二分自动隔离重生成...`);

  /** @type {Map<string, import('./bridge-types.ts').Callable>} */
  const passedById = new Map();
  /** @type {Map<string, string>} */
  const failedById = new Map();
  let isolatedGroupsOk = 0;

  /**
   * @param {string[]} groupIds
   * @param {string} isoTag
   * @returns {Promise<import('./bridge-types.ts').Isolated[]>}
   */
  const extractGroup = async (groupIds, isoTag) => {
    const modList = [...new Set(groupIds.map((id) => requireEntry(moduleOfId, id)))].sort();
    const mOut = path.join(isoMetaDir, `${isoTag}.json`);
    const exFile = path.join(extractDir, `IsoExtract_${isoTag}.lean`);
    const modsLit = `[${modList.map((m) => JSON.stringify(m)).join(', ')}]`;
    const idsLit = `[${groupIds.map((id) => JSON.stringify(id)).join(', ')}]`;
    const code = `import BridgeMeta\n${modList.map((m) => `import ${m}`).join('\n')}\nopen Lean.Elab.Command\nrun_cmd Lean.Elab.Command.liftTermElabM (RuleSandbox.BridgeMeta.runModelListExtraction ${modsLit} ${idsLit} ${JSON.stringify(isoTag)} ${JSON.stringify(mOut)} ${JSON.stringify(srcDir)})\n`;
    fs.writeFileSync(exFile, code, 'utf8');
    await execFileAsync('lean', [`--root=${extractDir}`, exFile], { env: bridgeEnv, timeout: 30 * 60 * 1000 });
    return JSON.parse(fs.readFileSync(mOut, 'utf8'));
  };

  /**
   * @param {string} baseTag
   * @param {string[]} groupIds
   * @returns {Promise<void>}
   */
  const isolateGroup = async (baseTag, groupIds) => {
    if (groupIds.length === 0) return;
    const isoTag = `${baseTag}_s${isoCounter++}`;
    let groupMeta = null;
    let comp = null;
    try {
      groupMeta = await extractGroup(groupIds, isoTag);
      comp = await compileOneTag(isoTag, false);
    } catch (e) {
      comp = { ok: false, error: (e instanceof Error ? e.message : String(e)) };
    }
    if (comp && comp.ok && groupMeta) {
      const ts = groupMeta.filter((r) => r.typeSupported);
      const okIds = new Set(ts.map((r) => r.id));
      for (const r of ts) passedById.set(r.id, r);
      for (const r of groupMeta.filter((x) => !x.typeSupported)) {
        failedById.set(r.id, `wrapper 隔离重提取判定类型不支持：${r.skipReason || '未知原因'}`);
      }
      for (const id of groupIds) if (!okIds.has(id) && !failedById.has(id)) failedById.set(id, 'wrapper 隔离重生成未产出该模型');
      isolatedGroupsOk += 1;
      return;
    }
    if (groupIds.length === 1) {
      failedById.set(groupIds[0], cleanErrorSummary(comp && !comp.ok ? comp.error : 'unknown'));
      return;
    }
    const mid = Math.floor(groupIds.length / 2);
    await isolateGroup(baseTag, groupIds.slice(0, mid));
    await isolateGroup(baseTag, groupIds.slice(mid));
  };

  await mapPool(failedInitial, 4, async (tag) => {
    const ids = typeSupported.filter((m) => m.batchTag === tag).map((m) => m.id);
    await isolateGroup(tag, ids);
  });

  if (failedInitial.length > 0) {
    const failedInitialSet = new Set(failedInitial);
    /** @type {Extraction[]} */
    const nextMerged = [];
    for (const m of mergedMeta) {
      if (!m.typeSupported || !failedInitialSet.has(m.batchTag)) { nextMerged.push(m); continue; }
      const rep = passedById.get(m.id);
      if (rep) nextMerged.push(rep);
      else {
        nextMerged.push({
          ...m,
          typeSupported: false,
          skipReason: `自动生成 wrapper 编译失败（已隔离剔除，不阻塞其他模型）：${failedById.get(m.id) || '未通过编译'}`,
        });
      }
    }
    mergedMeta = nextMerged;
    typeSupported = mergedMeta.filter((m) => m.typeSupported === true);
  }
  console.log(`[bridge] wrapper 隔离完成：原失败批内救回 ${passedById.size} 个模型，隔离剔除 ${failedById.size} 个；当前类型与 wrapper 双通过 ${typeSupported.length} 个。`);
  fs.writeFileSync(path.join(cacheDir, 'isolation-report.json'), JSON.stringify({
    initialBatches: initialBatchTags.length,
    failedInitialBatches: failedInitial.length,
    isolatedGroupsOk,
    rescuedCount: passedById.size,
    excludedCount: failedById.size,
    excluded: [...failedById.entries()].slice(0, 200),
  }, null, 2), 'utf8');

  const neededBatchTags = new Set(typeSupported.map((m) => m.batchTag));
  const compileBatchTags = [...neededBatchTags].sort();
  const keepWrapFiles = new Set(compileBatchTags.map((t) => `Batch_${t}.lean`));
  for (const fn of fs.readdirSync(srcDir)) {
    if (/^Batch_.*\.lean$/.test(fn) && !keepWrapFiles.has(fn)) fs.rmSync(path.join(srcDir, fn), { force: true });
  }
  for (const d of [oleanDir, cDir]) {
    for (const fn of fs.readdirSync(d)) {
      if (/^Batch_.*\.(olean|c)$/.test(fn)) {
        const tagPart = fn.replace(/^Batch_/, '').replace(/\.(olean|c)$/, '');
        if (!neededBatchTags.has(tagPart)) fs.rmSync(path.join(d, fn), { force: true });
      }
    }
  }
  console.log(`[bridge] 最终确认编译 wrapper 模块 ${compileBatchTags.length} 个...`);
  await mapPool(compileBatchTags, 8, async (tag) => {
    const r = await compileOneTag(tag, true);
    if (!r.ok) throw new Error(`最终 wrapper 编译失败（隔离后不应发生）：${tag}: ${r.error.slice(-1500)}`);
    return r;
  });

  const cliTailText = fs.readFileSync(path.join(ROOT, 'bridge/lean/cli_tail.lean.txt'), 'utf8');
  const rootWrapperSrc = generateRootWrapperSource(typeSupported, cliTailText);
  fs.writeFileSync(path.join(srcDir, 'GeneratedWrappers.lean'), rootWrapperSrc, 'utf8');
  await leanCompileFile({
    leanFile: path.join(srcDir, 'GeneratedWrappers.lean'),
    moduleName: 'GeneratedWrappers',
    rootDir: srcDir,
    oleanDir,
    cDir,
    env: bridgeEnv,
  });

  console.log('[bridge] 计算上游模型 import 闭包并编译原生 .o ...');
  const seedUpstreamMods = [...new Set(typeSupported.filter((m) => neededBatchTags.has(m.batchTag)).map((m) => m.module))];
  const closure = computeModuleClosure(seedUpstreamMods, [
    { dir: srcDir },
    { dir: subRoot },
    { dir: path.join(leanPrefixDir, 'src', 'lean') },
  ]);
  const upCFiles = [];
  for (const m of closure) {
    const rel = m.replace(/\./g, '/');
    if (!fs.existsSync(path.join(subRoot, `${rel}.lean`))) continue;
    const cp = path.join(subRoot, '.lake/build/ir', `${rel}.c`);
    if (!fs.existsSync(cp)) throw new Error(`上游闭包模块缺少 .c（fail-closed）：${m} -> ${cp}`);
    upCFiles.push(cp);
  }
  upCFiles.sort();
  console.log(`[bridge] 上游闭包模块 ${closure.size} 个，上游 .c 文件 ${upCFiles.length} 个，开始 leanc 并行编译...`);

  /** @param {string} cp */
  const cToObjLocal = (cp) => path.join(objDir, 'local', `${path.basename(cp, '.c')}.o`);
  /** @param {string} cp */
  const cToObjUp = (cp) => path.join(objDir, 'up', `${path.relative(path.join(subRoot, '.lake/build/ir'), cp).replace(/\.c$/, '.o')}`);

  const localCs = [
    path.join(cDir, 'BJson.c'),
    path.join(cDir, 'BridgeRuntime.c'),
    ...compileBatchTags.map((t) => path.join(cDir, `Batch_${t}.c`)),
    path.join(cDir, 'GeneratedWrappers.c'),
  ];

  await mapPool([
    ...localCs.map((c) => ({ c, o: cToObjLocal(c) })),
    ...upCFiles.map((c) => ({ c, o: cToObjUp(c) })),
  ], 10, async ({ c, o }) => {
    if (fs.existsSync(o) && fs.statSync(o).mtimeMs >= fs.statSync(c).mtimeMs) return o;
    return leancToObj(c, o, ENV, '-O1');
  });

  const nativeBin = path.join(binDir, 'bridge_native');
  console.log(`[bridge] 链接原生可执行文件 ${path.relative(ROOT, nativeBin)} ...`);
  const allObjs = [...localCs.map(cToObjLocal), ...upCFiles.map(cToObjUp)];
  run('leanc', ['-o', nativeBin, ...allObjs], { maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60 * 1000 });

  fs.writeFileSync(path.join(cacheDir, 'build-meta.json'), JSON.stringify({
    upstreamCommit: cfg.commit,
    nativeBin: path.relative(ROOT, nativeBin),
    srcDir: path.relative(ROOT, srcDir),
    oleanDir: path.relative(ROOT, oleanDir),
    cDir: path.relative(ROOT, cDir),
    localCs: localCs.map((p) => path.relative(ROOT, p)),
    upCFiles: upCFiles.map((p) => path.relative(ROOT, p)),
  }, null, 2), 'utf8');

  const lawCorpusIndex = buildLawCorpusIndex(subRoot);
  const newAnchors = [];
  const lawRegistries = loadUpstreamLawRegistries(subRoot, lawCorpusIndex.titleMap, new Set(lawCorpusIndex.filesByLaw.keys()));
  const lawTitleResolution = resolveLawTitlesOrThrow(mergedMeta, lawRegistries, cfg.lawTitles || {});
  const enriched = mergedMeta.map((m) => {
    const lawInfo = requireEntry(lawTitleResolution, m.id);
    const candidates = quoteVerbatimCorpusCandidates(m, lawInfo, lawRegistries);
    /** @type {QuoteMatch} */
    let qv = { quoteVerbatim: false };
    for (const cand of candidates) {
      const hit = lookupQuoteVerbatim(lawCorpusIndex, cand, m.article, m.quote || '');
      if (hit.quoteVerbatim) {
        qv = hit;
        break;
      }
    }
    return {
      ...m,
      lawTitle: lawInfo.lawTitle,
      lawRegKind: lawInfo.lawRegKind,
      lawTitleSource: lawInfo.lawTitleSource,
      ...qv,
    };
  });
  /** @type {Map<string,number>} */
  const layerCounts = new Map();
  for (const info of lawTitleResolution.values()) {
    layerCounts.set(info.lawTitleSource, (layerCounts.get(info.lawTitleSource) || 0) + 1);
  }
  console.log(`[bridge] lawTitle 解析分层统计：${[...layerCounts.entries()].sort().map(([k, v]) => `${k}=${v}`).join(', ')}；quoteVerbatim=true 模型数 ${enriched.filter((m) => m.quoteVerbatim).length}`);

  const typeSupportedEnriched = enriched.filter((m) => m.typeSupported === true);
  const units = loadUnitRegistry(ROOT);
  const coverage = reviewQuantities(applyUnitRegistry(typeSupportedEnriched, units, cfg.commit), units, subRoot);
  const numericIds = new Set(coverage.slots.map(slot => slot.modelId));
  saveBuildReview(cacheDir, coverage);
  reportSources(coverage);
  console.log(`[units] 数值位置 ${coverage.total}，上游 ${coverage.upstream}，本地 ${coverage.local}，未核实 ${coverage.unresolved}。`);
  if (!coverage.complete) throw new Error('[units] 未达到当前锁定版本的数值位置覆盖要求。请复核 .cache/bridge/quantity-coverage.json 后重新构建。');
  console.log(`[bridge] 生成参数 schema 测试向量（每模型 8 组，要求 ≥5）与预计算组合，开始原生批量真算...`);
  /** @type {Map<string, ReturnType<typeof generateSchemaSamples>>} */
  const sampleVectorsByModel = new Map();
  /** @type {Map<string, ReturnType<typeof generateInputCombinations>>} */
  const precompByModel = new Map();
  /** @type {import('./bridge-types.ts').ModelJob[]} */
  const allJobs = [];
  for (const m of typeSupportedEnriched) {
    const samples = generateSchemaSamples(m, 8);
    sampleVectorsByModel.set(m.id, samples);
    samples.forEach((sv, j) => {
      allJobs.push({ key: `sample::${m.id}::${j}`, modelId: m.id, args: sv.args });
    });
    const gen = generateInputCombinations(m, Math.min(cfg.maxExhaustiveCombos || PRECOMPUTE_EXHAUSTIVE_LIMIT, PRECOMPUTE_EXHAUSTIVE_LIMIT), PRECOMPUTE_SAMPLE_LIMIT);
    precompByModel.set(m.id, gen);
    gen.combos.forEach((args, j) => {
      allJobs.push({ key: `pre::${m.id}::${j}`, modelId: m.id, args });
    });
  }

  const jobsDir = path.join(cacheDir, 'native-batches');
  fs.mkdirSync(jobsDir, { recursive: true });
  const CHUNK = 15000;
  const chunks = [];
  for (let i = 0; i < allJobs.length; i += CHUNK) chunks.push(allJobs.slice(i, i + CHUNK));
  console.log(`[bridge] 原生执行总任务 ${allJobs.length} 个，分 ${chunks.length} 批（4 进程并行）...`);

  /** @type {Map<string, import('./native-results.ts').NativeResult>} */
  const resultsByKey = new Map();
  await mapPool(chunks, 4, async (jobs, ci) => {
    const inP = path.join(jobsDir, `jobs_${ci}.json`);
    const outP = path.join(jobsDir, `results_${ci}.json`);
    fs.writeFileSync(inP, JSON.stringify({ jobs }), 'utf8');
    run(nativeBin, ['--batch', inP, outP], { timeout: 30 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
    const out = JSON.parse(fs.readFileSync(outP, 'utf8'));
    collectResults(jobs, out, resultsByKey);
    fs.rmSync(inP, { force: true });
    fs.rmSync(outP, { force: true });
  });

  /** @type {ReadyModel[]} */
  const supportedModels = [];
  const runtimeExcluded = [];
  for (const m of enriched) {
    if (!m.typeSupported) continue;
    const samples = requireEntry(sampleVectorsByModel, m.id);
    const gen = requireEntry(precompByModel, m.id);
    const sampleKeys = samples.map((_, j) => `sample::${m.id}::${j}`);
    const preKeys = gen.combos.map((_, j) => `pre::${m.id}::${j}`);
    const badSample = sampleKeys.map((k) => requireEntry(resultsByKey, k)).find((r) => !r.ok);
    const badPre = preKeys.map((k) => requireEntry(resultsByKey, k)).find((r) => !r.ok);
    if (badSample || badPre || samples.length < 5) {
      const why = badSample || badPre;
      runtimeExcluded.push(m.id);
      Object.assign(m, {
        supported: false,
        skipReason: `类型可转换但通用样本原生执行报错（已诚实排除，不靠跳过失败样本凑数）：${why ? why.error : '样本不足'}`,
        params: m.params || [],
        result: m.result || { kind: 'other', typeLabel: 'unknown' },
        precomputeMode: 'unsupported',
        paramCount: (m.params || []).length,
        quoteVerified: Boolean(m.quoteVerbatim),
      });
      continue;
    }
    supportedModels.push({
      ...m,
      supported: true,
      skipReason: undefined,
      precomputeMode: gen.mode,
      exhaustive: gen.exhaustive,
      paramCount: m.params.length,
      quoteVerified: Boolean(m.quoteVerbatim),
      hasNumeric: numericIds.has(m.id),
    });
  }

  console.log(`[bridge] 原生 schema 样本全部通过的可算模型：${supportedModels.length} 个（样本/预计算报错排除 ${runtimeExcluded.length} 个）。`);
  const supportedLawSet = new Set(supportedModels.map((m) => m.lawId || 'unknown'));

  const outDir = path.join(ROOT, 'public/model-data');
  const qaDir = path.join(ROOT, 'qa-data');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.rmSync(qaDir, { recursive: true, force: true });
  fs.mkdirSync(qaDir, { recursive: true });

  const lawFiles = [];
  /** @type {Map<string, ReadyModel[]>} */
  const byLaw = new Map();
  for (const m of supportedModels) {
    const lk = m.lawId || 'unknown';
    const group = byLaw.get(lk) ?? [];
    group.push(m);
    byLaw.set(lk, group);
  }
  for (const [lawId, ms] of [...byLaw.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const safeLaw = lawId.replace(/[^A-Za-z0-9_-]/g, '_');
    const fname = `precompute-${safeLaw}.json`;
    /** @type {import('../lib/bridge/types.ts').PrecomputeFile['models']} */
    const modelsPayload = {};
    for (const m of ms) {
      const gen = requireEntry(precompByModel, m.id);
      modelsPayload[m.id] = {
        mode: m.precomputeMode,
        exhaustive: Boolean(gen.exhaustive),
        entries: gen.combos.map((args, j) => ({ args, result: requireSuccess(resultsByKey, `pre::${m.id}::${j}`) })),
      };
      m.dataFile = fname;
    }
    fs.writeFileSync(path.join(qaDir, fname), JSON.stringify({ format: 'rule-sandbox-precompute', models: modelsPayload }), 'utf8');
    lawFiles.push({ lawId, file: fname, count: ms.length });
  }

  /** @type {import('./bridge-types.ts').TestVector[]} */
  const resolvedVectors = [];
  for (const m of supportedModels) {
    const samples = requireEntry(sampleVectorsByModel, m.id);
    samples.forEach((sv, j) => {
      resolvedVectors.push({ modelId: m.id, sampleIndex: sv.sampleIndex, args: sv.args, result: requireSuccess(resultsByKey, `sample::${m.id}::${j}`) });
    });
  }
  fs.writeFileSync(path.join(qaDir, 'verification-vectors.json'), JSON.stringify(resolvedVectors), 'utf8');

  const supportedMap = new Map(supportedModels.map((s) => [s.id, s]));
  /** @type {ModelSpec[]} */
  const catalogModels = enriched.map((m) => {
    const found = supportedMap.get(m.id);
    if (found) {
      const { typeSupported: _type, exhaustive: _exhaustive, hasNumeric: _numeric,
        localRunIdx: _idx, batchTag: _batch, ...model } = found;
      return model;
    }
    /** @type {ModelSpec} */
    const copy = {
      id: m.id,
      module: m.module || m.id,
      name: m.name || m.id,
      lawId: m.lawId || '',
      lawTitle: m.lawTitle || '',
      edition: m.edition || '',
      article: m.article || '',
      paragraph: m.paragraph || '',
      quote: m.quote || '',
      quoteVerbatim: Boolean(m.quoteVerbatim),
      ...(m.quoteSourceFile ? { quoteSourceFile: m.quoteSourceFile, quoteFileSha256: m.quoteFileSha256 } : {}),
      conclusion: m.conclusion || '',
      scopeNote: m.scopeNote || '',
      externalFacts: m.externalFacts || '',
      supported: false,
      skipReason: m.skipReason || '类型暂不支持递归转换',
      precomputeMode: 'unsupported',
      paramCount: (m.params || []).length,
      params: m.params || [],
      result: m.result || { kind: 'other', typeLabel: 'unknown' },
      quoteVerified: Boolean(m.quoteVerbatim),
    };
    return copy;
  });

  const corpusRegistry = buildCorpusRegistry(subRoot, cfg, outDir);
  /**
   * @type {Map<string, {law:import('../lib/verify/citation.ts').CorpusLawEntry,file:import('../lib/verify/types.ts').CorpusFileEntry}>}
   */
  const sourceFiles = new Map();
  /** @type {Map<string, import('../lib/verify/types.ts').CorpusFileEntry[]>} */
  const filesByPack = new Map();
  for (const law of corpusRegistry.laws) {
    /** @type {import('../lib/verify/citation.ts').CorpusPack} */
    const { files } = JSON.parse(fs.readFileSync(path.join(outDir, law.pack), 'utf8'));
    filesByPack.set(law.pack, files);
    for (const file of files) sourceFiles.set(file.file, { law, file });
  }
  /** @type {import('../lib/verify/citation.ts').CorpusPackResolver} */
  const resolver = { registry: corpusRegistry, async loadPackFiles(pack) {
    const files = filesByPack.get(pack);
    if (!files) throw new Error('主条语料包未生成 ' + pack);
    return files;
  } };
  const graphSources = new Map();
  for (const model of catalogModels) {
    const resolved = await resolveGraphSources(model, resolver, lawRegistries, cfg.lawTitles);
    graphSources.set(model.id, resolved);
    model.primarySource = resolved.main.info;
    const source = model.quoteSourceFile ? sourceFiles.get(model.quoteSourceFile) : undefined;
    Object.assign(model, locateModelSource(model, source));
  }
  linkModelEditions(catalogModels, sourceFiles);
  sourceFiles.clear();
  filesByPack.clear();

  const manifestPayload = {
    format: 'rule-sandbox-manifest',
    upstreamCommit: cfg.commit,
    generatedFrom: 'native-lean-bridge',
    lawFiles,
    supportedCount: supportedModels.length,
    totalCatalogCount: catalogModels.length,
    supportedLawCount: supportedLawSet.size,
    models: catalogModels.filter((m) => m.supported === true),
  };
  const cleanCatalogModels = stripFactHintDeep(catalogModels);
  certifyIntervals(cleanCatalogModels, cfg.commit);
  const cleanManifestPayload = { ...manifestPayload, models: stripFactHintDeep(manifestPayload.models) };
  fs.writeFileSync(path.join(qaDir, 'manifest.json'), JSON.stringify(cleanManifestPayload), 'utf8');
  const runtimeIdxInfo = exportRuntimeModelData(outDir, cfg.commit, cleanCatalogModels);
  console.log(`[bridge] 运行时精简索引 models-index.json：${(runtimeIdxInfo.indexBytes / 1024 / 1024).toFixed(2)} MB（${runtimeIdxInfo.indexModelCount} 条），参数分包 ${runtimeIdxInfo.specPackCount} 个`);

  fs.writeFileSync(path.join(qaDir, 'catalog.json'), JSON.stringify({
    format: 'sizhi-model-catalog',
    upstreamCommit: cfg.commit,
    totalModels: catalogModels.length,
    supportedCount: supportedModels.length,
    lawCount: supportedLawSet.size,
    models: cleanCatalogModels,
  }), 'utf8');

  const cfgSourceAnchors = cfg.sourceAnchors || [];
  for (const a of cfgSourceAnchors) {
    const p = path.join(subRoot, a.file);
    if (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== a.sha256) {
      throw new Error(`锁定语料锚点哈希不匹配（fail-closed）：${a.file}`);
    }
  }
  newAnchors.push(...cfgSourceAnchors);
  if (updateAnchors) {
    cfg.sourceAnchors = newAnchors;
    fs.writeFileSync(upstreamCfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  }

  const corpusFiles = [...new Map(cfgSourceAnchors.map((a) => [a.file, a])).values()].map((a) => {
    const p = path.join(subRoot, a.file);
    const buf = fs.readFileSync(p);
    const rel = a.file.split('/');
    const lawIdx = rel.indexOf('national');
    const lawId = lawIdx >= 0 ? rel[lawIdx + 1] : undefined;
    const am = /第0*(\d+)条/.exec(path.basename(p));
    return {
      file: a.file,
      sha256: a.sha256,
      ...(lawId ? { lawId } : {}),
      ...(am ? { article: String(Number(am[1])) } : {}),
      text: buf.toString('utf8'),
    };
  });
  fs.writeFileSync(path.join(outDir, 'corpus-bundle.json'), JSON.stringify({
    format: 'rule-sandbox-corpus-bundle',
    upstreamCommit: cfg.commit,
    files: corpusFiles,
  }), 'utf8');

  const publicDir = path.join(ROOT, 'public');
  const articleRows = collectCorpusArticleRows(publicDir, corpusRegistry);
  const modelTextRows = buildModelTextRows(cleanCatalogModels);
  const textPackInfo = buildSearchTextPacks({ publicDir, upstreamCommit: cfg.commit, articleRows, modelRows: modelTextRows });
  console.log(`[search-packs] 原文扫描包完成：法条 ${(textPackInfo.articles.gzipBytes / 1024 / 1024).toFixed(2)} MB gz（${textPackInfo.articles.count} 条），模型说明 ${(textPackInfo.models.gzipBytes / 1024 / 1024).toFixed(2)} MB gz（${textPackInfo.models.count} 条）`);
  const ftsInfo = await buildSqliteFts5Packs({ publicDir, upstreamCommit: cfg.commit, articleRows, modelRows: modelTextRows });
  console.log(`[search-packs] SQLite FTS5 可选索引包完成：法条 ${(ftsInfo.index.articles.gzipBytes / 1024 / 1024).toFixed(2)} MB gz，模型 ${(ftsInfo.index.models.gzipBytes / 1024 / 1024).toFixed(2)} MB gz，sqlite3.wasm ${(ftsInfo.index.sqliteWasm.bytes / 1024 / 1024).toFixed(2)} MB`);
  buildLawGraphPacks({ publicDir, subRoot, upstreamCommit: cfg.commit, models: cleanCatalogModels, corpusRegistry, registries: lawRegistries, sources: graphSources });
  const lawBasisInfo = buildLawBasisPack({ publicDir, subRoot, upstreamCommit: cfg.commit, models: cleanCatalogModels, articleRows });
  console.log(`[law-basis] 上位法制定依据映射包完成：${(lawBasisInfo.byteLength / 1024).toFixed(1)} KB（精确对齐法规法名 ${lawBasisInfo.stats.matchedLawTitles}，含明文制定依据 ${lawBasisInfo.stats.lawTitlesWithStatutoryBasis} 个法名 / ${lawBasisInfo.stats.modelsCoveredByStatutoryBasis} 个模型 / ${lawBasisInfo.stats.statutoryBasisLinks} 条依据，已生成非空补查参数 ${lawBasisInfo.stats.followupResolvedLinks} 条）`);
  writeResourceHashes(publicDir);

  fs.writeFileSync(path.join(cacheDir, 'supported-models.json'), JSON.stringify(supportedModels, null, 2), 'utf8');
  const report = {
    totalModules: allModules.length,
    readyModules: readyModules.length,
    totalModelsFound: mergedMeta.length,
    typeSupportedCount: typeSupportedEnriched.length,
    supportedCount: supportedModels.length,
    runtimeExcludedCount: runtimeExcluded.length,
    runtimeExcluded: runtimeExcluded.slice(0, 100),
    supportedLawCount: supportedLawSet.size,
    supportedLawIdsSample: [...supportedLawSet].sort().slice(0, 40),
    vectorsPerModel: resolvedVectors.length / Math.max(1, supportedModels.length),
    totalVectors: resolvedVectors.length,
    quoteVerbatimSupportedCount: supportedModels.filter((m) => m.quoteVerbatim).length,
    nativeBin: path.relative(ROOT, nativeBin),
    cDir: path.relative(ROOT, cDir),
  };
  fs.writeFileSync(path.join(cacheDir, 'bridge-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(`[bridge] 完成：全库目录 ${catalogModels.length} 个模型，可算 supported=${report.supportedCount}（覆盖 ${report.supportedLawCount} 部法律 ID），每模型样本 ${report.vectorsPerModel} 组共 ${report.totalVectors} 条，原生全部 ok:true。`);
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildModelData({
    updateAnchors: process.argv.includes('--update-anchors'),
    forceExtract: process.argv.includes('--force-extract'),
    skipUpstreamBuild: process.argv.includes('--skip-upstream-build'),
  }).catch((e) => {
    console.error(`[bridge] 构建失败：${e?.stack || e?.message || e}`);
    process.exit(1);
  });
}
