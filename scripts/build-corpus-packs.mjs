#!/usr/bin/env node
// Build full-corpus per-law packs + lightweight registry for verbatim citation verification.
// Verifies hashes fail-closed against upstream files_sha256 / manifest sha256 where published.

import crypto from 'node:crypto';
import { buildConstitutionHistory } from './build-constitution-history.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @param {Buffer} buf */
function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * @param {string | undefined} title
 * @returns {string[]}
 */
function makeAliases(title) {
  const base = String(title || '').replace(/[《》<>「」\s\u3000]/g, '').trim();
  /** @type {Set<string>} */
  const out = new Set();
  if (!base) return [];
  out.add(base);
  if (base.startsWith('中华人民共和国') && base.length > 7) out.add(base.slice(7));
  return [...out];
}

/** @param {string} filePath */
function articleFromName(filePath) {
  const m = /第0*(\d+)条/.exec(path.basename(filePath));
  return m ? String(Number(m[1])) : undefined;
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function walkMd(dir) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkMd(p));
    else if (ent.isFile() && ent.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

/**
 * @param {string} subRoot
 * @param {{commit:string}} cfg
 * @param {string} outDir
 */
export function buildCorpusRegistry(subRoot, cfg, outDir) {
  /** @type {import('./law-types.ts').CorpusEntity[]} */
  const entities = [];
  /** @type {Set<string>} */
  const includedPaths = new Set();

  // 1. National per-law corpus directories (286 dirs with source.json).
  const natRoot = path.join(subRoot, 'corpus', 'national');
  if (fs.existsSync(natRoot)) {
    const dirs = fs.readdirSync(natRoot).filter((d) => fs.statSync(path.join(natRoot, d)).isDirectory()).sort();
    for (const lawId of dirs) {
      const dir = path.join(natRoot, lawId);
      const metaPath = path.join(dir, 'source.json');
      if (!fs.existsSync(metaPath)) continue;
      const metas = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const meta = Array.isArray(metas) ? metas[0] : metas;
      const titleZh = meta.title_zh || lawId;
      const fmap = meta.files_sha256 || {};

      const candidateFiles = [
        ...walkMd(path.join(dir, 'articles')),
        ...fs.readdirSync(dir).filter((fn) => fn.endsWith('.md')).map((fn) => path.join(dir, fn)),
      ].sort();

      const files = [];
      for (const abs of candidateFiles) {
        const buf = fs.readFileSync(abs);
        const digest = sha256(buf);
        const fn = path.basename(abs);
        const exp = fmap[fn] || fmap[`articles/${fn}`];
        if (exp && exp !== digest) {
          throw new Error(`语料分条哈希与上游 source.json 不符（fail-closed）：${abs}`);
        }
        const rel = path.relative(subRoot, abs).split(path.sep).join('/');
        includedPaths.add(rel);
        /** @type {import('../lib/verify/types.ts').CorpusFileEntry} */
        const item = { file: rel, sha256: digest, lawId, text: buf.toString('utf8') };
        const art = articleFromName(rel);
        if (art !== undefined) item.article = art;
        files.push(item);
      }
      if (files.length === 0) continue;

      const key = lawId;
      entities.push({
        key,
        lawIds: [lawId],
        canonicalTitle: titleZh,
        titles: makeAliases(titleZh),
        edition: typeof meta.edition === 'string' ? meta.edition : undefined,
        effective: typeof meta.effective === 'string' ? meta.effective : undefined,
        // Optional explicit evidence only. A consolidated text does not establish present-day validity.
        currentEdition: meta.current_edition?.edition === meta.edition && meta.current_edition?.status === 'current'
          ? { edition: meta.edition, asOf: meta.current_edition.as_of, source: meta.current_edition.source } : undefined,
        pack: `corpus-packs/${key}.json`,
        files,
      });
    }
  }

  // 2. Official manifest + manifest.d documents (authoritative title_zh, sha256, dates).
  /** @type {import('./law-types.ts').CorpusSource[]} */
  const manifestItems = [];
  const mPath = path.join(subRoot, 'corpus', 'manifest.json');
  if (fs.existsSync(mPath)) {
    const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    if (Array.isArray(m.corpora)) manifestItems.push(...m.corpora);
  }
  const dDir = path.join(subRoot, 'corpus', 'manifest.d');
  if (fs.existsSync(dDir)) {
    for (const fn of fs.readdirSync(dDir).filter((f) => f.endsWith('.json')).sort()) {
      const obj = JSON.parse(fs.readFileSync(path.join(dDir, fn), 'utf8'));
      if (obj && typeof obj.local_file === 'string') manifestItems.push(obj);
    }
  }

  // A single statute may be published in several books. Join only via an exact upstream mirror path,
  // one national identity and a consistent effective date. Keep the book title as a lookup alias.
  const skeletonPath = path.join(subRoot, 'reports', 'national_300_skeleton_index.json');
  /** @type {import('./law-types.ts').Statute[]} */
  const statutes = fs.existsSync(skeletonPath) ? JSON.parse(fs.readFileSync(skeletonPath, 'utf8')).statutes : [];
  const multipart = new Set(manifestItems.filter(it => it.china_law_path && it.expected_start_article
    && manifestItems.some(other => other !== it && other.china_law_path === it.china_law_path && other.expected_start_article))
    .map(it => it.china_law_path));
  for (const it of manifestItems) {
    const lp = path.join(subRoot, it.local_file);
    if (!fs.existsSync(lp)) continue;
    const absFiles = fs.statSync(lp).isDirectory()
      ? walkMd(lp)
      : (lp.endsWith('.md') ? [lp] : []);
    if (absFiles.length === 0) continue;

    const files = [];
    for (const abs of absFiles) {
      const buf = fs.readFileSync(abs);
      const digest = sha256(buf);
      if (!fs.statSync(lp).isDirectory() && it.sha256 && it.sha256 !== digest) {
        throw new Error(`语料文件哈希与上游 manifest 不符（fail-closed）：${abs}`);
      }
      const rel = path.relative(subRoot, abs).split(path.sep).join('/');
      includedPaths.add(rel);
      /** @type {import('../lib/verify/types.ts').CorpusFileEntry} */
      const item = { file: rel, sha256: digest, text: buf.toString('utf8') };
      if (fs.statSync(lp).isDirectory()) {
        const art = articleFromName(rel);
        if (art !== undefined) item.article = art;
      }
      files.push(item);
    }

    const titleZh = it.title_zh || it.id;
    const key = `doc-${it.id}`;
    const linked = multipart.has(it.china_law_path) ? statutes.filter(s => s.mirror_path === it.china_law_path
      && s.effective_date && s.effective_date === it.effective_date && s.law_id && s.title_zh
      && titleZh.startsWith(s.title_zh + '（') && !entities.some(e => e.key === s.law_id)) : [];
    const parent = linked.length === 1 ? linked[0] : undefined;
    entities.push({
      key,
      lawIds: parent ? [parent.law_id, it.id] : [],
      canonicalTitle: parent?.title_zh ?? titleZh,
      titles: [...new Set([...makeAliases(titleZh), ...makeAliases(parent?.title_zh)])],
      edition: typeof it.amended_date === 'string' && it.amended_date ? it.amended_date : undefined,
      effective: typeof it.effective_date === 'string' ? it.effective_date : undefined,
      pack: `corpus-packs/${key}.json`,
      files,
    });
  }

  // Original editions and visibly separate upstream replays have distinct dates and digests.
  const history = path.join(subRoot, 'corpus', 'constitution-history');
  const sourcesPath = path.join(history, 'sources.json');
  if (fs.existsSync(sourcesPath)) {
    const historical = JSON.parse(fs.readFileSync(sourcesPath, 'utf8'));
    for (const item of historical) {
      if (item.kind !== 'consolidated_edition') continue;
      const matches = statutes.filter(s => s.law_id === item.law_id);
      const title = matches.length === 1 ? matches[0].title_zh : undefined;
      if (!title || !/^[\w-]+\.txt$/.test(item.file) || !/^\d{4}-\d{2}-\d{2}$/.test(item.edition)) {
        throw new Error('历史整合本元数据不完整（fail-closed）');
      }
      const bytes = fs.readFileSync(path.join(history, item.file));
      if (sha256(bytes) !== item.body_sha256) throw new Error('历史整合本正文哈希不符（fail-closed）');
      const rel = `corpus/constitution-history/${item.file}`;
      const key = `history-${item.law_id}-${item.edition}`;
      if (entities.some(e => e.key === key)) throw new Error('历史整合本重复（fail-closed）');
      includedPaths.add(rel);
      entities.push({
        key, lawIds: [item.law_id], canonicalTitle: title, titles: makeAliases(title),
        edition: item.edition, pack: `corpus-packs/${key}.json`,
        files: [{ file: rel, lawId: item.law_id, text: bytes.toString('utf8'), sha256: item.body_sha256 }],
      });
    }
    const statutesById = statutes.filter(s => s.law_id === historical[0]?.law_id);
    const title = statutesById.length === 1 ? statutesById[0].title_zh : '';
    for (const entity of buildConstitutionHistory(history, historical, title)) {
      if (entities.some(e => e.key === entity.key)) throw new Error('历史法源重复 ' + entity.key);
      for (const file of entity.files) includedPaths.add(file.file);
      entities.push(entity);
    }
  }

  // 3. Any remaining corpus .md files (excluding manifest.d documentation README) -> other-corpus pack.
  const allCorpusMd = walkMd(path.join(subRoot, 'corpus')).filter((abs) => {
    const rel = path.relative(path.join(subRoot, 'corpus'), abs).split(path.sep).join('/');
    return !rel.startsWith('manifest.d/');
  });
  const otherFiles = [];
  for (const abs of allCorpusMd) {
    const rel = path.relative(subRoot, abs).split(path.sep).join('/');
    if (includedPaths.has(rel)) continue;
    const buf = fs.readFileSync(abs);
    includedPaths.add(rel);
    /** @type {import('../lib/verify/types.ts').CorpusFileEntry} */
    const item = { file: rel, sha256: sha256(buf), text: buf.toString('utf8') };
    const art = articleFromName(rel);
    if (art !== undefined) item.article = art;
    otherFiles.push(item);
  }
  if (otherFiles.length > 0) {
    entities.push({
      key: 'other-corpus',
      lawIds: [],
      canonicalTitle: '其他规范文本',
      titles: [],
      pack: 'corpus-packs/other-corpus.json',
      files: otherFiles,
    });
  }

  // Verify complete coverage of all non-manifest README .md files in corpus/.
  const mdCount = [...includedPaths].filter(file => file.endsWith('.md')).length;
  if (mdCount !== allCorpusMd.length || allCorpusMd.some(abs =>
    !includedPaths.has(path.relative(subRoot, abs).split(path.sep).join('/')))) {
    throw new Error(`全语料覆盖不完整（fail-closed）：已收录 ${mdCount} / 总计 ${allCorpusMd.length}`);
  }

  const packDir = path.join(outDir, 'corpus-packs');
  fs.rmSync(packDir, { recursive: true, force: true });
  fs.mkdirSync(packDir, { recursive: true });

  entities.sort((a, b) => a.key.localeCompare(b.key));
  const laws = entities.map((e) => {
    const payload = { format: 'sizhi-corpus-pack', key: e.key, files: e.files };
    fs.writeFileSync(path.join(outDir, e.pack), JSON.stringify(payload), 'utf8');
    return {
      key: e.key,
      lawIds: e.lawIds,
      titles: e.titles,
      canonicalTitle: e.canonicalTitle,
      edition: e.edition,
      effective: e.effective,
      currentEdition: e.currentEdition,
      pack: e.pack,
      fileCount: e.files.length,
    };
  });

  /** @type {import('../lib/verify/citation.ts').CorpusRegistry} */
  const registry = {
    format: 'sizhi-corpus-registry',
    version: 1,
    upstreamCommit: cfg.commit,
    laws,
  };
  fs.writeFileSync(path.join(outDir, 'corpus-registry.json'), JSON.stringify(registry), 'utf8');
  console.log(`[corpus-packs] 全语料注册表完成：法律/规范实体 ${laws.length} 个，覆盖语料文件 ${includedPaths.size} 个，分包 ${laws.length} 个。`);
  return registry;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/upstream.json'), 'utf8'));
  const subRoot = path.resolve(root, cfg.submodulePath);
  const actual = (await import('node:child_process')).execFileSync('git', ['-C', subRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (actual !== cfg.commit) throw new Error(`submodule commit 不一致：${actual} != ${cfg.commit}`);
  buildCorpusRegistry(subRoot, cfg, path.join(root, 'public/model-data'));
}
