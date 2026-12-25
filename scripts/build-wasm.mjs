#!/usr/bin/env node
// Cross-compile upstream LegalModel bridge and Lean runtime to browser-loadable WASM.
// Usage: EMSDK_ROOT=<emsdk dir> npm run build:wasm
// Optional env: LEAN_RT_SRC_DIR (dir containing runtime/ and util/), LIBUV_INCLUDE_DIR (dir containing uv.h).
// Intermediate caches live under .cache/wasm-build/ (gitignored). Output: public/wasm/bridge_models.{mjs,wasm}.

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConcurrency, fetchRepoFiles, mapPool, resolveEmscriptenEnv, run } from './wasm-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = resolveEmscriptenEnv(process.env);
const elanBin = path.join(os.homedir(), '.elan', 'bin');
env.PATH = `${env.PATH}${path.delimiter}${elanBin}`;


const CACHE = path.join(ROOT, '.cache', 'wasm-build');
const OBJ_RT = path.join(CACHE, 'rt-obj');
const OBJ_INIT = path.join(CACHE, 'init-obj');
const OBJ_MODELS = path.join(CACHE, 'models-obj');
const INC_ROOT = path.join(CACHE, 'include');
const LIB_DIR = path.join(CACHE, 'lib');
for (const d of [CACHE, OBJ_RT, OBJ_INIT, OBJ_MODELS, INC_ROOT, LIB_DIR]) fs.mkdirSync(d, { recursive: true });

function leanToolchainPrefix() {
  const prefix = execFileSync('lean', ['--print-prefix'], { env, encoding: 'utf8' }).trim();
  return prefix;
}

function findUpstreamCFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...findUpstreamCFiles(p));
    else if (ent.isFile() && ent.name.endsWith('.c')) out.push(p);
  }
  return out.sort();
}

function parseLeanImports(src) {
  const mods = [];
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('--')) continue;
    if (/(?:^|\s)meta\s+import/.test(line)) continue;
    const m = /^(?:public\s+)?import\s+(?:all\s+)?([A-Za-z0-9_.]+)/.exec(line);
    if (m) mods.push(m[1]);
  }
  return mods;
}

async function prepareIncludes(prefix) {
  const dstLean = path.join(INC_ROOT, 'lean');
  fs.rmSync(dstLean, { recursive: true, force: true });
  fs.cpSync(path.join(prefix, 'include', 'lean'), dstLean, { recursive: true });
  fs.writeFileSync(path.join(dstLean, 'config.h'), '#pragma once\n#include <lean/version.h>\n#define LEAN_IS_STAGE0 0\n');
  fs.writeFileSync(path.join(INC_ROOT, 'githash.h'), '#define LEAN_GITHASH "rule-sandbox-wasm"\n');
}

