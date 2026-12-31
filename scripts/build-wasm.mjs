#!/usr/bin/env node
// Cross-compile supported upstream LegalModel models into lazy-loadable WASM packs (each <= 15MB).
// Exposes bridge_call_c (model eval) and logic_eval_c (pure Lean K3 formula evaluator) in every pack.
// Reuses .cache/wasm-build/lib/libleanrt_wasm.a and libinit_wasm.a (never rebuilds Init/runtime unless absent).
// Usage: EMSDK_ROOT=<emsdk dir> npm run build:wasm

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConcurrency, portableSourceFlags, fetchRepoFiles, mapPool, resolveEmscriptenEnv, run } from './wasm-env.mjs';
import { writeResourceHashes } from './runtime-hashes.mjs';
import { generateRootWrapperSource } from './build-model-data.mjs';
import { indexCText, collectClosureFromIndex, emitCombinedSpecsC, isPureFunctionBody } from './c-func-extract.mjs';
import { leanEnv, leanPrefix, leanCompileFile, parseLeanRuntimeImports, computeModuleClosure } from './bridge-compile.mjs';

/** @typedef {import('./bridge-types.ts').CompiledModel} CompiledModel */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = resolveEmscriptenEnv(process.env);
const portable = portableSourceFlags(ROOT, env.EMSDK_ROOT, process.env.LEAN_SRC_ROOT);
const elanBin = path.join(os.homedir(), '.elan', 'bin');
env.PATH = `${env.PATH}${path.delimiter}${elanBin}`;

const CACHE = path.join(ROOT, '.cache', 'wasm-build');
const OBJ_RT = path.join(CACHE, 'rt-obj');
const OBJ_INIT = path.join(CACHE, 'init-obj');
const INC_ROOT = path.join(CACHE, 'include');
const LIB_DIR = path.join(CACHE, 'lib');
const OBJ_CACHE = path.join(CACHE, 'obj-cache');
const usedObjCachePaths = new Set();
const PACK_SRC_DIR = path.join(ROOT, '.cache', 'bridge', 'pack-roots');
const OLEAN_DIR = path.join(ROOT, '.cache', 'bridge', 'gen-olean');
const C_DIR = path.join(ROOT, '.cache', 'bridge', 'gen-c');
const BRIDGE_SRC_DIR = path.join(ROOT, '.cache', 'bridge', 'gen-src');
for (const d of [CACHE, OBJ_RT, OBJ_INIT, INC_ROOT, LIB_DIR, OBJ_CACHE, PACK_SRC_DIR]) fs.mkdirSync(d, { recursive: true });

/** @param {string|Uint8Array} s */
function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

/** @param {string} prefix */
async function prepareIncludes(prefix) {
  const dstLean = path.join(INC_ROOT, 'lean');
  if (fs.existsSync(path.join(dstLean, 'lean.h'))) return;
  fs.rmSync(dstLean, { recursive: true, force: true });
  fs.cpSync(path.join(prefix, 'include', 'lean'), dstLean, { recursive: true });
  fs.writeFileSync(path.join(dstLean, 'config.h'), '#pragma once\n#include <lean/version.h>\n#define LEAN_IS_STAGE0 0\n');
  fs.writeFileSync(path.join(INC_ROOT, 'githash.h'), '#define LEAN_GITHASH "sizhi-wasm"\n');
}

/**
 * @param {string} prefix
 * @param {import('./bridge-types.ts').Toolchain} env
 * @param {string} leanSrcRoot
 */
