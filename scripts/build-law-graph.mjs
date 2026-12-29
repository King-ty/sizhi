// Build-time law graph pack generator: deterministic law-article nodes and 4 edge families packed into
// 64-bucket compact binary shards (model out-links + article info, codec v3) with SHA-256 manifest.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { encodeArticleBucket, encodeModelBucket, hashBucketKey } from '../lib/graph/codec.ts';
import { chineseNumeralToInt, normWs } from '../lib/search/normalize.ts';
import { resolveLawTitleForModel } from './law-source-titles.mjs';

/** @typedef {import('./law-types.ts').GraphNode} GraphNode */
/** @typedef {import('../lib/graph/types.ts').ModelOutLink} ModelOutLink */
/** @typedef {import('../lib/graph/types.ts').CiteRef} CiteRef */

const BUCKET_COUNT = 64;
const ROLES = new Set(['relatedProvision', 'companionNorm', 'authoritativeInterpretation', 'historicalText']);

/** @param {Uint8Array} buf */
function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * @param {string} numPart
 * @param {string | undefined} suffixPart
 */
function parseArticleNumberToken(numPart, suffixPart) {
  const v = chineseNumeralToInt(numPart);
  if (v === null) return '';
  const base = String(v);
  if (!suffixPart) return base;
  const sv = chineseNumeralToInt(suffixPart);
  return sv !== null ? `${base}_${sv}` : base;
}

/** @param {unknown} v */
export function normArtNum(v) {
  const raw = String(v ?? '').replace(/^第/, '').replace(/条$/, '').trim();
  if (!raw) return '';
  const ins = /^(\d+)_(\d+)$/.exec(raw);
  if (ins) return `${Number(ins[1])}_${Number(ins[2])}`;
  const m = /^([零一二三四五六七八九十百千万两0-9]+)(?:之([一二三四五六七八九十百]+))?$/.exec(raw);
  if (m) return parseArticleNumberToken(m[1], m[2]);
  return raw;
}

/** @param {number} n */
function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * @param {CiteRef} a
 * @param {CiteRef} b
 */
function compareCiteRef(a, b) {
  return a.articleKey.localeCompare(b.articleKey, 'en') || a.article.localeCompare(b.article, 'en') || String(a.srcArticle || '').localeCompare(String(b.srcArticle || ''), 'en');
}

