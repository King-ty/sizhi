// Build-time generator for default scan text packs (.json.gz) and optional SQLite FTS5 packs (.sqlite.gz + engine wasm).
// Uses the official @sqlite.org/sqlite-wasm engine both to build and to run FTS5 indexes so build/runtime SQLite versions match exactly.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sqlite3Init from '@sqlite.org/sqlite-wasm';
import { canonicalEdition } from '../lib/bridge/catalog-editions.ts';
import { bigramTokens } from '../lib/search/bigram.ts';
import { FTS5_DDL_SQL, FTS5_DDL_VERSION } from '../lib/search/sqlite-fts5-engine.ts';
import { SEARCH_TEXT_PACK_VERSION } from '../lib/search/types.ts';
import { chineseNumeralToInt } from '../lib/search/normalize.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function sha256HexOfBytes(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function articleNumberFromRef(ref, fallback = '') {
  const m = /第0*(\d+)条(?:之([一二三四五六七八九十百]+))?/.exec(path.basename(String(ref || '')));
  if (m) {
    const base = String(Number(m[1]));
    if (m[2]) {
      const sv = chineseNumeralToInt(m[2]);
      if (sv !== null) return `${base}_${sv}`;
    }
    return base;
  }
  return String(fallback || '').replace(/^第|条$/g, '');
}

export function collectCorpusArticleRows(publicDir, corpusRegistry) {
  const rows = [];
  const seen = new Set();
  for (const law of corpusRegistry.laws || []) {
    const packPath = path.join(publicDir, 'model-data', law.pack);
    if (!fs.existsSync(packPath)) throw new Error(`缺少语料分包（fail-closed）：${packPath}`);
    const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
    for (const f of pack.files || []) {
      if (seen.has(f.file)) continue;
      seen.add(f.file);
      rows.push({
        ref: f.file,
        lawTitle: law.canonicalTitle,
        article: articleNumberFromRef(f.file, f.article || ''),
        edition: law.edition || '',
        text: f.text,
      });
    }
  }
  return rows;
}

export function buildModelTextRows(models) {
  return models.map((m) => ({
    modelId: m.id,
    edition: m.edition, canonicalEdition: canonicalEdition(m),
    lawTitle: m.lawTitle || m.lawOfficialTitle || '',
    article: m.article !== undefined && m.article !== null ? String(m.article) : '',
    text: [m.lawTitle || m.lawOfficialTitle || '', m.conclusion || '', m.scopeNote || '', m.externalFacts || ''].filter(Boolean).join('\n'),
  }));
}

export function buildSearchTextPacks({ publicDir, upstreamCommit, articleRows, modelRows }) {
  const dir = path.join(publicDir, 'model-data', 'search-packs');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const writePack = (kind, records) => {
    const obj = {
      format: 'sizhi-search-text-pack',
      version: SEARCH_TEXT_PACK_VERSION,
      upstreamCommit,
      kind,
      count: records.length,
      records,
    };
    const rawBuf = Buffer.from(JSON.stringify(obj), 'utf8');
    const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
    const rel = `search-packs/${kind}-text.json.gz`;
    fs.writeFileSync(path.join(dir, `${kind}-text.json.gz`), gzBuf);
    return { file: rel, modelDataFile: `model-data/${rel}`, rawBytes: rawBuf.length, gzipBytes: gzBuf.length, sha256: sha256HexOfBytes(gzBuf), count: records.length };
  };

  const articles = writePack('articles', articleRows);
  const models = writePack('models', modelRows);
  return { articles, models };
}

