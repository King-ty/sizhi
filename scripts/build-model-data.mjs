#!/usr/bin/env node
// Build-time bridge: compiles real upstream models, runs them natively to produce precomputed
// result bundles plus verification vectors, and verifies every quote against locked corpus files.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildCorpusRegistry } from './build-corpus-packs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const elanBin = path.join(os.homedir(), '.elan', 'bin');
const ENV = {
  ...process.env,
  PATH: `${process.env.PATH || ''}${path.delimiter}${elanBin}`,
  PYTHONDONTWRITEBYTECODE: '1',
};

export function normWs(s) {
  return String(s).replace(/[\s\u3000\u00a0\u200b]+/g, '');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: ROOT, env: ENV, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
}

export function generateInputCombinations(spec, maxExhaustive, maxSample) {
  const pDomains = spec.params.map((p) => domainForParam(p, maxSample));
  let total = 1;
  for (const d of pDomains) total *= Math.max(1, d.length);
  const allTriBool = spec.params.every((p) => p.kind === 'tri' || p.kind === 'bool');
  if (allTriBool && total <= maxExhaustive) {
    return { mode: 'exhaustive', exhaustive: true, combos: cartesian(pDomains) };
  }
  const limit = Math.min(total, maxSample);
  return { mode: 'sample', exhaustive: false, combos: cartesian(pDomains, limit) };
}

function domainForParam(p, maxSample) {
  switch (p.kind) {
    case 'tri':
      return ['negated', 'undetermined', 'established'];
    case 'bool':
      return [false, true];
    case 'option-int':
      return [null, 0, 1, 5, 10, 12, 15, 20, 24, 30, 45, 60, 100];
    case 'int': {
      const extra = [];
      const base = [0, 1, 2, 3, 5, 7, 10, 12, 15, 20, 24, 30, 45, 60, 100, 200, 1000, 2000, 5000, 10000, 50000];
      return Array.from(new Set([...extra, ...base])).slice(0, 25);
    }
    case 'struct': {
      const sub = (p.fields || []).map((f) => domainForParam(f, Math.min(maxSample, 32)));
      const objs = cartesian(sub, 48).map((vals) => {
        const obj = {};
        (p.fields || []).forEach((f, i) => { obj[f.name] = vals[i]; });
        return obj;
      });
      return objs.length ? objs : [{}];
    }
    default:
      return [null];
  }
}

export function cartesian(domains, limit = Number.MAX_SAFE_INTEGER) {
  let combos = [[]];
  for (const d of domains) {
    const next = [];
    for (const prefix of combos) {
      for (const v of d) {
        next.push([...prefix, v]);
        if (next.length >= limit) break;
      }
      if (next.length >= limit) break;
    }
    combos = next.length ? next : [[]];
  }
  return combos;
}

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

function buildLakeProject(subRoot, lakeDir, modules, cliTailPath, outModelsJson, genWrappersPath) {
  fs.mkdirSync(path.join(lakeDir, 'src'), { recursive: true });
  const relSub = path.relative(lakeDir, subRoot).split(path.sep).join('/');
  fs.copyFileSync(path.join(subRoot, 'lean-toolchain'), path.join(lakeDir, 'lean-toolchain'));
  fs.copyFileSync(path.join(ROOT, 'bridge/lean/BJson.lean'), path.join(lakeDir, 'src/BJson.lean'));
  fs.copyFileSync(path.join(ROOT, 'bridge/lean/BridgeRuntime.lean'), path.join(lakeDir, 'src/BridgeRuntime.lean'));
  fs.copyFileSync(path.join(ROOT, 'bridge/lean/BridgeMeta.lean'), path.join(lakeDir, 'src/BridgeMeta.lean'));

  const lakeToml = `name = "bridge_build"
version = "0.1.0"

[[require]]
name = "CnLaw"
path = "${relSub}"

[[lean_lib]]
name = "BridgeLib"
srcDir = "src"
roots = ["BJson", "BridgeRuntime", "BridgeMeta"]

[[lean_exe]]
name = "bridge_native"
root = "GeneratedWrappers"
srcDir = "src"
`;
  fs.writeFileSync(path.join(lakeDir, 'lakefile.toml'), lakeToml, 'utf8');

  // Drop stale lake-manifest.json when cached path dependencies point to a moved submodule directory.
  const manifestPath = path.join(lakeDir, 'lake-manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const stale = (m.packages || []).some((pkg) => {
        if (!pkg || pkg.type !== 'path' || typeof pkg.dir !== 'string') return false;
        const resolved = path.resolve(lakeDir, pkg.dir);
        const expectedPkgRoot = path.resolve(subRoot);
        return pkg.name === 'CnLaw' && resolved !== expectedPkgRoot;
      });
      if (stale) fs.rmSync(manifestPath, { force: true });
    } catch {
      fs.rmSync(manifestPath, { force: true });
    }
  }

  const imports = modules.map((m) => `import ${m}`).join('\n');
  const modsLit = '[' + modules.map((m) => `"${m}"`).join(', ') + ']';
  const extractSrc = `import BridgeMeta
${imports}
open Lean.Elab.Command
run_cmd Lean.Elab.Command.liftTermElabM (RuleSandbox.BridgeMeta.runExtraction ${modsLit} "${outModelsJson}" "${genWrappersPath}" "${cliTailPath}")
`;
  fs.writeFileSync(path.join(lakeDir, 'src/ExtractRun.lean'), extractSrc, 'utf8');
}