async function ensureRuntimeAndInitLibs(prefix, env, leanSrcRoot) {
  const rtLib = path.join(LIB_DIR, 'libleanrt_wasm.a');
  const initLib = path.join(LIB_DIR, 'libinit_wasm_leanems.a');
  const initStamp = path.join(LIB_DIR, 'libinit_wasm_leanems.stamp');

  const stamp = 'LEAN_EMSCRIPTEN C ABI v1 portable file paths v1';
  const portableCache = fs.existsSync(initStamp) && fs.readFileSync(initStamp, 'utf8').trim() === stamp;
  if (fs.existsSync(rtLib) && fs.existsSync(initLib) && portableCache) {
    console.log('[build:wasm] 复用 .cache 中现成的 libleanrt_wasm.a 与 libinit_wasm_leanems.a（Init/runtime 不重编）。');
    return { rtLib, initLib };
  }
  console.log('[build:wasm] 一次性准备静态库缓存（所有 .c 统一带 -DLEAN_EMSCRIPTEN 保证标量字面量布局正确）…');
  const srcManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/wasm-runtime-sources.json'), 'utf8'));
  const conc = defaultConcurrency();

  if (!fs.existsSync(rtLib) || !portableCache) {
    let rtRoot = process.env.LEAN_RT_SRC_DIR || '';
    if (!rtRoot) {
      const rtRepoCache = path.join(CACHE, 'lean-rt-repo');
      const leanVer = (execFileSync('lean', ['--version'], { env, encoding: 'utf8' }).match(/(\d+\.\d+\.\d+)/) || [])[1] || '4.36.0';
      await fetchRepoFiles(srcManifest.leanRuntime.repository, `v${leanVer}`, srcManifest.leanRuntime.paths, rtRepoCache);
      rtRoot = path.join(rtRepoCache, 'src');
    }
    let uvIncDir = process.env.LIBUV_INCLUDE_DIR || '';
    if (!uvIncDir) {
      const uvRepoCache = path.join(CACHE, 'libuv-repo');
      await fetchRepoFiles(srcManifest.libuvHeaders.repository, srcManifest.libuvHeaders.ref, srcManifest.libuvHeaders.paths, uvRepoCache);
      uvIncDir = path.join(uvRepoCache, 'include');
    }
    const pureRtNames = [
      'debug', 'thread', 'mpz', 'utf8', 'object', 'apply', 'exception', 'interrupt', 'memory', 'stackinfo',
      'compact', 'hash', 'byteslice', 'platform', 'alloc', 'allocprof', 'sharecommon', 'stack_overflow',
      'object_ref', 'mpn', 'mutex', 'cadical', 'io', 'process', 'libuv', 'init_module',
    ];
    const rtObjs = pureRtNames.map((n) => path.join(OBJ_RT, `${n}.o`));
    await mapPool(pureRtNames, conc, (name) =>
      run(env.EMXX, [
        ...portable, ...portableSourceFlags(rtRoot, uvIncDir), '-O2', '-std=c++20', '-DNDEBUG', '-DLEAN_EMSCRIPTEN', '-ffunction-sections', '-fdata-sections',
        '-Wno-deprecated-declarations', '-Wno-unused-parameter',
        `-I${INC_ROOT}`, `-I${rtRoot}`, `-I${path.join(rtRoot, 'runtime')}`, `-I${uvIncDir}`,
        '-c', path.join(rtRoot, 'runtime', `${name}.cpp`), '-o', path.join(OBJ_RT, `${name}.o`),
      ], { env }));
    const uvObj = path.join(OBJ_RT, 'uv_stubs.o');
    await run(env.EMCC, [...portable, ...portableSourceFlags(uvIncDir), '-O2', '-DLEAN_EMSCRIPTEN', `-I${uvIncDir}`, '-c', path.join(ROOT, 'bridge/wasm/uv_stubs.c'), '-o', uvObj], { env });
    fs.rmSync(rtLib, { force: true });
    await run(env.EMAR, ['rcs', rtLib, ...rtObjs, uvObj], { env });
  }

  const initModules = new Set(['Init']);
  const stack = ['Init'];
  while (stack.length) {
    const mod = stack.pop();
    if (mod === undefined) continue;
    const leanFile = path.join(leanSrcRoot, `${mod.replace(/\./g, '/')}.lean`);
    if (!fs.existsSync(leanFile)) continue;
    for (const dep of parseLeanRuntimeImports(fs.readFileSync(leanFile, 'utf8'))) {
      if (!initModules.has(dep) && fs.existsSync(path.join(leanSrcRoot, `${dep.replace(/\./g, '/')}.lean`))) {
        initModules.add(dep);
        stack.push(dep);
      }
    }
  }
  const modList = [...initModules].sort();
  const initCDir = path.join(CACHE, 'init-c');
  const initObjDir = path.join(CACHE, 'init-obj-leanems');
  fs.mkdirSync(initCDir, { recursive: true });
  fs.mkdirSync(initObjDir, { recursive: true });
  await mapPool(modList, conc, async (mod) => {
    const flat = mod.replace(/\./g, '_');
    const cOut = path.join(initCDir, `${flat}.c`);
    if (fs.existsSync(cOut) && fs.statSync(cOut).size > 0) return Promise.resolve();
    const leanFile = path.join(leanSrcRoot, `${mod.replace(/\./g, '/')}.lean`);
    const localEnv = { ...env, LEAN_PATH: path.join(prefix, 'lib', 'lean') };
    await run('lean', ['-c', cOut, `--root=${leanSrcRoot}`, leanFile], { env: localEnv });
  });
  await mapPool(modList, conc, (mod) => {
    const flat = mod.replace(/\./g, '_');
    const cFile = path.join(initCDir, `${flat}.c`);
    const h = crypto.createHash('md5').update(mod).digest('hex').slice(0, 8);
    const oFile = path.join(initObjDir, `${h}_${flat}.o`);
    return run(env.EMCC, [
      ...portable, '-O1', '-DNDEBUG', '-DLEAN_EMSCRIPTEN', '-ffunction-sections', '-fdata-sections', '-Wno-attributes', '-Wno-unused-label',
      `-I${INC_ROOT}`, '-c', cFile, '-o', oFile,
    ], { env });
  });
  fs.rmSync(initLib, { force: true });
  const initObjs = modList.map((mod) => path.join(initObjDir, `${crypto.createHash('md5').update(mod).digest('hex').slice(0, 8)}_${mod.replace(/\./g, '_')}.o`));
  await run(env.EMAR, ['rcs', initLib, ...initObjs], { env });
  fs.writeFileSync(initStamp, stamp + '\n', 'utf8');
  return { rtLib, initLib };
}

/** @param {string} cFile */
function compileCtoObjCached(cFile) {
  const flagsKey = 'wasm-emcc-O2-leanems-ffunction-sections-v4-portable';
  const h = sha256Hex(`${cFile}\n${fs.readFileSync(cFile, 'utf8')}\n${flagsKey}`).slice(0, 24);
  const oFile = path.join(OBJ_CACHE, `${h}.o`);
  usedObjCachePaths.add(oFile);
  if (fs.existsSync(oFile) && fs.statSync(oFile).size > 0) return Promise.resolve(oFile);
  const tmpOut = `${oFile}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}.o`;
  return run(env.EMCC, [
    ...portable, '-O2', '-DNDEBUG', '-DLEAN_EMSCRIPTEN', '-ffunction-sections', '-fdata-sections', '-Wno-attributes', '-Wno-unused-label',
    `-I${INC_ROOT}`, '-c', cFile, '-o', tmpOut,
  ], { env }).then(() => {
    fs.renameSync(tmpOut, oFile);
    return oFile;
  });
}

