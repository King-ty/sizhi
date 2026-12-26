// Shared Emscripten toolchain resolution and subprocess helpers for WASM build scripts.
// All machine-specific locations come from environment variables or PATH; none are hardcoded here.

import { spawn } from 'node:child_process';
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
      else {
        const err = new Error(`命令失败 (${code}): ${cmd} ${args.slice(0, 4).join(' ')}\n${stderr.slice(-3000)}`);
        err.stderr = stderr;
        err.stdout = stdout;
        reject(err);
      }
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

function githubAuthHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const h = { 'User-Agent': 'sizhi-build-script' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function encodeSegments(s) {
  return String(s).split('/').map(encodeURIComponent).join('/');
}

async function fetchWithRetry(url, headers, asBinary = false) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const res = await fetch(url, { headers, redirect: 'follow' });
      if (res.ok) {
        if (asBinary) return Buffer.from(await res.arrayBuffer());
        return await res.json();
      }
      lastErr = new Error(`HTTP ${res.status} ${res.statusText}`);
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 500 * attempt));
  }
  throw new Error(`下载失败（重试 4 次后）：${url} — ${lastErr ? lastErr.message : '未知错误'}`);
}

// Download explicit repository-relative file paths straight from raw.githubusercontent.com (no gh CLI,
// no api.github.com tree call -> avoids anonymous 60 req/hr tree-API rate limits). Predicate fallback
// uses the GitHub tree API only when an explicit array of paths is not supplied.
export async function fetchRepoFiles(repo, ref, pathsOrPredicate, destDir) {
  let relPaths;
  if (Array.isArray(pathsOrPredicate)) {
    relPaths = pathsOrPredicate;
  } else {
    const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
    const tree = await fetchWithRetry(treeUrl, githubAuthHeaders(), false);
    if (!tree || !Array.isArray(tree.tree) || tree.truncated) {
      throw new Error(`获取 ${repo}@${ref} 文件树失败或被截断`);
    }
    relPaths = tree.tree.filter((x) => x.type === 'blob' && pathsOrPredicate(x.path)).map((b) => b.path);
  }
  const pending = relPaths.filter((p) => !fs.existsSync(path.join(destDir, p)));
  if (pending.length === 0) return { total: relPaths.length, fetched: 0 };
  console.log(`[wasm-fetch] ${repo}@${ref}: 需拉取 ${pending.length} 个源码/头文件…`);
  await mapPool(pending, 16, async (rel) => {
    const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeSegments(ref)}/${encodeSegments(rel)}`;
    const buf = await fetchWithRetry(rawUrl, { 'User-Agent': 'sizhi-build-script' }, true);
    if (buf.length === 0) throw new Error(`下载到空文件：${rel}`);
    const dst = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  });
  return { total: relPaths.length, fetched: pending.length };
}

export function defaultConcurrency() {
  return Math.min(10, Math.max(2, os.cpus().length));
}
