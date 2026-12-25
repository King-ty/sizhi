// Shared Emscripten toolchain resolution and subprocess helpers for WASM build scripts.
// All machine-specific locations come from environment variables or PATH; none are hardcoded here.

import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function resolveEmscriptenEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  const emRoot = env.EMSDK_ROOT || '';
  const extraPath = [];
  if (emRoot) {
    const emsDir = path.join(emRoot, 'upstream', 'emscripten');
    const llvmDir = path.join(emRoot, 'upstream', 'bin');
    if (!env.EM_CONFIG && fs.existsSync(path.join(emRoot, '.emscripten'))) {
      env.EM_CONFIG = path.join(emRoot, '.emscripten');
    }
    extraPath.push(emsDir, llvmDir);
    const nodeDir = path.join(emRoot, 'node');
    if (fs.existsSync(nodeDir)) {
      for (const sub of fs.readdirSync(nodeDir)) {
        const bin = path.join(nodeDir, sub, 'bin');
        if (fs.existsSync(bin)) extraPath.push(bin);
      }
    }
    env.EMCC = env.EMCC || path.join(emsDir, 'emcc');
    env.EMXX = env.EMXX || path.join(emsDir, 'em++');
    env.EMAR = env.EMAR || path.join(emsDir, 'emar');
  }
  env.PATH = [...extraPath, env.PATH || ''].filter(Boolean).join(path.delimiter);
  env.EMCC = env.EMCC || 'emcc';
  env.EMXX = env.EMXX || 'em++';
  env.EMAR = env.EMAR || 'emar';
  return env;
}

export function run(cmd, args, opts = {}) {
  const res = spawn(cmd, args, { stdio: opts.stdio || 'pipe', cwd: opts.cwd, env: opts.env || process.env });
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    if (res.stdout) res.stdout.on('data', (d) => { stdout += d.toString(); });
    if (res.stderr) res.stderr.on('data', (d) => { stderr += d.toString(); });
    res.on('error', reject);
    res.on('close', (code) => {
      if (code === 0) resolve({ code, stdout, stderr });
      else reject(new Error(`命令失败 (${code}): ${cmd} ${args.slice(0, 4).join(' ')}\n${stderr.slice(-3000)}`));
    });
  });
}

export async function mapPool(items, concurrency, fn) {
  const results = Array.from({ length: items.length });
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function ghJson(args) {
  const { stdout } = await execFileAsync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function fetchRepoFiles(repo, ref, predicate, destDir) {
  const tree = await ghJson(['api', `repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`]);
  const blobs = tree.tree.filter((x) => x.type === 'blob' && predicate(x.path));
  const pending = blobs.filter((b) => !fs.existsSync(path.join(destDir, b.path)));
  if (pending.length === 0) return { total: blobs.length, fetched: 0 };
  console.log(`[wasm-fetch] ${repo}@${ref}: 需拉取 ${pending.length} 个源码/头文件…`);
  await mapPool(pending, 16, async (b) => {
    const j = await ghJson(['api', `repos/${repo}/git/blobs/${b.sha}`]);
    const buf = Buffer.from(j.content, 'base64');
    const dst = path.join(destDir, b.path);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  });
  return { total: blobs.length, fetched: pending.length };
}

export function defaultConcurrency() {
  return Math.min(10, Math.max(2, os.cpus().length));
}