/**
 * @param {string} initSymName
 * @param {Iterable<string>} extraStubs
 */
function makeShimAndStubSource(initSymName, extraStubs) {
  const baseStubs = [
    'initialize_Lean_AddDecl',
    'initialize_Lean_Attributes',
    'initialize_Lean_Meta_AppBuilder',
    'initialize_Lean_ResolveName',
    'initialize_CnLaw_CnLaw_Kernel_LegalModel_Attributes',
  ];
  const allStubs = new Set([...baseStubs, ...extraStubs]);
  const lines = [
    '#include <lean/lean.h>',
    '#include <stdlib.h>',
    '#include <string.h>',
    'extern "C" void lean_initialize_runtime_module(void);',
    'extern "C" void lean_initialize(void) { lean_initialize_runtime_module(); }',
    'extern "C" {',
    'lean_object* bridge_eval_json(lean_object*, lean_object*);',
    'lean_object* logic_eval_json(lean_object*, lean_object*);',
    `lean_object* ${initSymName}(uint8_t);`,
    `int bridge_init_c(void) {`,
    '  static int g_done = 0;',
    '  if (g_done) return 1;',
    '  lean_initialize_runtime_module();',
    `  lean_object* res = ${initSymName}(1);`,
    '  lean_io_mark_end_initialization();',
    '  if (lean_io_result_is_ok(res)) { lean_dec_ref(res); g_done = 1; return 1; }',
    '  lean_dec_ref(res);',
    '  return 0;',
    '}',
    'void bridge_free_c(void* p) { free(p); }',
    'char* bridge_call_c(const char* id, const char* args) {',
    '  if (!bridge_init_c()) return NULL;',
    '  lean_object* out = bridge_eval_json(lean_mk_string(id), lean_mk_string(args));',
    '  size_t n = lean_string_size(out);',
    '  char* buf = (char*)malloc(n + 1);',
    '  if (!buf) return NULL;',
    '  memcpy(buf, lean_string_cstr(out), n);',
    '  buf[n] = 0;',
    '  lean_dec_ref(out);',
    '  return buf;',
    '}',
    'char* logic_eval_c(const char* logicJson, const char* resultsJson) {',
    '  if (!bridge_init_c()) return NULL;',
    '  lean_object* out = logic_eval_json(lean_mk_string(logicJson), lean_mk_string(resultsJson));',
    '  size_t n = lean_string_size(out);',
    '  char* buf = (char*)malloc(n + 1);',
    '  if (!buf) return NULL;',
    '  memcpy(buf, lean_string_cstr(out), n);',
    '  buf[n] = 0;',
    '  lean_dec_ref(out);',
    '  return buf;',
    '}',
  ];
  for (const s of allStubs) {
    lines.push(`__attribute__((weak)) lean_object* ${s}(uint8_t b) { (void)b; return lean_io_result_mk_ok(lean_box(0)); }`);
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

/**
 * @param {string} initSymName
 * @param {Iterable<string>} extraStubs
 * @param {string|number} tag
 */
function compileShimAndStubs(initSymName, extraStubs, tag) {
  const src = makeShimAndStubSource(initSymName, extraStubs);
  const cppFile = path.join(PACK_SRC_DIR, `shim_stubs_${tag}.cpp`);
  const objFile = path.join(PACK_SRC_DIR, `shim_stubs_${tag}.o`);
  fs.writeFileSync(cppFile, src, 'utf8');
  return run(env.EMXX, [...portable, '-O2', '-std=c++20', '-DLEAN_EMSCRIPTEN', `-I${INC_ROOT}`, '-c', cppFile, '-o', objFile], { env })
    .then(() => objFile);
}

async function main() {
  const prefix = leanPrefix();
  const leanSrcRoot = process.env.LEAN_SRC_ROOT || path.join(prefix, 'src', 'lean');
  const conc = defaultConcurrency();

  await prepareIncludes(prefix);
  const { rtLib, initLib } = await ensureRuntimeAndInitLibs(prefix, env, leanSrcRoot);

  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const subRoot = path.resolve(ROOT, cfg.submodulePath);
  const subIr = path.join(subRoot, '.lake/build/ir');

  const supportedPath = path.join(ROOT, '.cache/bridge/supported-models.json');
  if (!fs.existsSync(supportedPath)) throw new Error('找不到 .cache/bridge/supported-models.json，请先运行 npm run build:models');
  /** @type {CompiledModel[]} */
  const supported = JSON.parse(fs.readFileSync(supportedPath, 'utf8'));
  if (!Array.isArray(supported) || supported.length === 0) throw new Error('supported-models.json 为空');
  console.log(`[build:wasm] 待编译可算模型 ${supported.length} 个，开始按法律/领域分组…`);

  const cliTailText = fs.readFileSync(path.join(ROOT, 'bridge/lean/cli_tail.lean.txt'), 'utf8');
  const bridgeLeanEnv = leanEnv({
    LEAN_PATH: [
      OLEAN_DIR,
      path.join(subRoot, '.lake/build/lib/lean'),
      path.join(prefix, 'lib/lean'),
    ].join(path.delimiter),
  });

  // Group by lawId (sorted) in contiguous chunks of target size so each pack covers whole laws where possible.
  /** @type {Map<string, CompiledModel[]>} */
  const byLaw = new Map();
  for (const m of supported) {
    const k = m.batchTag || 'unknown';
    const group = byLaw.get(k) ?? [];
    group.push(m);
    byLaw.set(k, group);
  }
  const sortedLaws = [...byLaw.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const lawDivisor = new Map();

  /**
   * @param {number} targetModels
   * @returns {CompiledModel[][]}
   */
  function buildGroups(targetModels) {
    const slices = [];
    for (const [lawKey, ms] of sortedLaws) {
      const chunkTarget = Math.max(4, Math.floor(targetModels / (lawDivisor.get(lawKey) || 1)));
      const nChunks = Math.max(1, Math.ceil(ms.length / chunkTarget));
      const balancedSize = Math.ceil(ms.length / nChunks);
      for (let i = 0; i < ms.length; i += balancedSize) slices.push(ms.slice(i, i + balancedSize));
    }
    const groups = [];
    let cur = [];
    for (const sl of slices) {
      if (cur.length > 0 && cur.length + sl.length > targetModels) {
        groups.push(cur);
        cur = [];
      }
      if (sl.length >= targetModels) {
        if (cur.length > 0) { groups.push(cur); cur = []; }
        groups.push(sl);
      } else {
        cur.push(...sl);
      }
    }
    if (cur.length > 0) groups.push(cur);
    return groups;
  }

  // Precompute import lists of each Batch_<tag> wrapper for exact module initializer closure.
  const batchImportsCache = new Map();
  /** @param {string} tag */
  function importsOfBatch(tag) {
    if (!batchImportsCache.has(tag)) {
      const f = path.join(BRIDGE_SRC_DIR, `Batch_${tag}.lean`);
      batchImportsCache.set(tag, parseLeanRuntimeImports(fs.readFileSync(f, 'utf8')).filter((m) => m !== 'BJson' && m !== 'BridgeRuntime'));
    }
    return batchImportsCache.get(tag);
  }

  const TC_C_DIR = path.join(CACHE, 'tc-c');
  fs.mkdirSync(TC_C_DIR, { recursive: true });
  /** @param {string} m */
  const keepTcMod = (m) => ((m === 'Std' || m.startsWith('Std.')) || m === 'Lean.Data' || m.startsWith('Lean.Data.') || m === 'Lean.PersistentHashMap') && !m.startsWith('Std.Tactic');
  const tcClosureSet = new Set();
  const tcStack = ['Std', 'Lean.Data'];
  while (tcStack.length > 0) {
    const m = tcStack.pop();
    if (m === undefined) continue;
    if (tcClosureSet.has(m) || !keepTcMod(m)) continue;
    tcClosureSet.add(m);
    const lp = path.join(leanSrcRoot, `${m.replace(/\./g, '/')}.lean`);
    if (!fs.existsSync(lp)) continue;
    for (const dep of parseLeanRuntimeImports(fs.readFileSync(lp, 'utf8'))) {
      if (!tcClosureSet.has(dep)) tcStack.push(dep);
    }
  }
  const candTcMods = [...tcClosureSet].sort();
  /** @param {string} m */
  const tcCPath = (m) => path.join(TC_C_DIR, `${m.replace(/\./g, '/')}.c`);
  console.log(`[build:wasm] 预生成工具链运行时（Std 非 Tactic + Lean.Data）.c 闭包：${candTcMods.length} 个模块…`);
  await mapPool(candTcMods, 8, async (mod) => {
    const lp = path.join(leanSrcRoot, `${mod.replace(/\./g, '/')}.lean`);
    if (!fs.existsSync(lp)) return;
    const out = tcCPath(mod);
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const lEnv = { ...env, LEAN_PATH: path.join(prefix, 'lib/lean') };
    await run('lean', ['-c', out, `--root=${leanSrcRoot}`, lp], { env: lEnv });
  });
  const tcSources = candTcMods
    .filter((m) => fs.existsSync(tcCPath(m)))
    .map((m) => ({ mod: m, lines: fs.readFileSync(tcCPath(m), 'utf8').split('\n') }));
  console.log(`[build:wasm] 工具链运行时 .c 就绪 ${tcSources.length} 个，建立定义符号索引…`);

  console.log('[build:wasm] 预编译全部候选工具链运行时 .o（内容哈希缓存）并用 llvm-nm 建立全局定义符号索引…');
  const candTcObjs = (await mapPool(candTcMods, 10, async (mod) => {
    const cFile = tcCPath(mod);
    if (!fs.existsSync(cFile)) return null;
    return compileCtoObjCached(cFile);
  })).filter(file => file !== null);
  const tcGlobalDefMap = new Map();
  for (let i = 0; i < candTcObjs.length; i += 100) {
    const batch = candTcObjs.slice(i, i + 100);
    const out = execFileSync('llvm-nm', ['-g', '--defined-only', ...batch], { env, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
    let curObj = null;
    for (const rawLine of out.split('\n')) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      if (line.endsWith('.o:') || line.endsWith('.a:')) { curObj = line.slice(0, -1); continue; }
      const m = /^\S+\s+([A-Z])\s+(.+)$/.exec(line.trim());
      if (m && curObj) {
        const symName = m[2].trim();
        if (!tcGlobalDefMap.has(symName)) tcGlobalDefMap.set(symName, curObj);
      }
    }
  }
  console.log(`[build:wasm] 工具链运行时全局定义符号索引完成：${tcGlobalDefMap.size} 个符号来自 ${candTcObjs.length} 个 .o`);

  // Index functions/prototypes from all runtime .c files already generated in TC_C_DIR (used ONLY for l_/lp_ function body extraction).
  /** @type {import('./bridge-types.ts').FunctionIndex & {includes:Set<string>}} */
  const globalFuncIdx = {
    includes: new Set(['#include <lean/lean.h>']),
    functions: new Map(),
    datas: new Map(),
    fnPrototypes: new Map(),
    dataPrototypes: new Map(),
  };
  const indexedCPaths = new Set();
  /** @param {string} cFile */
  function indexCFileIntoGlobal(cFile) {
    if (indexedCPaths.has(cFile) || !fs.existsSync(cFile)) return;
    indexedCPaths.add(cFile);
    const ix = indexCText(fs.readFileSync(cFile, 'utf8'));
    for (const inc of ix.includes) globalFuncIdx.includes.add(inc);
    for (const [k, v] of ix.functions) if (!globalFuncIdx.functions.has(k)) globalFuncIdx.functions.set(k, v);
    for (const [k, v] of ix.datas) if (!globalFuncIdx.datas.has(k)) globalFuncIdx.datas.set(k, v);
    for (const [k, v] of ix.fnPrototypes) if (!globalFuncIdx.fnPrototypes.has(k)) globalFuncIdx.fnPrototypes.set(k, v);
    for (const [k, v] of ix.dataPrototypes) if (!globalFuncIdx.dataPrototypes.has(k)) globalFuncIdx.dataPrototypes.set(k, v);
  }
  /**
   * @param {string} dir
   * @returns {string[]}
   */
  const walkCFiles = (dir) => {
    /** @type {string[]} */
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkCFiles(p));
      else if (ent.isFile() && ent.name.endsWith('.c')) out.push(p);
    }
    return out;
  };
  for (const cf of walkCFiles(TC_C_DIR).sort()) {
    indexCFileIntoGlobal(cf);
  }
  console.log(`[build:wasm] 函数级抽取索引就绪：${globalFuncIdx.functions.size} 个已生成函数定义可用于按需抽取纯函数段`);

  /**
   * @param {string} dir
   * @returns {string[]}
   */
  function walkAllLeanFiles(dir) {
    /** @type {string[]} */
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkAllLeanFiles(p));
      else if (ent.isFile() && ent.name.endsWith('.lean')) out.push(p);
    }
    return out;
  }
  /** @param {string} m */
  const mangleModName = (m) => m.replace(/_/g, '__').replace(/\./g, '_');
  /** @type {{mod:string, mangled:string, lp:string}[]} */
  const allTcModuleEntries = [];
  for (const dir of ['Lean', 'Std']) {
    for (const lp of walkAllLeanFiles(path.join(leanSrcRoot, dir))) {
      const mod = path.relative(leanSrcRoot, lp).split(path.sep).join('/').replace(/\.lean$/, '').replace(/\//g, '.');
      allTcModuleEntries.push({ mod, mangled: mangleModName(mod), lp });
    }
  }
  allTcModuleEntries.sort((a, b) => b.mangled.length - a.mangled.length);

  /** @param {string} mod */
  async function compileAndIndexModuleC(mod) {
    const lp = path.join(leanSrcRoot, `${mod.replace(/\./g, '/')}.lean`);
    if (!fs.existsSync(lp)) return false;
    const outC = tcCPath(mod);
    if (!fs.existsSync(outC) || fs.statSync(outC).size === 0) {
      fs.mkdirSync(path.dirname(outC), { recursive: true });
      const tmpC = `${outC}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}.c`;
      const lEnv = { ...env, LEAN_PATH: path.join(prefix, 'lib/lean') };
      await run('lean', ['-c', tmpC, `--root=${leanSrcRoot}`, lp], { env: lEnv });
      fs.renameSync(tmpC, outC);
    }
    indexCFileIntoGlobal(outC);
    return true;
  }

  /** @param {string} sym */
  function isExtractablePure(sym) {
    const f = globalFuncIdx.functions.get(sym);
    return Boolean(f && isPureFunctionBody(f.full, globalFuncIdx));
  }

  /** @param {string} sym */
  async function ensureFunctionIndexed(sym) {
    if (sym.endsWith('___boxed')) {
      await ensureFunctionIndexed(sym.slice(0, -'___boxed'.length));
      if (isExtractablePure(sym)) return true;
    }
    if (globalFuncIdx.functions.has(sym)) return isExtractablePure(sym);

    const candidates = [];
    const seenMod = new Set();
    for (const e of allTcModuleEntries) {
      const parts = e.mod.split('.');
      const nsMangled = parts.length > 1 ? mangleModName(parts.slice(0, -1).join('.')) : '';
      const fullMatch = e.mangled.length >= 5 && sym.includes(e.mangled);
      const nsMatch = nsMangled.length >= 8 && sym.includes(`${nsMangled}_`);
      if ((fullMatch || nsMatch) && !seenMod.has(e.mod)) {
        seenMod.add(e.mod);
        candidates.push(e);
      }
    }
    candidates.sort((a, b) => {
      const fa = sym.includes(a.mangled) ? 1 : 0;
      const fb = sym.includes(b.mangled) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      return b.mangled.length - a.mangled.length;
    });

    /** @param {string[]} mods */
    const tryList = async (mods, batchSize = 8, maxCount = 160) => {
      const list = mods.slice(0, maxCount);
      for (let i = 0; i < list.length; i += batchSize) {
        const batch = list.slice(i, i + batchSize);
        await mapPool(batch, batchSize, (m) => compileAndIndexModuleC(m));
        if (isExtractablePure(sym)) return true;
      }
      return false;
    };

    if (await tryList(candidates.map((c) => c.mod))) return true;

    const toks = sym.split('_').filter((t) => t.length >= 6 && /^[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*)+$/.test(t)).sort((a, b) => b.length - a.length).slice(0, 3);
    const tokenMods = [];
    const seenTokMod = new Set();
    for (const tok of toks) {
      const files = [];
      for (const sub of ['Lean', 'Std']) {
        try {
          files.push(...execFileSync('grep', ['-rl', '--include=*.lean', '-F', tok, path.join(leanSrcRoot, sub)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 40));
        } catch { /* no match */ }
      }
      for (const lp of new Set(files)) {
        const mod = path.relative(leanSrcRoot, lp).split(path.sep).join('/').replace(/\.lean$/, '').replace(/\//g, '.');
        if (!seenMod.has(mod) && !seenTokMod.has(mod)) {
          seenTokMod.add(mod);
          tokenMods.push(mod);
        }
      }
    }
    if (await tryList(tokenMods, 8, 120)) return true;
    return isExtractablePure(sym);
  }

  const outDir = path.join(ROOT, 'public/wasm');
  fs.mkdirSync(outDir, { recursive: true });

  // Shared, append-only pool across packs and size-split attempts. Archives only pull referenced members,
  // so a shared pool never bloats packs; it only avoids re-discovering the same helper symbols each time.
  const specSeedSet = new Set();
  let extractedSpecObj = null;
  const globalExtraObjPool = new Set();
  const globalExtraStubs = new Set();
  const poolLibPath = path.join(PACK_SRC_DIR, 'libextra_pool.a');
  let poolLibDirty = true;

  async function rebuildPoolLibIfNeeded() {
    if (!poolLibDirty) return poolLibPath;
    fs.rmSync(poolLibPath, { force: true });
    const objs = [...globalExtraObjPool];
    if (objs.length === 0) {
      // Create a tiny empty archive with one placeholder object so emar produces a valid archive.
      const dummyC = path.join(PACK_SRC_DIR, 'pool_dummy.c');
      fs.writeFileSync(dummyC, 'int sizhi_pool_dummy_symbol = 0;\n', 'utf8');
      const dummyO = await compileCtoObjCached(dummyC);
      await run(env.EMAR, ['rcs', poolLibPath, dummyO], { env });
    } else {
      await run(env.EMAR, ['rcs', poolLibPath, ...objs], { env });
    }
    poolLibDirty = false;
    return poolLibPath;
  }

  let globalPackCap = 300;
  let prevGroupSig = '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const targetModels = globalPackCap;
    const groups = buildGroups(targetModels);
    console.log(`[build:wasm] 第 ${attempt + 1} 轮分包：${groups.length} 包（每包目标模型 ≤${targetModels}，按法律分组）`);

    const packMeta = [];
    for (let p = 0; p < groups.length; p += 1) {
      const models = groups[p];
      const modName = `PackRoot_${p}`;
      const src = generateRootWrapperSource(models, cliTailText, { noMain: true });
      const leanFile = path.join(PACK_SRC_DIR, `${modName}.lean`);
      fs.writeFileSync(leanFile, src, 'utf8');
      packMeta.push({ p, models, modName, leanFile });
    }
    await mapPool(packMeta, 4, async (pm) => {
      return leanCompileFile({
        leanFile: pm.leanFile,
        moduleName: pm.modName,
        rootDir: PACK_SRC_DIR,
        oleanDir: OLEAN_DIR,
        cDir: C_DIR,
        env: bridgeLeanEnv,
      });
    });

    const allUniqueCs = new Set();
    const perPackCs = packMeta.map((pm) => {
      const batchTags = [...new Set(pm.models.map((m) => m.batchTag))].sort();
      const localCs = [
        path.join(C_DIR, 'BJson.c'),
        path.join(C_DIR, 'BridgeRuntime.c'),
        ...batchTags.map((t) => path.join(C_DIR, `Batch_${t}.c`)),
        path.join(C_DIR, `${pm.modName}.c`),
      ];
      for (const c of localCs) if (!fs.existsSync(c)) throw new Error(`缺少本地 .c：${c}`);
      const seeds = batchTags.flatMap((t) => importsOfBatch(t));
      const closure = computeModuleClosure(seeds, [{ dir: subRoot }, { dir: leanSrcRoot }]);
      const upCs = [];
      for (const m of closure) {
        const rel = m.replace(/\./g, '/');
        if (!fs.existsSync(path.join(subRoot, `${rel}.lean`))) continue;
        const cp = path.join(subIr, `${rel}.c`);
        if (!fs.existsSync(cp)) throw new Error(`闭包上游模块缺少 .c（fail-closed）：${m} -> ${cp}`);
        upCs.push(cp);
      }
      for (const c of [...localCs, ...upCs]) allUniqueCs.add(c);
      return { localCs, upCs: [...new Set(upCs)] };
    });

    console.log(`[build:wasm] 去重后共 ${allUniqueCs.size} 个 C 文件需编译为 WASM .o（并发 ${conc}）`);
    await mapPool([...allUniqueCs], conc, (cFile) => compileCtoObjCached(cFile));
    console.log('[build:wasm] C -> WASM .o 编译完成，开始分包顺序链接（共享辅助池预热）…');

    const packResults = [];
    for (let idx = 0; idx < packMeta.length; idx += 1) {
      const pm = packMeta[idx];
      const { localCs, upCs } = perPackCs[idx];
      const mjsName = pm.p === 0 ? 'bridge_models.mjs' : `bridge_models_p${pm.p}.mjs`;
      const wasmName = pm.p === 0 ? 'bridge_models.wasm' : `bridge_models_p${pm.p}.wasm`;
      const outMjs = path.join(outDir, mjsName);
      const initSym = `initialize_${pm.modName.replace(/_/g, '__').replace(/\./g, '_')}`;
      let linked = false;

      for (let iter = 0; iter < 30; iter += 1) {
        const shimObj = await compileShimAndStubs(initSym, [...globalExtraStubs], `${pm.p}_pool_${iter}_${globalExtraStubs.size}`);
        const baseObjs = [];
        for (const c of [...localCs, ...upCs]) baseObjs.push(await compileCtoObjCached(c));

        const packLib = path.join(PACK_SRC_DIR, `libpack_${pm.p}.a`);
        fs.rmSync(packLib, { force: true });
        await run(env.EMAR, ['rcs', packLib, ...new Set(baseObjs)], { env });
        const sharedPoolLib = await rebuildPoolLibIfNeeded();

        try {
          await run(env.EMXX, [
            '-O2', '-std=c++20', '-Wl,--gc-sections', '-Wl,--error-limit=0',
            shimObj,
            ...(extractedSpecObj ? [extractedSpecObj] : []),
            '-Wl,--start-group', packLib, sharedPoolLib, rtLib, initLib, '-Wl,--end-group',
            '-o', outMjs,
            '-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sEXPORT_NAME=createBridgeModule',
            '-sEXPORTED_FUNCTIONS=["_bridge_call_c","_bridge_free_c","_bridge_init_c","_logic_eval_c"]',
            '-sEXPORTED_RUNTIME_METHODS=["ccall","UTF8ToString"]',
            '-sALLOW_MEMORY_GROWTH=1', '-sINVOKE_RUN=0', '-sNO_EXIT_RUNTIME=1',
            '-sENVIRONMENT=web,worker,node',
          ], { env });
          linked = true;
          break;
        } catch (e) {
          const msg = e instanceof Error
            ? String(('stderr' in e && e.stderr) || ('stdout' in e && e.stdout) || e.message) : String(e);
          const undefMatches = [...msg.matchAll(/undefined symbol:\s+(\S+)/g)].map((m) => m[1]);
          if (undefMatches.length === 0) throw e;

          const newStubs = new Set();
          const newPoolObjs = new Set();
          const newSpecSeeds = [];
          const unknownSyms = [];

          for (const symRaw of new Set(undefMatches)) {
            const sym = symRaw.replace(/^_+/, '');
            if (sym.includes('initialize_Lean_') || sym.includes('initialize_Std_Tactic') || sym === 'initialize_Lean' || sym.startsWith('meta_initialize_')) {
              if (!globalExtraStubs.has(sym)) newStubs.add(sym);
              continue;
            }
            if (sym.includes('initialize_')) {
              const hitObj = tcGlobalDefMap.get(symRaw) || tcGlobalDefMap.get(sym);
              if (hitObj) {
                if (!globalExtraObjPool.has(hitObj)) newPoolObjs.add(hitObj);
              } else {
                unknownSyms.push(sym);
              }
              continue;
            }
            if (await ensureFunctionIndexed(sym)) {
              if (!specSeedSet.has(sym)) newSpecSeeds.push(sym);
            } else {
              const rtObj = tcGlobalDefMap.get(sym) || tcGlobalDefMap.get(symRaw);
              if (rtObj && !globalExtraObjPool.has(rtObj)) newPoolObjs.add(rtObj);
              else if (!rtObj) unknownSyms.push(sym);
            }
          }

          if (unknownSyms.length > 0) {
            throw new Error(`包 ${pm.p} 链接有 ${unknownSyms.length} 个符号无法解析：${unknownSyms.slice(0, 40).join(', ')}`);
          }

          for (const s of newSpecSeeds) specSeedSet.add(s);
          if (newSpecSeeds.length > 0) {
            const closure = collectClosureFromIndex(globalFuncIdx, [...specSeedSet]);
            const code = emitCombinedSpecsC([{ parsed: globalFuncIdx, closure, allFnPrototypes: globalFuncIdx.fnPrototypes }]);
            const cOut = path.join(PACK_SRC_DIR, `extractedSpecs_${specSeedSet.size}.c`);
            fs.writeFileSync(cOut, code, 'utf8');
            extractedSpecObj = await compileCtoObjCached(cOut);
          }
          for (const o of newPoolObjs) globalExtraObjPool.add(o);
          if (newPoolObjs.size > 0) poolLibDirty = true;
          for (const s of newStubs) globalExtraStubs.add(s);

          const changedCount = newStubs.size + newPoolObjs.size + newSpecSeeds.length;
          if (changedCount === 0) {
            throw new Error(`包 ${pm.p} 链接缺符号无法继续收敛：${Array.from(new Set(undefMatches)).slice(0, 20).join(', ')}`);
          }
          console.log(`[build:wasm] 包 ${pm.p} 迭代 ${iter + 1}：新增桩 ${newStubs.size}、初始化器 .o 池新增 ${newPoolObjs.size}（池总 ${globalExtraObjPool.size}）、抽取种子新增 ${newSpecSeeds.length}`);
        }
      }
      if (!linked) throw new Error(`包 ${pm.p} 在 30 次链接迭代后仍未链接成功`);
      const wasmPath = path.join(outDir, wasmName);
      const bytes = fs.statSync(wasmPath).size;
      packResults.push({ packIndex: pm.p, mjs: mjsName, wasm: wasmName, modelCount: pm.models.length, bytes, modelIds: pm.models.map((m) => m.id) });
      console.log(`[build:wasm] 包 ${pm.p + 1}/${packMeta.length} 链接完成：${(bytes / 1024 / 1024).toFixed(2)} MB，${pm.models.length} 个模型`);
    }

    const maxBytes = packResults.reduce((m, pr) => Math.max(m, pr.bytes), 0);
    for (const pr of packResults) {
      console.log(`[build:wasm] ${pr.wasm}: ${(pr.bytes / 1024 / 1024).toFixed(2)} MB，模型 ${pr.modelCount} 个`);
    }
    const limitBytes = 15 * 1024 * 1024;
    if (maxBytes > limitBytes) {
      const oversize = packResults.filter((pr) => pr.bytes > limitBytes);
      const affectedSet = new Set();
      for (const pr of oversize) {
        const cnt = new Map();
        for (const m of groups[pr.packIndex]) {
          const k = m.batchTag || 'unknown';
          cnt.set(k, (cnt.get(k) || 0) + 1);
        }
        const ranked = [...cnt.entries()].sort((a, b) => b[1] - a[1]);
        for (const [k] of ranked.slice(0, 2)) affectedSet.add(k);
      }
      for (const k of affectedSet) lawDivisor.set(k, (lawDivisor.get(k) || 1) * 2);
      const groupSig = groups.map((g) => `${g.length}:${g[0]?.batchTag}:${g[g.length - 1]?.batchTag}`).join('|');
      if (groupSig === prevGroupSig) {
        globalPackCap = Math.max(16, Math.floor(globalPackCap / 2));
        console.log(`[build:wasm] 分组未变化，全局包容量上限减半至 ${globalPackCap} 继续重链（共享池保留）…`);
      } else {
        console.log(`[build:wasm] ${oversize.length} 个分包超 15MB（最大 ${(maxBytes / 1024 / 1024).toFixed(2)} MB），细分涉及小 wrapper 组并重分组重链…`);
      }
      prevGroupSig = groupSig;
      continue;
    }

    // Remove stale numbered pack files from older runs with more packs.
    for (const fn of fs.readdirSync(outDir)) {
      if (/^bridge_models_p\d+\.(mjs|wasm)$/.test(fn)) {
        const n = Number(fn.match(/^bridge_models_p(\d+)\./)?.[1]);
        if (n >= packResults.length) fs.rmSync(path.join(outDir, fn), { force: true });
      }
    }
    /** @type {Record<string, number>} */
    const modelToPack = {};
    for (const pr of packResults) for (const id of pr.modelIds) modelToPack[id] = pr.packIndex;
    const publicPacks = packResults.map((pr) => ({ mjs: pr.mjs, wasm: pr.wasm, modelCount: pr.modelCount, bytes: pr.bytes, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, pr.wasm))).digest('hex') }));
    fs.writeFileSync(path.join(outDir, 'wasm-packs.json'), JSON.stringify({
      format: 'sizhi-wasm-packs',
      version: 1,
      upstreamCommit: cfg.commit,
      packs: publicPacks,
      modelToPack,
    }), 'utf8');

    // Fail-closed post-link real execution smoke on every pack (prevents silently stubbed initializers).
    const { pathToFileURL } = await import('node:url');
    const vecPath = path.join(ROOT, 'qa-data/verification-vectors.json');
    /** @type {import('./bridge-types.ts').TestVector[]} */
    const vecs = JSON.parse(fs.readFileSync(vecPath, 'utf8'));
    for (const pr of packResults) {
      const mod = await import(pathToFileURL(path.join(outDir, pr.mjs)).href).then((m) => m.default({ locateFile: /** @param {string} f */ (f) => path.join(outDir, f) }));
      if (mod._bridge_init_c() !== 1) throw new Error(`分包 ${pr.mjs} bridge_init_c 失败（冒烟自检）`);
      const packVecs = vecs.filter((v) => modelToPack[v.modelId] === pr.packIndex).slice(0, 5);
      if (packVecs.length === 0) throw new Error(`分包 ${pr.mjs} 找不到测试向量（冒烟自检）`);
      for (const v of packVecs) {
        const ptr = mod.ccall('bridge_call_c', 'number', ['string', 'string'], [v.modelId, JSON.stringify(v.args)]);
        const txt = ptr ? mod.UTF8ToString(ptr) : '';
        if (ptr) mod._bridge_free_c(ptr);
        const parsed = JSON.parse(txt || 'null');
        if (!parsed || !parsed.ok || JSON.stringify(parsed.result) !== JSON.stringify(v.result)) {
          throw new Error(`分包 ${pr.mjs} 冒烟真算与原生结果不符（模型 ${v.modelId}）：wasm=${txt} 期望=${JSON.stringify(v.result)}`);
        }
      }
      const lptr = mod.ccall('logic_eval_c', 'number', ['string', 'string'], ['{"op":"and","args":[{"op":"lit","value":"established"},{"op":"lit","value":"established"}]}', '{}']);
      const ltxt = lptr ? mod.UTF8ToString(lptr) : '';
      if (lptr) mod._bridge_free_c(lptr);
      if (JSON.parse(ltxt || 'null')?.result !== 'established') throw new Error(`分包 ${pr.mjs} logic_eval_c 冒烟失败：${ltxt}`);
    }

    for (const fn of fs.readdirSync(OBJ_CACHE)) {
      if (fn.endsWith('.o')) {
        const full = path.join(OBJ_CACHE, fn);
        if (!usedObjCachePaths.has(full)) fs.rmSync(full, { force: true });
      }
    }
    writeResourceHashes(path.join(ROOT, 'public'));
    console.log(`[build:wasm] 全部 ${packResults.length} 个分包均 ≤15MB（最大 ${(maxBytes / 1024 / 1024).toFixed(2)} MB），已通过每包真实模型与公式冒烟自检，共接入 ${supported.length} 个可算模型。`);
    return;
  }
  throw new Error('多次调整后仍无法将所有 WASM 分包控制在 15MB 以内');
}


main().catch((e) => {
  console.error(`[build:wasm] 失败：${e?.stack || e?.message || e}`);
  process.exit(1);
});