function leanModuleTargets(modules) {
  return modules;
}

export function buildModelData(opts = {}) {
  const updateAnchors = Boolean(opts.updateAnchors);
  const upstreamCfgPath = path.join(ROOT, 'config/upstream.json');
  const cfg = JSON.parse(fs.readFileSync(upstreamCfgPath, 'utf8'));
  const subRoot = path.resolve(ROOT, cfg.submodulePath);
  const actualCommit = run('git', ['-C', subRoot, 'rev-parse', 'HEAD']).trim();
  if (actualCommit !== cfg.commit) {
    throw new Error(`submodule commit ${actualCommit} 与 config/upstream.json 的 ${cfg.commit} 不一致，拒绝构建`);
  }

  const cacheDir = path.join(ROOT, '.cache/bridge');
  fs.mkdirSync(cacheDir, { recursive: true });
  const lakeDir = path.join(cacheDir, 'lakeproj');
  const outModelsJson = path.join(cacheDir, 'extracted_models.json');
  const genWrappersPath = path.join(lakeDir, 'src/GeneratedWrappers.lean');
  const cliTailPath = path.join(ROOT, 'bridge/lean/cli_tail.lean.txt');

  console.log('[bridge] 准备临时 Lake 工程并编译所需上游模块...');
  buildLakeProject(subRoot, lakeDir, cfg.modules, cliTailPath, outModelsJson, genWrappersPath);
  const lakeProjRoot = lakeDir;
  run('lake', ['build', 'BridgeLib'], { cwd: lakeProjRoot, stdio: 'inherit' });
  run('lake', ['build', ...leanModuleTargets(cfg.modules)], { cwd: lakeProjRoot, stdio: 'inherit' });

  console.log('[bridge] 运行元程序提取签名并生成包装代码...');
  run('lake', ['env', 'lean', 'src/ExtractRun.lean'], { cwd: lakeProjRoot, stdio: 'inherit' });

  console.log('[bridge] 编译原生桥接可执行文件...');
  run('lake', ['build', 'bridge_native'], { cwd: lakeProjRoot, stdio: 'inherit' });
  const nativeBin = path.join(lakeProjRoot, '.lake/build/bin/bridge_native');
  if (!fs.existsSync(nativeBin)) throw new Error(`未找到编译产物 ${nativeBin}`);

  const extracted = JSON.parse(fs.readFileSync(outModelsJson, 'utf8'));
  const candidates = extracted.filter((m) => m.typeSupported === true);
  const anchorMap = new Map((cfg.sourceAnchors || []).map((a) => [a.file, a.sha256]));
  const newAnchors = [];
  const skippedNonVerbatim = [];
  const selected = [];

  for (const m of candidates) {
    const cf = findCorpusFile(subRoot, m.lawId, m.article);
    if (!cf) {
      skippedNonVerbatim.push({ id: m.id, reason: '找不到对应语料分条文件' });
      continue;
    }
    const buf = fs.readFileSync(cf);
    const fileHash = sha256(buf);
    const relFile = path.relative(subRoot, cf).split(path.sep).join('/');
    const text = buf.toString('utf8');
    const nq = normWs(m.quote);
    if (!nq || !normWs(text).includes(nq)) {
      skippedNonVerbatim.push({ id: m.id, reason: '引文非逐字命中语料文件（已排除出已核对目录）', file: relFile });
      continue;
    }
    if (!updateAnchors) {
      const expectedHash = anchorMap.get(relFile);
      if (!expectedHash || expectedHash !== fileHash) {
        throw new Error(`语料哈希未锁定或不匹配（fail-closed）：${relFile}。请核对后使用 --update-anchors 更新锁定。`);
      }
    }
    newAnchors.push({ file: relFile, sha256: fileHash });
    const hasNumeric = m.params.some((p) => p.kind === 'int' || p.kind === 'option-int' || (p.kind === 'struct' && (p.fields || []).some((f) => f.kind === 'int')));
    selected.push({
      ...m,
      lawTitle: (cfg.lawTitles && cfg.lawTitles[m.lawId]) || m.lawId,
      quoteVerified: true,
      quoteSourceFile: relFile,
      quoteFileSha256: fileHash,
      hasNumeric,
      precomputeMode: 'sample',
      dataFile: `${m.lawId}.json`,
    });
  }

  if (updateAnchors) {
    const uniq = Array.from(new Map(newAnchors.map((a) => [a.file, a])).values()).sort((a, b) => a.file.localeCompare(b.file));
    cfg.sourceAnchors = uniq;
    fs.writeFileSync(upstreamCfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    console.log(`[bridge] 已更新 config/upstream.json 中 ${uniq.length} 个语料锚点哈希。`);
  }

  // Generate precompute combinations and batch run via native binary.
  const lawJobs = new Map();
  const allJobs = [];
  for (const m of selected) {
    const gen = generateInputCombinations(m, cfg.maxExhaustiveCombos || 20000, cfg.maxSampleCombos || 2000);
    m.precomputeMode = gen.mode;
    m.exhaustive = gen.exhaustive;
    const jobsForLaw = lawJobs.get(m.lawId) || [];
    lawJobs.set(m.lawId, jobsForLaw);
    gen.combos.forEach((args, i) => {
      const key = `${m.id}::${i}`;
      allJobs.push({ key, modelId: m.id, args });
      jobsForLaw.push({ key, modelId: m.id, args, comboIndex: i });
    });
  }

  // Extra verification vectors (arbitrary numeric values often NOT in precompute) for WASM parity tests.
  const verificationVectors = [];
  for (const m of selected.filter((x) => x.hasNumeric)) {
    const specialSamples = [17, 23, 37, 77, 123, 999];
    let idx = 0;
    for (const val of specialSamples) {
      if (m.params.length === 0) break;
      const args = m.params.map((p, pi) => {
        if (p.kind === 'int') return val + pi;
        if (p.kind === 'option-int') return val;
        if (p.kind === 'tri') return pi % 2 === 0 ? 'established' : 'negated';
        if (p.kind === 'bool') return pi % 2 === 0;
        if (p.kind === 'struct' && p.fields) {
          const obj = {};
          p.fields.forEach((f, fi) => {
            if (f.kind === 'int') obj[f.name] = val + fi * 3;
            else if (f.kind === 'option-int') obj[f.name] = val;
            else if (f.kind === 'tri') obj[f.name] = fi % 2 === 0 ? 'established' : 'undetermined';
            else if (f.kind === 'bool') obj[f.name] = fi % 2 === 1;
            else obj[f.name] = 0;
          });
          return obj;
        }
        return null;
      });
      const key = `verify::${m.id}::${idx}`;
      idx += 1;
      allJobs.push({ key, modelId: m.id, args });
      verificationVectors.push({ key, modelId: m.id, args });
    }
  }

  const inBatchPath = path.join(cacheDir, 'batch_jobs.json');
  const outBatchPath = path.join(cacheDir, 'batch_results.json');
  fs.writeFileSync(inBatchPath, JSON.stringify({ jobs: allJobs }), 'utf8');
  console.log(`[bridge] 原生批量执行 ${allJobs.length} 组真实模型输入...`);
  run(nativeBin, ['--batch', inBatchPath, outBatchPath], { maxBuffer: 256 * 1024 * 1024 });
  const batchRaw = JSON.parse(fs.readFileSync(outBatchPath, 'utf8'));
  const byKey = new Map();
  for (const r of batchRaw.results) {
    if (!r.ok) throw new Error(`原生模型执行失败：${r.key} -> ${r.error}`);
    byKey.set(r.key, r.result);
  }

  const outDir = path.join(ROOT, 'public/model-data');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const lawFileMeta = [];
  for (const [lawId, jobs] of lawJobs.entries()) {
    const modelsPayload = {};
    for (const m of selected.filter((x) => x.lawId === lawId)) {
      modelsPayload[m.id] = { mode: m.precomputeMode, exhaustive: Boolean(m.exhaustive), entries: [] };
    }
    for (const j of jobs) {
      modelsPayload[j.modelId].entries.push({ args: j.args, result: byKey.get(j.key) });
    }
    fs.writeFileSync(path.join(outDir, `${lawId}.json`), JSON.stringify({ format: 'rule-sandbox-precompute', models: modelsPayload }), 'utf8');
    lawFileMeta.push({ lawId, file: `${lawId}.json`, count: jobs.length });
  }

  const resolvedVectors = verificationVectors.map((v) => ({ modelId: v.modelId, args: v.args, result: byKey.get(v.key) }));
  fs.writeFileSync(path.join(outDir, 'verification-vectors.json'), JSON.stringify(resolvedVectors), 'utf8');

  // Locked corpus bundle for offline Agent verification (statute quotes checked verbatim against
  // SHA-256-pinned corpus files; bundle is generated, never committed to git).
  const anchorByFile = new Map((cfg.sourceAnchors || []).map((a) => [a.file, a.sha256]));
  const corpusFiles = [...anchorByFile.keys()].sort().map((relFile) => {
    const p = path.join(subRoot, relFile);
    if (!fs.existsSync(p)) throw new Error(`锁定语料文件不存在（fail-closed）：${relFile}`);
    const buf = fs.readFileSync(p);
    const digest = sha256(buf);
    if (anchorByFile.get(relFile) !== digest) {
      throw new Error(`生成语料包时哈希与 upstream.json 不符（fail-closed）：${relFile}`);
    }
    const lawId = Object.keys(cfg.lawTitles || {}).find((id) => relFile.split('/').includes(id));
    const am = /第0*(\d+)条/.exec(path.basename(relFile));
    const article = am ? String(Number(am[1])) : undefined;
    return { file: relFile, sha256: digest, lawId, article, text: buf.toString('utf8') };
  });
  fs.writeFileSync(path.join(outDir, 'corpus-bundle.json'), JSON.stringify({
    format: 'rule-sandbox-corpus-bundle',
    upstreamCommit: cfg.commit,
    files: corpusFiles,
  }), 'utf8');

  // Full-corpus registry and per-law packs (all corpus .md files hash-checked and packed for on-demand verification).
  buildCorpusRegistry(subRoot, cfg, outDir);

  const manifestModels = selected.map((m) => {
    const copy = { ...m };
    delete copy.exhaustive;
    delete copy.hasNumeric;
    return copy;
  });
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({
    format: 'rule-sandbox-manifest',
    upstreamCommit: cfg.commit,
    generatedFrom: 'native-lean-bridge',
    lawFiles: lawFileMeta,
    models: manifestModels,
  }), 'utf8');

  const report = {
    totalExtracted: extracted.length,
    typeSupportedCandidates: candidates.length,
    exportedModels: selected.length,
    rejectedNonVerbatimCount: skippedNonVerbatim.length,
    rejectedNonVerbatim: skippedNonVerbatim.slice(0, 50),
    lawCount: lawFilesCount(lawFileMeta),
  };
  fs.writeFileSync(path.join(cacheDir, 'bridge-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`[bridge] 完成：导出 ${selected.length} 个逐字核验模型（候选支持 ${candidates.length}，非逐字排除 ${skippedNonVerbatim.length}），语料锚点 ${(cfg.sourceAnchors || []).length} 个。`);
  return report;
}

function lawFilesCount(lawFileMeta) {
  return lawFileMeta.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildModelData({ updateAnchors: process.argv.includes('--update-anchors') });
}
