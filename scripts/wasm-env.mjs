// Shared Emscripten toolchain resolution and subprocess helpers for WASM build scripts.
// All machine-specific locations come from environment variables or PATH; none are hardcoded here.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Keep __FILE__ and compiler debug locations independent of the builder's username and checkout.
/** @param {...(string | undefined)} locations */
export function portableSourceFlags(...locations) {
  const dirs = new Set();
  for (const location of locations) {
    if (!location) continue;
    dirs.add(path.resolve(location));
    if (fs.existsSync(location)) dirs.add(fs.realpathSync(location));
  }
  return [...dirs].map(dir => `-ffile-prefix-map=${dir}=.`);
}

/** @returns {import('./bridge-types.ts').Toolchain} */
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
  return { ...env, EMCC: env.EMCC, EMXX: env.EMXX, EMAR: env.EMAR };
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {Pick<import('node:child_process').SpawnOptions, 'cwd' | 'env' | 'stdio'>} [opts]
 * @returns {Promise<{code:number,stdout:string,stderr:string}>}
 */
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
        reject(Object.assign(err, { stderr, stdout }));
      }
    });
  });
}

/**
 * @template T, U
 * @param {readonly T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<U> | U} fn
 * @returns {Promise<U[]>}
 */
export async function mapPool(items, concurrency, fn) {
  /** @type {U[]} */
  const results = [];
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
  /** @type {Record<string,string>} */
  const h = { 'User-Agent': 'sizhi-build-script' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

/** @param {string} s */
function encodeSegments(s) {
  return String(s).split('/').map(encodeURIComponent).join('/');
}

/**
 * @typedef {{tree: {type:string, path:string}[], truncated?:boolean}} RepoTree
 */
/**
 * @overload
 * @param {string} url
 * @param {Record<string,string>} headers
 * @param {true} asBinary
 * @param {number} [attempts]
 * @returns {Promise<Buffer>}
 */
/**
 * @overload
 * @param {string} url
 * @param {Record<string,string>} headers
 * @param {false} asBinary
 * @returns {Promise<RepoTree>}
 */
/**
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {boolean} asBinary
 * @returns {Promise<Buffer | RepoTree>}
 */
async function fetchWithRetry(url, headers, asBinary, attempts = 6) {
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(url, { headers, redirect: 'follow' });
      if (res.ok) {
        if (asBinary) return Buffer.from(await res.arrayBuffer());
        return await res.json();
      }
      lastErr = new Error(`HTTP ${res.status} ${res.statusText}`);
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
    const backoff = Math.min(20_000, 800 * (2 ** (attempt - 1))) + Math.floor(Math.random() * 500);
    await new Promise((r) => setTimeout(r, backoff));
  }
  throw new Error(`下载失败（重试 ${attempts} 次后）：${url} — ${lastErr ? lastErr.message : '未知错误'}`);
}

// Fetch repository source files reliably in ONE tarball HTTP download (avoids 100+ parallel raw requests
// hitting raw.githubusercontent.com connection limits); falls back to low-concurrency raw downloads.
/**
 * @param {string} repo
 * @param {string} ref
 * @param {string[] | ((path:string) => boolean)} pathsOrPredicate
 * @param {string} destDir
 */
export async function fetchRepoFiles(repo, ref, pathsOrPredicate, destDir) {
  /** @type {string[]} */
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

  try {
    const tarballUrl = `https://codeload.github.com/${repo}/tar.gz/${encodeURIComponent(ref)}`;
    const tgzBuf = await fetchWithRetry(tarballUrl, githubAuthHeaders(), true, 5);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-tar-fetch-'));
    try {
      const tgzPath = path.join(tmpDir, 'repo.tar.gz');
      fs.writeFileSync(tgzPath, tgzBuf);
      const firstLine = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
      const rootDir = firstLine.split('/')[0];
      if (!rootDir) throw new Error('压缩包为空');
      const members = pending.map((rel) => `${rootDir}/${rel}`);
      execFileSync('tar', ['-xzf', tgzPath, '-C', tmpDir, ...members], { stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 });
      for (const rel of pending) {
        const src = path.join(tmpDir, rootDir, rel);
        if (!fs.existsSync(src)) throw new Error(`压缩包缺少预期文件：${rel}`);
        const dst = path.join(destDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
      return { total: relPaths.length, fetched: pending.length };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } catch (tarErr) {
    console.warn(`[wasm-fetch] 压缩包方式失败，降级低并发单文件下载：${tarErr instanceof Error ? tarErr.message.slice(0, 160) : String(tarErr)}`);
  }

  await mapPool(pending, 4, async (rel) => {
    const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeSegments(ref)}/${encodeSegments(rel)}`;
    const buf = await fetchWithRetry(rawUrl, { 'User-Agent': 'sizhi-build-script' }, true, 6);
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