/** @param {import('./law-types.ts').GraphInput} options */
export function buildLawGraphPacks({ publicDir, subRoot, upstreamCommit, models, corpusRegistry, registries, overrideTitles = {} }) {
  const t0 = Date.now();
  /** @type {Map<string, GraphNode>} */
  const nodeByFile = new Map();
  /** @type {Map<string, GraphNode[]>} */
  const byNatDir = new Map();
  /** @type {Map<string, Map<string, Set<string>>>} */
  const byPackAndArt = new Map();
  /** @type {Map<string, {canonicalTitle:string,titles:string[]}>} */
  const packTitleMap = new Map();

  for (const law of corpusRegistry.laws || []) {
    const packPath = path.join(publicDir, 'model-data', law.pack);
    if (!fs.existsSync(packPath)) throw new Error(`图构建缺少语料分包：${packPath}`);
    /** @type {import('../lib/verify/citation.ts').CorpusPack} */
    const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
    packTitleMap.set(law.key, { canonicalTitle: law.canonicalTitle, titles: law.titles || [] });
    for (const f of pack.files || []) {
      if (nodeByFile.has(f.file)) continue;
      const text = String(f.text || '');
      const firstLine = (text.split('\n')[0] || '').replace(/^#\s*/, '').trim();
      const em = /版本日期：([0-9-]+)/.exec(text.slice(0, 600));
      const fileEdition = em ? em[1] : (law.edition || '');
      const am = /第0*(\d+)条(?:之([一二三四五六七八九十百]+))?/.exec(path.basename(f.file));
      const artNum = am ? parseArticleNumberToken(am[1], am[2]) : '';
      /** @type {Set<string>} */
      const numsSet = new Set();
      const articlePositions = [];
      if (artNum) {
        numsSet.add(artNum);
        articlePositions.push({ art: artNum, index: 0 });
      } else {
        const re = /(?:^|\n)\s*第([零一二三四五六七八九十百千万两0-9]+)条(?:之([一二三四五六七八九十百]+))?/g;
        let m;
        while ((m = re.exec(text)) !== null) {
          const key = parseArticleNumberToken(m[1], m[2]);
          if (key) {
            numsSet.add(key);
            articlePositions.push({ art: key, index: m.index });
          }
        }
        articlePositions.sort((a, b) => a.index - b.index);
      }
      let nodeLawTitle = law.canonicalTitle;
      if (nodeLawTitle === '其他规范文本' && /[\u3400-\u9fff]/.test(firstLine) && firstLine.length <= 40) {
        nodeLawTitle = /_\d{4}\.md$/.test(f.file) ? `${firstLine}（历史版）` : firstLine;
      }
      /** @type {GraphNode} */
      const node = {
        file: f.file,
        packKey: law.key,
        lawTitle: nodeLawTitle,
        titles: law.titles || [],
        lawIds: law.lawIds || [],
        heading: firstLine,
        artNum,
        numsSet,
        articlePositions,
        normText: normWs(text),
        rawText: text,
        edition: fileEdition,
        mainModelIds: new Set(),
        citesOutInternal: new Map(),
        citedByInternal: new Map(),
      };
      nodeByFile.set(f.file, node);
      const nm = /^corpus\/national\/([^/]+)\//.exec(f.file);
      if (nm) {
        const nodes = byNatDir.get(nm[1]) ?? [];
        nodes.push(node);
        byNatDir.set(nm[1], nodes);
      }
      const pm = byPackAndArt.get(law.key) ?? new Map();
      byPackAndArt.set(law.key, pm);
      for (const a of numsSet) {
        pm.set(a, (pm.get(a) ?? new Set()).add(f.file));
      }
    }
  }

  /**
   * @param {GraphNode} node
   * @param {number} pos
   */
  const sourceArticleAt = (node, pos) => {
    const list = node.articlePositions || [];
    if (list.length === 0) return node.artNum || '';
    let lo = 0, hi = list.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].index <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return list[ans]?.art || node.artNum || '';
  };

  /** @type {Map<string, GraphNode[]>} */
  const filesForCorpusKeyCache = new Map();
  /** @param {string} ck */
  const filesForCorpusKey = (ck) => {
    const hit = filesForCorpusKeyCache.get(ck);
    if (hit) return hit;
    /** @type {Map<string, GraphNode>} */
    const out = new Map();
    for (const n of nodeByFile.values()) {
      if (n.file.startsWith(`corpus/${ck}/`)) out.set(n.file, n);
    }
    const exact = nodeByFile.get(`corpus/${ck}.md`);
    if (exact) out.set(exact.file, exact);
    const arr = [...out.values()];
    filesForCorpusKeyCache.set(ck, arr);
    return arr;
  };

  /** @type {import('./law-types.ts').CitationIndex} */
  const ci = JSON.parse(fs.readFileSync(path.join(subRoot, 'reports/citation_index.json'), 'utf8'));
  /** @type {{statutes:Array<{short_title?:string,title_zh?:string}>}} */
  const skeletonIndex = JSON.parse(fs.readFileSync(path.join(subRoot, 'reports/national_300_skeleton_index.json'), 'utf8'));

  // Bare law short titles / aliases (without 《》) for deterministic inline citations like 「民法典第五百三十八条」
  /** @type {Map<string,Set<string>>} */
  const bareNameCandidateFiles = new Map();
  {
    /** @type {Set<string>} */
    const nameSet = new Set();
    for (const law of corpusRegistry.laws || []) {
      for (const t of [law.canonicalTitle, ...(law.titles || [])]) {
        if (!t) continue;
        const clean = String(t).replace(/[《》]/g, '').trim();
        nameSet.add(clean);
        nameSet.add(clean.replace(/^中华人民共和国/, ''));
      }
    }
    for (const s of skeletonIndex.statutes || []) {
      if (s.short_title) nameSet.add(String(s.short_title).trim());
      if (s.title_zh) nameSet.add(String(s.title_zh).trim());
    }
    for (const c of Object.values(ci.corpora || {})) {
      if (c && c.title_zh) nameSet.add(String(c.title_zh).replace(/[《》]/g, '').trim());
    }
    for (const rawName of nameSet) {
      const clean = rawName.trim();
      if (clean.length < 2) continue;
      const stripped = clean.replace(/^中华人民共和国/, '');
      /** @type {Set<string>} */
      const files = new Set();
      for (const n of nodeByFile.values()) {
        const ht = n.heading.replace(/^中华人民共和国/, '');
        const lt = n.lawTitle.replace(/^中华人民共和国/, '');
        if (ht === clean || ht === stripped || ht.startsWith(stripped + '（') || lt === stripped || lt.startsWith(stripped + '（')) files.add(n.file);
      }
      if (files.size > 0) bareNameCandidateFiles.set(clean, files);
    }
  }
  const bareSortedNames = [...bareNameCandidateFiles.keys()].sort((a, b) => b.length - a.length);
  /** @param {string} s */
  const bareEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bareAlt = bareSortedNames.map(bareEsc).join('|');
  const bareCiteRe = new RegExp(`(?:《(${bareAlt})》|(${bareAlt}))第([零一二三四五六七八九十百千万两0-9]+)条(?:之([一二三四五六七八九十百]+))?`, 'g');
  /** @type {Map<string, string>} */
  const bareStrippedToKey = new Map();
  for (const k of bareSortedNames) {
    const sk = k.replace(/^中华人民共和国/, '');
    if (!bareStrippedToKey.has(sk)) bareStrippedToKey.set(sk, k);
  }
  /**
   * @param {string} rawName
   * @param {string} tArt
   */
  const findBareTargetPool = (rawName, tArt) => {
    const key = bareNameCandidateFiles.has(rawName) ? rawName : bareStrippedToKey.get(rawName.replace(/^中华人民共和国/, ''));
    if (!key) return [];
    const files = bareNameCandidateFiles.get(key) ?? [];
    const out = [];
    for (const f of files) {
      const n = nodeByFile.get(f);
      if (n && n.numsSet.has(tArt)) out.push(n.file);
    }
    return out;
  };

  /** @type {Map<string, GraphNode[]>} */
  const scopeCache = new Map();
  /** @param {string} lawId */
  const scopeForLawId = (lawId) => {
    const cached = scopeCache.get(lawId);
    if (cached) return cached;
    /** @type {Map<string, GraphNode>} */
    const out = new Map();
    /** @param {GraphNode[] | undefined} arr */
    const addAll = (arr) => { for (const n of arr || []) out.set(n.file, n); };
    addAll(byNatDir.get(lawId));
    addAll(filesForCorpusKey(lawId));
    for (const [cid, nid] of registries.corpusIdToNationalLawId.entries()) {
      if (nid === lawId) { addAll(byNatDir.get(cid)); addAll(filesForCorpusKey(cid)); }
    }
    const nid2 = registries.corpusIdToNationalLawId.get(lawId);
    if (nid2) { addAll(byNatDir.get(nid2)); addAll(filesForCorpusKey(nid2)); }
    for (const [ck, cv] of Object.entries(ci.corpora || {})) {
      if (String(cv.law_id || '') === String(lawId)) addAll(filesForCorpusKey(ck));
    }
    const arr = [...out.values()];
    scopeCache.set(lawId, arr);
    return arr;
  };

  /** @type {Map<string, GraphNode[]>} */
  const titleScopeMap = new Map();
  {
    /**
     * @param {string} t
     * @param {GraphNode} n
     */
    const addToTitle = (t, n) => {
      if (!t) return;
      const nodes = titleScopeMap.get(t) ?? [];
      nodes.push(n);
      titleScopeMap.set(t, nodes);
    };
    for (const n of nodeByFile.values()) {
      addToTitle(n.heading, n);
      addToTitle(n.lawTitle, n);
      for (const t of n.titles) addToTitle(t, n);
    }
  }
  /** @param {string | undefined} title */
  const titleScopeFor = (title) => {
    if (!title) return [];
    const arr = titleScopeMap.get(title) || [];
    return [...new Map(arr.map((n) => [n.file, n])).values()];
  };

  /** @type {Map<string, string>} */
  const titleToUniquePackKeys = new Map();
  {
    /** @type {Map<string, Set<string>>} */
    const counts = new Map();
    for (const [pk, info] of packTitleMap) {
      const names = new Set([info.canonicalTitle, ...(info.titles || [])]);
      for (const name of names) {
        if (!name) continue;
        counts.set(name, (counts.get(name) ?? new Set()).add(pk));
      }
    }
    for (const [name, set] of counts) {
      if (set.size === 1) titleToUniquePackKeys.set(name, [...set][0]);
    }
  }

  /**
   * @param {GraphNode[]} scopeNodes
   * @param {string} articleNum
   * @param {string | undefined} quote
   * @param {string | undefined} edition
   */
  function pickNode(scopeNodes, articleNum, quote, edition) {
    if (!scopeNodes.length) return null;
    let cands = [...new Map(scopeNodes.map((n) => [n.file, n])).values()];
    if (articleNum && articleNum !== '0') cands = cands.filter((n) => n.numsSet.has(String(articleNum)));
    if (!cands.length) return null;
    const nq = normWs(quote || '');
    if (nq.length >= 8) {
      const withQ = cands.filter((n) => n.normText.includes(nq));
      if (withQ.length > 0) cands = withQ;
    }
    const perArt = cands.filter((n) => n.artNum);
    if (perArt.length === 1) return perArt[0];
    if (cands.length === 1) return cands[0];
    if (edition) {
      const byEd = cands.filter((n) => n.edition === edition);
      if (byEd.length === 1) return byEd[0];
      if (byEd.length > 1) cands = byEd;
    }
    const nonHist = cands.filter((n) => !/_\d{4}\.md$/.test(n.file));
    if (nonHist.length === 1) return nonHist[0];
    return null;
  }

  /** @type {Map<string, string>} */
  const titleForSupporting = new Map();
  /** @param {import('./law-types.ts').SupportingSource} s */
  const resolvedTitleOf = (s) => {
    if (s.lawOfficialTitle && typeof s.lawOfficialTitle === 'string' && s.lawOfficialTitle.trim()) return s.lawOfficialTitle.trim();
    const key = String(s.lawId || '');
    const cached = titleForSupporting.get(key);
    if (cached !== undefined) return cached;
    const r = resolveLawTitleForModel({ lawId: key, lawOfficialTitle: '', lawRegKind: s.lawRegKind || 'registered' }, registries, overrideTitles);
    const t = 'lawTitle' in r ? r.lawTitle : '';
    titleForSupporting.set(key, t);
    return t;
  };

  /** @type {Map<string, ModelOutLink[]>} */
  const modelOutLinks = new Map();
  let mainLinkedModels = 0;
  let supportingTotalRaw = 0;
  let supportingMappedRaw = 0;
  let supportingMultiRoleMergedLinks = 0;

  for (const m of models || []) {
    if (!m || !m.id) continue;
    /** @type {ModelOutLink[]} */
    const links = [];
    const mArt = normArtNum(m.article);
    let mainNode = null;
    if (m.quoteSourceFile && nodeByFile.has(m.quoteSourceFile)) {
      mainNode = nodeByFile.get(m.quoteSourceFile);
    } else {
      const scope = scopeForLawId(m.lawId);
      mainNode = pickNode(scope, mArt, m.quote, m.edition) || pickNode(titleScopeFor(m.lawTitle), mArt, m.quote, m.edition);
    }
    if (mainNode) {
      mainLinkedModels += 1;
      mainNode.mainModelIds.add(m.id);
      links.push({
        edgeKind: 'model-main',
        targetArticleKey: mainNode.file,
        targetLawTitle: mainNode.lawTitle,
        targetArticle: mArt || mainNode.artNum || '',
        role: 'none',
        roles: ['none'],
        evidence: '',
      });
    }

    /** @type {Map<string, number>} */
    const seenTargetKey = new Map();
    /** @param {ModelOutLink} link */
    const pushDedup = (link) => {
      const k = `${link.targetArticleKey}::${link.targetArticle || ''}`;
      const prev = seenTargetKey.get(k);
      if (prev !== undefined) {
        if (link.edgeKind === 'model-supporting' && links[prev].edgeKind !== 'model-supporting') {
          links[prev] = link;
          return;
        }
        if (link.edgeKind === 'model-supporting' && links[prev].edgeKind === 'model-supporting') {
          const prevL = links[prev];
          const merged = [...new Set([...(prevL.roles || [prevL.role]), ...(link.roles || [link.role])].filter((r) => ROLES.has(r)))];
          /** @type {import('../lib/graph/types.ts').SupportRoleName[]} */
          const finalRoles = merged.length > 0 ? merged : ['none'];
          if (finalRoles.length > 1 && (prevL.roles || []).length < finalRoles.length) supportingMultiRoleMergedLinks += 1;
          prevL.roles = finalRoles;
          prevL.role = finalRoles[0];
          if (!prevL.evidence && link.evidence) prevL.evidence = link.evidence;
        }
        return;
      }
      seenTargetKey.set(k, links.length);
      links.push(link);
    };

    for (const s of Array.isArray(m.supporting) ? m.supporting : []) {
      supportingTotalRaw += 1;
      const sArt = normArtNum(s.article);
      const title = resolvedTitleOf(s);
      const found = pickNode(scopeForLawId(s.lawId), sArt, s.quote, s.edition) || pickNode(titleScopeFor(title), sArt, s.quote, s.edition);
      let targetArticleKey;
      let targetLawTitle;
      let targetArticle = sArt;
      if (found) {
        supportingMappedRaw += 1;
        targetArticleKey = found.file;
        targetLawTitle = found.lawTitle || title || '外部法源';
        if (!targetArticle) targetArticle = found.artNum || '';
      } else {
        targetArticleKey = `external:${s.lawId || 'unknown'}#${s.article ?? ''}`;
        targetLawTitle = title || '外部法源';
      }
      const role = ROLES.has(s.role) ? s.role : 'none';
      const ev = String(s.scopeNote || s.quote || '').slice(0, 100);
      pushDedup({
        edgeKind: 'model-supporting',
        targetArticleKey,
        targetLawTitle,
        targetArticle,
        role,
        roles: [role],
        evidence: ev,
      });
    }

    const scopeNote = String(m.scopeNote || '');
    if (scopeNote) {
      const re = /第([零一二三四五六七八九十百千万两0-9]+)条(?:之([一二三四五六七八九十百]+))?/g;
      const seenArts = new Set();
      let match;
      while ((match = re.exec(scopeNote)) !== null) {
        const tArt = parseArticleNumberToken(match[1], match[2]);
        if (!tArt) continue;
        if (tArt === (mArt || '__self__')) continue;
        if (seenArts.has(tArt)) continue;
        seenArts.add(tArt);
        const mainPackKey = mainNode?.packKey;
        let candidates = mainPackKey ? [...(byPackAndArt.get(mainPackKey)?.get(tArt) || new Set())] : [];
        if (candidates.length === 0 && m.lawId) {
          candidates = scopeForLawId(m.lawId).filter((n) => n.numsSet.has(tArt)).map((n) => n.file);
        }
        const uniqueTargets = [...new Set(candidates)].filter((f) => f && (!mainNode || f !== mainNode.file));
        for (const tf of uniqueTargets) {
          const tn = nodeByFile.get(tf);
          if (!tn) continue;
          const idx = match.index;
          const snippet = scopeNote.slice(Math.max(0, idx - 20), Math.min(scopeNote.length, idx + match[0].length + 40)).replace(/\s+/g, ' ');
          pushDedup({
            edgeKind: 'scope-note-mention',
            targetArticleKey: tn.file,
            targetLawTitle: tn.lawTitle,
            targetArticle: tArt,
            role: 'none',
            roles: ['none'],
            evidence: snippet,
          });
        }
      }
    }

    modelOutLinks.set(m.id, links);
  }

  /**
   * @param {GraphNode} srcNode
   * @param {string} targetFile
   * @param {string} targetArt
   * @param {string} srcArt
   */
  const addCitation = (srcNode, targetFile, targetArt, srcArt) => {
    if (!srcNode || !targetFile || !nodeByFile.has(targetFile)) return false;
    const sa = srcArt || srcNode.artNum || '';
    const ta = targetArt || '';
    if (srcNode.file === targetFile && sa === ta) return false;
    const key = `${sa}::${targetFile}::${ta}`;
    if (srcNode.citesOutInternal.has(key)) return false;
    srcNode.citesOutInternal.set(key, { articleKey: targetFile, article: ta, srcArticle: sa });
    return true;
  };

  // Article-to-article citation edges from citation_index.json incoming (resolved only).
  // Target key format is "<art>:<paragraph>" (e.g. "36:1" = 第36条第1款): split before numeric conversion.
  let ciCitesAdded = 0;
  /** @type {Map<string, {node:GraphNode,art:string,para:string} | null>} */
  const ciTargetCache = new Map();
  /**
   * @param {string} corpusKey
   * @param {string} artKey
   */
  const resolveCiTarget = (corpusKey, artKey) => {
    const ck = `${corpusKey}#${artKey}`;
    if (ciTargetCache.has(ck)) return ciTargetCache.get(ck);
    const parts = String(artKey).split(':');
    const artNum = normArtNum(parts[0]);
    const para = parts[1] || '';
    let res = null;
    if (artNum) {
      const pool = filesForCorpusKey(corpusKey).filter((n) => n.numsSet.has(artNum));
      const perArt = pool.filter((n) => n.artNum === artNum);
      if (perArt.length === 1) res = { node: perArt[0], art: artNum, para };
      else if (perArt.length === 0 && pool.length === 1) res = { node: pool[0], art: artNum, para };
    }
    ciTargetCache.set(ck, res);
    return res;
  };

  for (const [corpusKey, byArt] of Object.entries(ci.incoming || {})) {
    for (const [artKey, items] of Object.entries(byArt || {})) {
      if (!Array.isArray(items)) continue;
      const target = resolveCiTarget(corpusKey, artKey);
      if (!target) continue;
      /** @type {Map<string, string>} */
      const sourceCoords = new Map();
      for (const it of items) {
        if (it && it.status === 'resolved' && it.source && typeof it.source.file === 'string') {
          const sa = normArtNum(it.source.article ?? '');
          const sf = it.source.file;
          if (!sourceCoords.has(sf)) sourceCoords.set(sf, sa);
        }
      }
      for (const [sf, saRaw] of sourceCoords) {
        const srcNode = nodeByFile.get(sf);
        if (!srcNode) continue;
        const sa = saRaw || srcNode.artNum || '';
        if (addCitation(srcNode, target.node.file, target.art, sa)) ciCitesAdded += 1;
      }
    }
  }

  // Deterministic text supplements: 本法第X条, 《书名》第X条, and official bare law aliases 第X条 (article-level source + unique file target)
  let textCitesAdded = 0;
  let bareNameCitesAdded = 0;
  for (const node of nodeByFile.values()) {
    const rawText = node.rawText;
    const localRe = /本法第([零一二三四五六七八九十百千万两0-9]+)条(?:之([一二三四五六七八九十百]+))?/g;
    let lm;
    while ((lm = localRe.exec(rawText)) !== null) {
      const tArt = parseArticleNumberToken(lm[1], lm[2]);
      if (!tArt) continue;
      const files = [...(byPackAndArt.get(node.packKey)?.get(tArt) || new Set())];
      if (files.length === 1) {
        const srcArt = sourceArticleAt(node, lm.index);
        if (addCitation(node, files[0], tArt, srcArt)) textCitesAdded += 1;
      }
    }
    const bookRe = /《([^《》]{2,60})》第([零一二三四五六七八九十百千万两0-9]+)条(?:之([一二三四五六七八九十百]+))?/g;
    let bm;
    while ((bm = bookRe.exec(rawText)) !== null) {
      const pk = titleToUniquePackKeys.get(bm[1]);
      const tArt = parseArticleNumberToken(bm[2], bm[3]);
      if (!pk || !tArt) continue;
      const files = [...(byPackAndArt.get(pk)?.get(tArt) || new Set())];
      if (files.length === 1) {
        const srcArt = sourceArticleAt(node, bm.index);
        if (addCitation(node, files[0], tArt, srcArt)) textCitesAdded += 1;
      }
    }

    bareCiteRe.lastIndex = 0;
    let cm;
    while ((cm = bareCiteRe.exec(rawText)) !== null) {
      const rawName = cm[1] || cm[2];
      if (!rawName) continue;
      const tArt = parseArticleNumberToken(cm[3], cm[4]);
      if (!tArt) continue;
      const pool = findBareTargetPool(rawName, tArt);
      if (pool.length !== 1) continue;
      const srcArt = sourceArticleAt(node, cm.index);
      if (addCitation(node, pool[0], tArt, srcArt)) {
        textCitesAdded += 1;
        bareNameCitesAdded += 1;
      }
    }
  }

  let articleCitesEdgeCount = 0;
  let articleCitesCrossLawEdgeCount = 0;
  for (const node of nodeByFile.values()) {
    for (const c of node.citesOutInternal.values()) {
      const dn = nodeByFile.get(c.articleKey);
      if (!dn) continue;
      dn.citedByInternal.set(JSON.stringify([node.file, c.srcArticle, c.article]), { articleKey: node.file, article: c.srcArticle, srcArticle: c.article });
      articleCitesEdgeCount += 1;
      if (dn.lawTitle !== node.lawTitle) articleCitesCrossLawEdgeCount += 1;
    }
  }

  // Pack into 64 model buckets and 64 article buckets
  const graphDir = path.join(publicDir, 'model-data', 'graph-packs');
  fs.rmSync(graphDir, { recursive: true, force: true });
  fs.mkdirSync(graphDir, { recursive: true });

  /** @type {import('../lib/graph/codec.ts').ModelBucketEntry[][]} */
  const modelBucketMap = Array.from({ length: BUCKET_COUNT }, () => []);
  for (const [modelId, links] of modelOutLinks) {
    if (!links.length) continue;
    modelBucketMap[hashBucketKey(modelId, BUCKET_COUNT)].push({ modelId, links });
  }
  /** @type {import('../lib/graph/codec.ts').ArticleBucketItem[][]} */
  const articleBucketMap = Array.from({ length: BUCKET_COUNT }, () => []);
  // Complete all reverse edges before freezing either direction for the codec.
  for (const n of nodeByFile.values()) {
    articleBucketMap[hashBucketKey(n.file, BUCKET_COUNT)].push({
      articleKey: n.file,
      lawTitle: n.lawTitle,
      article: n.artNum || '',
      mainModelIds: [...n.mainModelIds],
      citesOut: [...n.citesOutInternal.values()].sort(compareCiteRef),
      citedBy: [...n.citedByInternal.values()].sort(compareCiteRef),
    });
  }

  /** @type {import('../lib/graph/law-graph.ts').GraphPackManifest['modelBuckets']} */
  const modelBuckets = {};
  /** @type {import('../lib/graph/law-graph.ts').GraphPackManifest['articleBuckets']} */
  const articleBuckets = {};
  let totalBinBytes = 0;
  let supportingMappedLinks = 0;
  let supportingExternalLinks = 0;
  let modelMainLinks = 0;
  let scopeNoteLinks = 0;
  for (const mLinks of modelBucketMap) {
    for (const e of mLinks) {
      for (const l of e.links) {
        if (l.edgeKind === 'model-main') modelMainLinks += 1;
        else if (l.edgeKind === 'model-supporting') {
          if (l.targetArticleKey.startsWith('external:')) supportingExternalLinks += 1;
          else supportingMappedLinks += 1;
        } else if (l.edgeKind === 'scope-note-mention') scopeNoteLinks += 1;
      }
    }
  }

  for (let i = 0; i < BUCKET_COUNT; i++) {
    const mName = `model-b${pad2(i)}.bin`;
    const mBuf = Buffer.from(encodeModelBucket(modelBucketMap[i]));
    fs.writeFileSync(path.join(graphDir, mName), mBuf);
    modelBuckets[String(i)] = { file: `graph-packs/${mName}`, sha256: sha256Hex(mBuf), bytes: mBuf.length };
    totalBinBytes += mBuf.length;

    const aName = `article-b${pad2(i)}.bin`;
    const aBuf = Buffer.from(encodeArticleBucket(articleBucketMap[i]));
    fs.writeFileSync(path.join(graphDir, aName), aBuf);
    articleBuckets[String(i)] = { file: `graph-packs/${aName}`, sha256: sha256Hex(aBuf), bytes: aBuf.length };
    totalBinBytes += aBuf.length;
  }

  const supportingNonEmptyModels = (models || []).filter((m) => Array.isArray(m.supporting) && m.supporting.length > 0).length;
  const stats = {
    articleNodeCount: nodeByFile.size,
    modelCount: (models || []).length,
    mainLinkedModels,
    unlinkedMainModels: (models || []).length - mainLinkedModels,
    modelMainLinks,
    supportingNonEmptyModels,
    supportingTotalRaw,
    supportingMappedRaw,
    supportingMappedLinks,
    supportingExternalLinks,
    supportingMultiRoleMergedLinks,
    scopeNoteMentionLinks: scopeNoteLinks,
    articleCitesEdgeCount,
    articleCitesCrossLawEdgeCount,
    ciCitesAdded,
    textCitesAdded,
    bareNameCitesAdded,
    totalGraphBinBytes: totalBinBytes,
  };

  const index = {
    format: 'sizhi-law-graph-packs',
    version: 1,
    codecVersion: 3,
    upstreamCommit,
    bucketCount: BUCKET_COUNT,
    modelBuckets,
    articleBuckets,
    stats,
  };
  fs.writeFileSync(path.join(publicDir, 'model-data', 'graph-pack-index.json'), JSON.stringify(index) + '\n', 'utf8');
  console.log(`[law-graph] 图分包完成（${Date.now() - t0}ms，codec v3）：法条节点 ${stats.articleNodeCount}，主法条连接模型 ${mainLinkedModels}/${stats.modelCount}，supporting 映射 ${supportingMappedLinks} 边 / 外部 ${supportingExternalLinks} 边（supporting 非空模型 ${supportingNonEmptyModels}，多角色合并边 ${supportingMultiRoleMergedLinks}），说明提及 ${scopeNoteLinks}，条文引用边 ${articleCitesEdgeCount}（其中跨法律 ${articleCitesCrossLawEdgeCount}，来自 ci ${ciCitesAdded} + 正文补充 ${textCitesAdded}），二进制分片合计 ${(totalBinBytes / 1024 / 1024).toFixed(2)} MB。`);
  return index;
}
