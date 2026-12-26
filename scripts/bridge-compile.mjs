// Shared Lean toolchain helpers for bridge native & WASM builds.
// Compiles .lean -> .olean/.c directly via `lean` and .c -> .o via `leanc` in isolated cache dirs,
// avoiding concurrent `lake build` lock contention with upstream builds.

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export const BRIDGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function leanEnv(extra = {}) {
  const elanBin = path.join(os.homedir(), '.elan', 'bin');
  return {
    ...process.env,
    PATH: `${elanBin}${path.delimiter}${process.env.PATH || ''}`,
    PYTHONDONTWRITEBYTECODE: '1',
    ...extra,
  };
}

export function leanPrefix() {
  return execFileSync('lean', ['--print-prefix'], { env: leanEnv(), encoding: 'utf8' }).trim();
}

export async function mapPool(items, concurrency, fn) {
  let next = 0;
  let done = 0;
  const errors = [];
  const out = Array.from({ length: items.length });
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        errors.push({ item: items[i], error: e });
      }
      done += 1;
      if (done % 50 === 0) console.log(`  [pool] ${done}/${items.length} 完成`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length || 1) }, worker));
  if (errors.length > 0) {
    const firstItem = typeof errors[0].item === 'object' ? JSON.stringify(errors[0].item) : String(errors[0].item);
    const e = new Error(`并行任务失败 ${errors.length} 项，首个错误：${firstItem} -> ${errors[0].error?.message || errors[0].error}`);
    e.failures = errors;
    throw e;
  }
  return out;
}

export function parseLeanRuntimeImports(src) {
  const mods = [];
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('--')) continue;
    if (/^(?:public\s+)?meta\s+import/.test(line)) continue;
    const m = /^(?:public\s+)?import\s+(?:all\s+)?([A-Za-z0-9_.]+)/.exec(line);
    if (m) mods.push(m[1]);
  }
  return mods;
}

export function moduleLeanPath(rootDir, mod) {
  return path.join(rootDir, `${mod.replace(/\./g, '/')}.lean`);
}

export function computeModuleClosure(seedMods, sourceRoots) {
  const closure = new Set();
  const visitedNonLocal = new Set();
  const stack = [...seedMods];
  while (stack.length > 0) {
    const m = stack.pop();
    if (closure.has(m)) continue;
    closure.add(m);
    let srcFile = null;
    for (const r of sourceRoots) {
      const f = moduleLeanPath(r.dir, m);
      if (fs.existsSync(f)) { srcFile = f; break; }
    }
    if (!srcFile) continue;
    if (visitedNonLocal.has(srcFile)) continue;
    visitedNonLocal.add(srcFile);
    for (const dep of parseLeanRuntimeImports(fs.readFileSync(srcFile, 'utf8'))) {
      if (!closure.has(dep)) stack.push(dep);
    }
  }
  return closure;
}

export function leanCompileFile(opts) {
  const { leanFile, moduleName, rootDir, oleanDir, cDir, env, extraArgs = [], useCache = false, cacheDeps = [] } = opts;
  const oleanPath = path.join(oleanDir, `${moduleName.replace(/\./g, '/')}.olean`);
  const cPath = path.join(cDir, `${moduleName.replace(/\./g, '/')}.c`);
  if (useCache && fs.existsSync(oleanPath) && fs.existsSync(cPath)) {
    const srcMtime = fs.statSync(leanFile).mtimeMs;
    const outMtime = Math.min(fs.statSync(oleanPath).mtimeMs, fs.statSync(cPath).mtimeMs);
    const depFresh = cacheDeps.every((d) => fs.existsSync(d) && fs.statSync(d).mtimeMs <= outMtime);
    if (outMtime >= srcMtime && depFresh) return Promise.resolve({ moduleName, oleanPath, cPath, cached: true });
  }
  fs.mkdirSync(path.dirname(oleanPath), { recursive: true });
  fs.mkdirSync(path.dirname(cPath), { recursive: true });
  const args = ['-o', oleanPath, '-c', cPath, `--root=${rootDir}`, ...extraArgs, leanFile];
  return execFileP('lean', args, { env, maxBuffer: 64 * 1024 * 1024, timeout: 20 * 60 * 1000 })
    .then(() => ({ moduleName, oleanPath, cPath }))
    .catch((e) => {
      const detail = [e.stdout, e.stderr].filter(Boolean).join('\n') || e.message || String(e);
      throw new Error(`lean 编译失败 (${moduleName}): ${String(detail).slice(-3000)}`);
    });
}

export function leancToObj(cFile, oFile, env, optLevel = '-O1') {
  fs.mkdirSync(path.dirname(oFile), { recursive: true });
  return execFileP('leanc', [optLevel, '-Wno-attributes', '-Wno-unused-label', '-c', cFile, '-o', oFile], {
    env,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
  }).then(() => oFile);
}
