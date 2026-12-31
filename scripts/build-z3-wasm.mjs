#!/usr/bin/env node
// Cross-compile single-threaded Z3 static library and rule-sandbox Z3 bridge to WASM (no pthread,
// non-shared WebAssembly.Memory so plain GitHub Pages static hosting works without COOP/COEP).
// Usage: EMSDK_ROOT=<emsdk dir> npm run build:z3-wasm
// Optional env: Z3_SRC_DIR (existing Z3 checkout), Z3_BUILD_DIR_NAME (single directory name inside Z3 root,
// default "build-wasm"), PYTHON (Python executable for Z3's mk_make.py).

import fs from 'node:fs';
import { writeResourceHashes } from './runtime-hashes.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defaultConcurrency, portableSourceFlags, resolveEmscriptenEnv, run } from './wasm-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = resolveEmscriptenEnv(process.env);

async function main() {
  const z3Cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/z3.json'), 'utf8'));
  const z3Src = path.resolve(process.env.Z3_SRC_DIR || path.join(ROOT, '.cache', 'z3-src'));
  if (!fs.existsSync(path.join(z3Src, 'src/api/c++/z3++.h'))) {
    fs.mkdirSync(path.dirname(z3Src), { recursive: true });
    console.log(`[build:z3-wasm] 克隆 Z3 源码 ${z3Cfg.ref}…`);
    execFileSync('git', ['clone', '--depth', '1', '--branch', z3Cfg.ref, z3Cfg.repository, z3Src], { stdio: 'inherit', env });
  }

  const buildName = process.env.Z3_BUILD_DIR_NAME || 'build-wasm';
  if (!/^[A-Za-z0-9_-]+$/.test(buildName)) {
    throw new Error('Z3_BUILD_DIR_NAME 只能是 Z3 根目录下一级目录名（字母数字/横杠/下划线）');
  }
  const buildDir = path.join(z3Src, buildName);
  const libz3 = path.join(buildDir, 'libz3.a');

  if (!fs.existsSync(libz3)) {
    const py = process.env.PYTHON || 'python3';
    const pyEnv = {
      ...env,
      CC: env.EMCC,
      CXX: env.EMXX,
      CFLAGS: '-O2 -DPOLLING_TIMER -DNO_Z3_COUNTERS',
      CXXFLAGS: '-O2 -fexceptions -DPOLLING_TIMER -DNO_Z3_COUNTERS',
      PYTHONDONTWRITEBYTECODE: '1',
    };
    console.log(`[build:z3-wasm] 生成 Z3 单线程 Makefile（${buildName}）…`);
    execFileSync(py, ['scripts/mk_make.py', '--single-threaded', '--staticlib', '-b', buildName], {
      cwd: z3Src, env: pyEnv, stdio: 'inherit',
    });
  }

  const configMkPath = path.join(buildDir, 'config.mk');
  let cfg = fs.readFileSync(configMkPath, 'utf8');
  cfg = cfg
    .replace(/ -arch arm64/g, '')
    .replace(/ -lpthread/g, '')
    .replace(/^CC=.*$/m, `CC=${env.EMCC}`)
    .replace(/^CXX=.*$/m, `CXX=${env.EMXX}`)
    .replace(/^AR=.*$/m, `AR=${env.EMAR}`);
  fs.writeFileSync(configMkPath, cfg);

  const jobs = String(defaultConcurrency());
  console.log(`[build:z3-wasm] 编译 libz3.a（-j${jobs}）…`);
  execFileSync('make', ['-C', buildDir, `-j${jobs}`, 'libz3.a'], { env, stdio: 'inherit' });

  const outDir = path.join(ROOT, 'public/wasm-z3');
  fs.mkdirSync(outDir, { recursive: true });
  const outMjs = path.join(outDir, 'z3_bridge.mjs');
  console.log('[build:z3-wasm] 链接 z3_bridge.wasm…');
  await run(env.EMXX, [
    ...portableSourceFlags(ROOT, z3Src, env.EMSDK_ROOT), '-Os', '-std=c++20', '-fexceptions', '-DSINGLE_THREAD', '-Wl,--gc-sections',
    `-I${path.join(z3Src, 'src/api/c++')}`,
    `-I${path.join(z3Src, 'src/api')}`,
    `-I${path.join(z3Src, 'src')}`,
    `-I${buildDir}`,
    path.join(ROOT, 'bridge/z3/z3_bridge.cpp'),
    libz3,
    '-o', outMjs,
    '-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sEXPORT_NAME=createZ3Module',
    '-sEXPORTED_FUNCTIONS=["_zs_solve","_zs_free"]',
    '-sEXPORTED_RUNTIME_METHODS=["ccall","UTF8ToString"]',
    '-sALLOW_MEMORY_GROWTH=1', '-sINVOKE_RUN=0', '-sNO_EXIT_RUNTIME=1',
    '-sENVIRONMENT=web,worker,node',
  ], { env });

  writeResourceHashes(path.join(ROOT, 'public'));
  console.log(`[build:z3-wasm] 完成：public/wasm-z3/z3_bridge.wasm (${fs.statSync(path.join(outDir, 'z3_bridge.wasm')).size} bytes)`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
