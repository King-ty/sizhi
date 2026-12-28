// One-click SQLite FTS5 search engine installer/status/remover (zero manual file copying by users).
// Stores payload under <installRoot>/model-data/search-sqlite/ and completion marker installed.json at installRoot.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const SQLITE_ENGINE_FILES = ['sqlite3.wasm', 'articles-fts.sqlite.gz', 'models-fts.sqlite.gz', 'pack-index.json'];
const SUB_REL = 'model-data/search-sqlite';

export function sha256HexNode(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function defaultSqliteInstallDir(bridgeOpts = {}) {
  const cacheRoot = path.resolve(bridgeOpts.cacheDir || process.env.SIZHI_CACHE_DIR || path.join(os.homedir(), '.cache', 'sizhi'));
  return path.join(cacheRoot, 'search-sqlite-installed');
}

export function resolveTargetInstallDir(opts = {}) {
  const explicit = opts.installDir || opts.bridgeOpts?.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR || '';
  if (explicit) return { installDir: path.resolve(explicit), explicit: true };
  return { installDir: defaultSqliteInstallDir(opts.bridgeOpts || {}), explicit: false };
}

export function installedFilePath(installRoot, name) {
  return path.join(installRoot, 'model-data', 'search-sqlite', name);
}

export function getInstalledSqliteInfo(installRoot) {
  const abs = path.resolve(installRoot);
  const metaPath = path.join(abs, 'installed.json');
  let meta = null;
  try {
    if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    meta = null;
  }
  let sizeBytes = 0;
  const missing = [];
  for (const f of SQLITE_ENGINE_FILES) {
    const p = installedFilePath(abs, f);
    if (!fs.existsSync(p)) missing.push(f);
    else sizeBytes += fs.statSync(p).size;
  }
  const validMeta = Boolean(meta && meta.format === 'sizhi-sqlite-installed');
  const installed = validMeta && missing.length === 0;
  return {
    installed,
    broken: Boolean(validMeta && missing.length > 0) || (!validMeta && missing.length < SQLITE_ENGINE_FILES.length && fs.existsSync(path.join(abs, 'model-data', 'search-sqlite'))),
    installDir: abs,
    upstreamCommit: validMeta ? String(meta.upstreamCommit || '') : '',
    installedAt: validMeta ? String(meta.installedAt || '') : '',
    sizeBytes,
    missing,
    files: validMeta ? meta.files || {} : {},
  };
}

function atomicWriteFile(destPath, bytes) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmp = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, destPath);
}

function verifyAgainstPackIndex(name, buf, idx) {
  if (name === 'sqlite3.wasm') {
    if (sha256HexNode(buf) !== idx.sqliteWasm?.sha256) throw new Error(`SHA-256 校验失败（fail-closed）：${name}`);
  } else if (name === 'articles-fts.sqlite.gz') {
    if (sha256HexNode(buf) !== idx.articles?.sha256) throw new Error(`SHA-256 校验失败（fail-closed）：${name}`);
  } else if (name === 'models-fts.sqlite.gz') {
    if (sha256HexNode(buf) !== idx.models?.sha256) throw new Error(`SHA-256 校验失败（fail-closed）：${name}`);
  }
}

function writeVerifiedPayload(installRoot, filesMap, idx, metaExtra) {
  const writtenFiles = {};
  for (const name of SQLITE_ENGINE_FILES) {
    const buf = filesMap[name];
    atomicWriteFile(installedFilePath(installRoot, name), buf);
    writtenFiles[`${SUB_REL}/${name}`] = { sha256: sha256HexNode(buf), bytes: buf.byteLength };
  }
  const installedMeta = {
    format: 'sizhi-sqlite-installed',
    version: 1,
    upstreamCommit: String(idx.upstreamCommit || ''),
    schemaVersion: idx.schemaVersion,
    installedAt: new Date().toISOString(),
    ...metaExtra,
    files: writtenFiles,
  };
  atomicWriteFile(path.join(path.resolve(installRoot), 'installed.json'), Buffer.from(JSON.stringify(installedMeta, null, 2) + '\n', 'utf8'));
  return installedMeta;
}

export async function fetchSqliteInstallPlanFromSource(source) {
  const idxRaw = await source.readJson(`${SUB_REL}/pack-index.json`);
  if (!idxRaw || idxRaw.format !== 'sizhi-sqlite-search-index') throw new Error('资源源上的 SQLite 检索包清单（pack-index.json）格式不正确');
  let totalDownloadBytes = 0;
  if (typeof idxRaw.sqliteWasm?.bytes === 'number') totalDownloadBytes += idxRaw.sqliteWasm.bytes;
  if (typeof idxRaw.articles?.gzipBytes === 'number') totalDownloadBytes += idxRaw.articles.gzipBytes;
  if (typeof idxRaw.models?.gzipBytes === 'number') totalDownloadBytes += idxRaw.models.gzipBytes;
  return {
    upstreamCommit: String(idxRaw.upstreamCommit || ''),
    schemaVersion: idxRaw.schemaVersion,
    totalDownloadBytes,
    files: [...SQLITE_ENGINE_FILES],
  };
}

