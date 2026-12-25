#!/usr/bin/env node
// Build full-corpus per-law packs + lightweight registry for verbatim citation verification.
// Verifies hashes fail-closed against upstream files_sha256 / manifest sha256 where published.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeAliases(title) {
  const base = String(title || '').replace(/[《》<>「」\s\u3000]/g, '').trim();
  const out = new Set();
  if (!base) return [];
  out.add(base);
  if (base.startsWith('中华人民共和国') && base.length > 7) out.add(base.slice(7));
  return [...out];
}

function articleFromName(filePath) {
  const m = /第0*(\d+)条/.exec(path.basename(filePath));
  return m ? String(Number(m[1])) : undefined;
}

function walkMd(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkMd(p));
    else if (ent.isFile() && ent.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

export function buildCorpusRegistry(subRoot, cfg, outDir) {
  const entities = [];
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
        pack: `corpus-packs/${key}.json`,
        files,
      });
    }
  }

  // 2. Official manifest + manifest.d documents (authoritative title_zh, sha256, dates).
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
      const item = { file: rel, sha256: digest, text: buf.toString('utf8') };
      if (fs.statSync(lp).isDirectory()) {
        const art = articleFromName(rel);
        if (art !== undefined) item.article = art;
      }
      files.push(item);
    }

    const titleZh = it.title_zh || it.id;
    const key = `doc-${it.id}`;
    entities.push({
      key,
      lawIds: [],
      canonicalTitle: titleZh,
      titles: makeAliases(titleZh),
      edition: typeof it.amended_date === 'string' && it.amended_date ? it.amended_date : undefined,
      effective: typeof it.effective_date === 'string' ? it.effective_date : undefined,
      pack: `corpus-packs/${key}.json`,
      files,
    });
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
  if (includedPaths.size !== allCorpusMd.length) {
    throw new Error(`全语料覆盖不完整（fail-closed）：已收录 ${includedPaths.size} / 总计 ${allCorpusMd.length}`);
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
      pack: e.pack,
      fileCount: e.files.length,
    };
  });

  const registry = {
    format: 'sizhi-corpus-registry',
    version: 1,
    upstreamCommit: cfg.commit,
    laws,
  };
  fs.writeFileSync(path.join(outDir, 'corpus-registry.json'), JSON.stringify(registry), 'utf8');
  console.log(`[corpus-packs] 全语料注册表完成：法律/规范实体 ${laws.length} 个，覆盖语料 .md 文件 ${includedPaths.size} 个，分包 ${laws.length} 个。`);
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