async function main() {
  const prefix = leanToolchainPrefix();
  const leanSrcRoot = process.env.LEAN_SRC_ROOT || path.join(prefix, 'src', 'lean');
  const versionMatch = /(\d+\.\d+\.\d+)/.exec(fs.readFileSync(path.join(prefix, 'include', 'lean', 'version.h'), 'utf8'));
  const versionStr = versionMatch ? versionMatch[1] : '4.36.0';

  console.log('[build:wasm] 准备头文件与运行时源码…');
  await prepareIncludes(prefix);

  const srcManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/wasm-runtime-sources.json'), 'utf8'));

  let rtRoot = process.env.LEAN_RT_SRC_DIR || '';
  if (!rtRoot) {
    const rtRepoCache = path.join(CACHE, 'lean-rt-repo');
    const leanVer = (execFileSync('lean', ['--version'], { env, encoding: 'utf8' }).match(/(\d+\.\d+\.\d+)/) || [])[1] || versionStr;
    await fetchRepoFiles(srcManifest.leanRuntime.repository, `v${leanVer}`, srcManifest.leanRuntime.paths, rtRepoCache);
    rtRoot = path.join(rtRepoCache, 'src');
  }
  if (!fs.existsSync(path.join(rtRoot, 'runtime', 'io.cpp'))) {
    throw new Error(`LEAN_RT_SRC_DIR 无效（找不到 runtime/io.cpp）：${rtRoot}`);
  }

  let uvIncDir = process.env.LIBUV_INCLUDE_DIR || '';
  if (!uvIncDir) {
    const uvRepoCache = path.join(CACHE, 'libuv-repo');
    await fetchRepoFiles(srcManifest.libuvHeaders.repository, srcManifest.libuvHeaders.ref, srcManifest.libuvHeaders.paths, uvRepoCache);
    uvIncDir = path.join(uvRepoCache, 'include');
  }

  // 1. Compile Lean runtime objects (single archive, LEAN_EMSCRIPTEN on all units).
  const pureRtNames = [
    'debug', 'thread', 'mpz', 'utf8', 'object', 'apply', 'exception', 'interrupt', 'memory', 'stackinfo',
    'compact', 'hash', 'byteslice', 'platform', 'alloc', 'allocprof', 'sharecommon', 'stack_overflow',
    'object_ref', 'mpn', 'mutex', 'cadical', 'io', 'process', 'libuv', 'init_module',
  ];
  console.log(`[build:wasm] 编译 Lean 运行时（${pureRtNames.length} 个 cpp + uv_stubs.c）…`);
  const rtObjs = pureRtNames.map((n) => path.join(OBJ_RT, `${n}.o`));
  const conc = defaultConcurrency();
  await mapPool(pureRtNames, conc, (name) =>
    run(env.EMXX, [
      '-O2', '-std=c++20', '-DNDEBUG', '-DLEAN_EMSCRIPTEN', '-ffunction-sections', '-fdata-sections',
      '-Wno-deprecated-declarations', '-Wno-unused-parameter',
      `-I${INC_ROOT}`, `-I${rtRoot}`, `-I${path.join(rtRoot, 'runtime')}`, `-I${uvIncDir}`,
      '-c', path.join(rtRoot, 'runtime', `${name}.cpp`), '-o', path.join(OBJ_RT, `${name}.o`),
    ], { env }));

  const uvObj = path.join(OBJ_RT, 'uv_stubs.o');
  await run(env.EMCC, ['-O2', '-DLEAN_EMSCRIPTEN', `-I${uvIncDir}`, '-c', path.join(ROOT, 'bridge/wasm/uv_stubs.c'), '-o', uvObj], { env });
  const rtLib = path.join(LIB_DIR, 'libleanrt_wasm.a');
  fs.rmSync(rtLib, { force: true });
  await run(env.EMAR, ['rcs', rtLib, ...rtObjs, uvObj], { env });

  // 2. Build Init closure .c -> .o -> libinit_wasm.a (all runtime imports incl. `import all`).
  const initModules = new Set(['Init']);
  const stack = ['Init'];
  while (stack.length) {
    const mod = stack.pop();
    const leanFile = path.join(leanSrcRoot, `${mod.replace(/\./g, '/')}.lean`);
    if (!fs.existsSync(leanFile)) continue;
    for (const dep of parseLeanImports(fs.readFileSync(leanFile, 'utf8'))) {
      if (!initModules.has(dep) && fs.existsSync(path.join(leanSrcRoot, `${dep.replace(/\./g, '/')}.lean`))) {
        initModules.add(dep);
        stack.push(dep);
      }
    }
  }
  const modList = [...initModules].sort();
  console.log(`[build:wasm] Init 运行时闭包共 ${modList.length} 个模块，生成 C…`);
  const initCDir = path.join(CACHE, 'init-c');
  fs.mkdirSync(initCDir, { recursive: true });
  await mapPool(modList, conc, (mod) => {
    const flat = mod.replace(/\./g, '_');
    const cOut = path.join(initCDir, `${flat}.c`);
    if (fs.existsSync(cOut) && fs.statSync(cOut).size > 0) return Promise.resolve();
    const leanFile = path.join(leanSrcRoot, `${mod.replace(/\./g, '/')}.lean`);
    const localEnv = { ...env, LEAN_PATH: path.join(prefix, 'lib', 'lean') };
    return run('lean', ['-c', cOut, `--root=${leanSrcRoot}`, leanFile], { env: localEnv });
  });

  console.log('[build:wasm] 用 emcc 编译 Init C 文件…');
  await mapPool(modList, conc, (mod) => {
    const flat = mod.replace(/\./g, '_');
    const cFile = path.join(initCDir, `${flat}.c`);
    const h = crypto.createHash('md5').update(mod).digest('hex').slice(0, 8);
    const oFile = path.join(OBJ_INIT, `${h}_${flat}.o`);
    return run(env.EMCC, [
      '-O1', '-DNDEBUG', '-ffunction-sections', '-fdata-sections', '-Wno-attributes', '-Wno-unused-label',
      `-I${INC_ROOT}`, '-c', cFile, '-o', oFile,
    ], { env });
  });
  const initLib = path.join(LIB_DIR, 'libinit_wasm.a');
  fs.rmSync(initLib, { force: true });
  const initObjs = modList.map((mod) => path.join(OBJ_INIT, `${crypto.createHash('md5').update(mod).digest('hex').slice(0, 8)}_${mod.replace(/\./g, '_')}.o`));
  await run(env.EMAR, ['rcs', initLib, ...initObjs], { env });

  // 3. Compile model + bridge C files and shim, link bridge_models.wasm.
  const upstreamCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const upIr = path.join(ROOT, upstreamCfg.submodulePath || 'third_party/lean-cn-law', '.lake/build/ir');
  const localIr = path.join(ROOT, '.cache/bridge/lakeproj/.lake/build/ir');
  const localCs = ['BJson.c', 'BridgeRuntime.c', 'GeneratedWrappers.c'].map((n) => {
    const p = path.join(localIr, n);
    if (!fs.existsSync(p)) throw new Error(`找不到 ${n}，请先运行 npm run build:models`);
    return p;
  });
  const upCs = findUpstreamCFiles(path.join(upIr, 'CnLaw'));
  if (upCs.length === 0) throw new Error(`上游 CnLaw C 文件为空，请先编译 ${upstreamCfg.submodulePath}`);
  console.log(`[build:wasm] 编译模型 C 文件：上游 ${upCs.length} + 桥接 ${localCs.length}`);

  const modelObjs = await mapPool([...upCs, ...localCs], conc, (cFile, i) => {
    const oFile = path.join(OBJ_MODELS, `${i}_${path.basename(cFile, '.c')}.o`);
    return run(env.EMCC, [
      '-O2', '-DNDEBUG', '-ffunction-sections', '-fdata-sections', '-Wno-attributes', '-Wno-unused-label',
      `-I${INC_ROOT}`, '-c', cFile, '-o', oFile,
    ], { env }).then(() => oFile);
  });
  const modelsLib = path.join(LIB_DIR, 'libmodels_wasm.a');
  fs.rmSync(modelsLib, { force: true });
  await run(env.EMAR, ['rcs', modelsLib, ...modelObjs], { env });

  const shimObj = path.join(OBJ_MODELS, 'shim.o');
  await run(env.EMXX, [
    '-O2', '-std=c++20', '-DLEAN_EMSCRIPTEN', `-I${INC_ROOT}`,
    '-c', path.join(ROOT, 'bridge/wasm/shim.cpp'), '-o', shimObj,
  ], { env });

  const outDir = path.join(ROOT, 'public/wasm');
  fs.mkdirSync(outDir, { recursive: true });
  const outMjs = path.join(outDir, 'bridge_models.mjs');
  console.log('[build:wasm] 链接 bridge_models.wasm…');
  await run(env.EMXX, [
    '-O2', '-std=c++20', '-Wl,--gc-sections',
    shimObj,
    '-Wl,--start-group', modelsLib, rtLib, initLib, '-Wl,--end-group',
    '-o', outMjs,
    '-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sEXPORT_NAME=createBridgeModule',
    '-sEXPORTED_FUNCTIONS=["_bridge_call_c","_bridge_free_c","_bridge_init_c"]',
    '-sEXPORTED_RUNTIME_METHODS=["ccall","UTF8ToString"]',
    '-sALLOW_MEMORY_GROWTH=1', '-sINVOKE_RUN=0', '-sNO_EXIT_RUNTIME=1',
    '-sENVIRONMENT=web,worker,node',
  ], { env });
  console.log(`[build:wasm] 完成：${path.relative(ROOT, path.join(outDir, 'bridge_models.wasm'))} (${fs.statSync(path.join(outDir, 'bridge_models.wasm')).size} bytes)`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