async function buildOneFtsDbBytes(sqlite3, name, rows, kindTag, upstreamCommit) {
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    db.exec('PRAGMA journal_mode = OFF;');
    db.exec('PRAGMA synchronous = OFF;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec(FTS5_DDL_SQL);
    const stFts = db.prepare('INSERT INTO fts(rowid, lawTitle, body) VALUES (?, ?, ?)');
    const stMeta = db.prepare('INSERT INTO meta(rowid, ref, lawTitle, article, edition, canonicalEdition, content) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const stInfo = db.prepare('INSERT OR REPLACE INTO pack_info(k, v) VALUES (?, ?)');
    try {
      db.exec('BEGIN');
      rows.forEach((r, i) => {
        const rowid = i + 1;
        const title = String(r.lawTitle || '');
        stFts.bind([rowid, bigramTokens(title).join(' '), bigramTokens(r.text).join(' ')]).step();
        stFts.reset();
        stMeta.bind([rowid, String(r.ref || r.modelId || ''), title, String(r.article ?? ''), String(r.edition ?? ''), String(r.canonicalEdition ?? r.edition ?? ''), String(r.text || '')]).step();
        stMeta.reset();
      });
      stInfo.bind(['upstreamCommit', upstreamCommit]).step(); stInfo.reset();
      stInfo.bind(['schemaVersion', String(FTS5_DDL_VERSION)]).step(); stInfo.reset();
      stInfo.bind(['kind', kindTag]).step(); stInfo.reset();
      db.exec('COMMIT');
      db.exec("INSERT INTO fts(fts) VALUES('optimize');");
      db.exec('PRAGMA optimize;');
    } finally {
      stFts.finalize();
      stMeta.finalize();
      stInfo.finalize();
    }

    const szPtr = sqlite3.capi.sqlite3_malloc(4);
    const dataPtr = sqlite3.capi.sqlite3_serialize(db.pointer, 'main', szPtr, 0);
    if (!dataPtr) throw new Error(`sqlite3_serialize 失败：${name}`);
    const view = new DataView(sqlite3.wasm.heap8u().buffer);
    const byteLen = view.getUint32(szPtr, true);
    const out = Buffer.alloc(byteLen);
    Buffer.from(sqlite3.wasm.heap8u().buffer, dataPtr, byteLen).copy(out);
    sqlite3.capi.sqlite3_free(szPtr);
    sqlite3.capi.sqlite3_free(dataPtr);
    return out;
  } finally {
    db.close();
  }
}

export async function buildSqliteFts5Packs({ publicDir, upstreamCommit, articleRows, modelRows, wasmSourcePath }) {
  const dir = path.join(publicDir, 'model-data', 'search-sqlite');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const srcWasm = wasmSourcePath || path.join(ROOT, 'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm');
  if (!fs.existsSync(srcWasm)) throw new Error(`找不到 SQLite WASM 引擎文件：${srcWasm}（请先 npm ci）`);
  const wasmBuf = fs.readFileSync(srcWasm);

  const wasmCopy = new Uint8Array(wasmBuf);
  const sqlite3 = await sqlite3Init({
    wasmBinary: wasmCopy,
    instantiateWasm(imports, cb) {
      const instance = new WebAssembly.Instance(new WebAssembly.Module(wasmCopy), imports);
      cb(instance);
      return instance.exports;
    },
    locateFile: () => 'sqlite3.wasm',
  });

  const modelInputRows = modelRows.map((r) => ({ ...r, ref: r.modelId }));

  const buildOne = async (name, rows, kindTag) => {
    const rawBuf = await buildOneFtsDbBytes(sqlite3, name, rows, kindTag, upstreamCommit);
    const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
    fs.writeFileSync(path.join(dir, `${name}.sqlite.gz`), gzBuf);
    return {
      file: `search-sqlite/${name}.sqlite.gz`,
      rawBytes: rawBuf.length,
      gzipBytes: gzBuf.length,
      bytes: gzBuf.length,
      sha256: sha256HexOfBytes(gzBuf),
      count: rows.length,
    };
  };

  const articles = await buildOne('articles-fts', articleRows, 'articles');
  const models = await buildOne('models-fts', modelInputRows, 'models');

  fs.writeFileSync(path.join(dir, 'sqlite3.wasm'), wasmBuf);
  const sqliteWasm = {
    file: 'search-sqlite/sqlite3.wasm',
    bytes: wasmBuf.length,
    sha256: sha256HexOfBytes(wasmBuf),
  };
  const indexObj = {
    format: 'sizhi-sqlite-search-index',
    version: 1,
    schemaVersion: FTS5_DDL_VERSION,
    upstreamCommit,
    sqliteWasm,
    articles,
    models,
  };
  fs.writeFileSync(path.join(dir, 'pack-index.json'), JSON.stringify(indexObj, null, 2) + '\n', 'utf8');
  return { index: indexObj, dir };
}

export function createSqliteSearchOfflineTarball({ publicDir, outTarPath }) {
  const srcDir = path.join(publicDir, 'model-data', 'search-sqlite');
  const required = ['sqlite3.wasm', 'articles-fts.sqlite.gz', 'models-fts.sqlite.gz', 'pack-index.json'];
  for (const f of required) {
    if (!fs.existsSync(path.join(srcDir, f))) throw new Error(`生成 SQLite 离线安装包缺少文件：${path.join(srcDir, f)}`);
  }
  const tmp = fs.mkdtempSync(path.join(path.dirname(outTarPath), 'sqlite-tar-stage-'));
  try {
    const sums = [];
    for (const f of required) {
      const data = fs.readFileSync(path.join(srcDir, f));
      fs.writeFileSync(path.join(tmp, f), data);
      sums.push(`${sha256HexOfBytes(data)}  ${f}`);
    }
    fs.writeFileSync(path.join(tmp, 'SHA256SUMS'), sums.join('\n') + '\n', 'utf8');
    fs.mkdirSync(path.dirname(outTarPath), { recursive: true });
    execFileSync('tar', ['-czf', outTarPath, '-C', tmp, ...fs.readdirSync(tmp).sort()], { stdio: 'pipe' });
    const tarBuf = fs.readFileSync(outTarPath);
    return { path: outTarPath, bytes: tarBuf.length, sha256: sha256HexOfBytes(tarBuf) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