export async function installSqliteFromSource({ installRoot, source }) {
  const idxBuf = await source.readBytes(`${SUB_REL}/pack-index.json`);
  const idx = JSON.parse(Buffer.from(idxBuf).toString('utf8'));
  if (!idx || idx.format !== 'sizhi-sqlite-search-index' || !idx.sqliteWasm || !idx.articles || !idx.models) {
    throw new Error('资源源 SQLite 检索包清单 pack-index.json 无效');
  }
  let hashes = {};
  try {
    const h = await source.readJson('model-data/resource-hashes.json');
    if (h && h.hashes) hashes = h.hashes;
  } catch { /* pack-index sha256 also verified */ }

  const filesMap = {};
  for (const name of SQLITE_ENGINE_FILES) {
    const buf = name === 'pack-index.json' ? idxBuf : await source.readBytes(`${SUB_REL}/${name}`);
    verifyAgainstPackIndex(name, buf, idx);
    const expectedHashEntry = hashes[`${SUB_REL}/${name}`];
    if (expectedHashEntry && sha256HexNode(buf) !== expectedHashEntry) {
      throw new Error(`资源清单 SHA-256 校验失败（fail-closed）：${name}`);
    }
    filesMap[name] = buf;
  }
  const meta = writeVerifiedPayload(installRoot, filesMap, idx, { sourceType: 'online', sourceLabel: String(source.name || 'remote') });
  let sizeBytes = 0;
  for (const n of SQLITE_ENGINE_FILES) sizeBytes += filesMap[n].byteLength;
  return { ok: true, installDir: path.resolve(installRoot), upstreamCommit: meta.upstreamCommit, sizeBytes, files: meta.files };
}

export function inspectSqliteOfflineTarball(fromFile) {
  if (!fs.existsSync(fromFile) || !fs.statSync(fromFile).isFile()) {
    throw new Error(`找不到离线安装包文件：${fromFile}`);
  }
  return { fileName: path.basename(fromFile), bytes: fs.statSync(fromFile).size };
}

export function installSqliteFromTarball({ installRoot, fromFile }) {
  inspectSqliteOfflineTarball(fromFile);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-sqlite-tar-'));
  try {
    execFileSync('tar', ['-xzf', path.resolve(fromFile), '-C', tmpDir], { stdio: 'pipe' });
    const sumsPath = path.join(tmpDir, 'SHA256SUMS');
    if (!fs.existsSync(sumsPath)) throw new Error('离线安装包缺少 SHA256SUMS 哈希清单（fail-closed），拒绝安装');
    const sumsText = fs.readFileSync(sumsPath, 'utf8');
    const sumMap = new Map();
    for (const line of sumsText.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(t);
      if (!m) throw new Error(`SHA256SUMS 行格式非法：${t.slice(0, 40)}`);
      const fname = m[2].trim();
      if (fname.includes('/') || fname.includes('\\') || fname === '..') throw new Error(`SHA256SUMS 包含非法文件名：${fname}`);
      sumMap.set(fname, m[1]);
    }

    const filesMap = {};
    for (const name of SQLITE_ENGINE_FILES) {
      const expected = sumMap.get(name);
      if (!expected) throw new Error(`SHA256SUMS 未列出必需文件：${name}（fail-closed）`);
      const fp = path.join(tmpDir, name);
      if (!fs.existsSync(fp)) throw new Error(`离线安装包缺少文件：${name}`);
      const buf = fs.readFileSync(fp);
      if (sha256HexNode(buf) !== expected) throw new Error(`离线安装包文件 SHA-256 校验失败（fail-closed）：${name}`);
      filesMap[name] = buf;
    }
    const idx = JSON.parse(filesMap['pack-index.json'].toString('utf8'));
    if (!idx || idx.format !== 'sizhi-sqlite-search-index') throw new Error('离线安装包内 pack-index.json 格式非法');
    for (const name of ['sqlite3.wasm', 'articles-fts.sqlite.gz', 'models-fts.sqlite.gz']) {
      verifyAgainstPackIndex(name, filesMap[name], idx);
    }

    const meta = writeVerifiedPayload(installRoot, filesMap, idx, { sourceType: 'from-file' });
    let sizeBytes = 0;
    for (const n of SQLITE_ENGINE_FILES) sizeBytes += filesMap[n].byteLength;
    return { ok: true, installDir: path.resolve(installRoot), upstreamCommit: meta.upstreamCommit, sizeBytes, files: meta.files };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function removeSqliteEngine(installRoot) {
  const abs = path.resolve(installRoot);
  const info = getInstalledSqliteInfo(abs);
  const metaPath = path.join(abs, 'installed.json');
  const toDelete = new Set(SQLITE_ENGINE_FILES.map((f) => path.join(abs, 'model-data', 'search-sqlite', f)));
  if (info.files && typeof info.files === 'object') {
    for (const rel of Object.keys(info.files)) {
      const p = path.resolve(abs, rel);
      if (p.startsWith(abs + path.sep)) toDelete.add(p);
    }
  }
  let removedCount = 0;
  for (const p of toDelete) {
    if (!p.startsWith(abs + path.sep)) continue;
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        fs.unlinkSync(p);
        removedCount += 1;
      }
    } catch { /* best-effort file removal */ }
  }
  try { if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath); } catch { /* ignore */ }
  for (const d of [path.join(abs, 'model-data', 'search-sqlite'), path.join(abs, 'model-data')]) {
    try { fs.rmdirSync(d); } catch { /* non-empty directory left intact intentionally */ }
  }
  return { ok: true, installDir: abs, removedCount, wasInstalled: info.installed };
}
