// Build-time law graph pack generator: deterministic law-article nodes and 4 edge families packed into
// 64-bucket compact binary shards (model out-links + article info) with SHA-256 manifest.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { encodeArticleBucket, encodeModelBucket, hashBucketKey } from '../lib/graph/codec.ts';
import { chineseNumeralToInt, normWs } from '../lib/search/normalize.ts';
import { resolveLawTitleForModel } from './law-source-titles.mjs';

const BUCKET_COUNT = 64;
const ROLES = new Set(['relatedProvision', 'companionNorm', 'authoritativeInterpretation', 'historicalText']);

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function normArtNum(v) {
  const s = String(v ?? '').replace(/^第|条$/g, '').trim();
  if (!s) return '';
  if (/^\d+$/.test(s)) return String(Number(s));
  const n = chineseNumeralToInt(s);
  return n !== null ? String(n) : s;
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

export function buildLawGraphPacks({ publicDir, subRoot, upstreamCommit, models, corpusRegistry, registries, overrideTitles = {} }) {
  const t0 = Date.now();
  const nodeByFile = new Map();
  const byNatDir = new Map();
  const byArtNum = new Map();
  const byPackAndArt = new Map();
  const packTitleMap = new Map();

  for (const law of corpusRegistry.laws || []) {
    const packPath = path.join(publicDir, 'model-data', law.pack);
    if (!fs.existsSync(packPath)) throw new Error(`图构建缺少语料分包：${packPath}`);
    const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
    packTitleMap.set(law.key, { canonicalTitle: law.canonicalTitle, titles: law.titles || [] });
    for (const f of pack.files || []) {
      if (nodeByFile.has(f.file)) continue;
      const text = String(f.text || '');
      const firstLine = (text.split('\n')[0] || '').replace(/^#\s*/, '').trim();
      const em = /版本日期：([0-9-]+)/.exec(text.slice(0, 600));
      const fileEdition = em ? em[1] : (law.edition || '');
      const am = /第0*(\d+)条/.exec(path.basename(f.file));
      const artNum = am ? String(Number(am[1])) : '';
      const numsSet = new Set();
      if (artNum) numsSet.add(artNum);
      else {
        const re = /(?:^|\n)\s*第([零一二三四五六七八九十百千万两0-9]+)条/g;
        let m;
        while ((m = re.exec(text)) !== null) {
          const v = chineseNumeralToInt(m[1]);
          if (v !== null) numsSet.add(String(v));
        }
      }
      const node = {
        file: f.file,
        packKey: law.key,
        lawTitle: law.canonicalTitle,
        titles: law.titles || [],
        lawIds: law.lawIds || [],
        heading: firstLine,
        artNum,
        numsSet,
        normText: normWs(text),
        rawText: text,
        edition: fileEdition,
        mainModelIds: new Set(),
        citesOutSet: new Set(),
        citedBySet: new Set(),
      };
      nodeByFile.set(f.file, node);
      const nm = /^corpus\/national\/([^/]+)\//.exec(f.file);
      if (nm) {
        if (!byNatDir.has(nm[1])) byNatDir.set(nm[1], []);
        byNatDir.get(nm[1]).push(node);
      }
      if (artNum) {
        if (!byArtNum.has(artNum)) byArtNum.set(artNum, []);
        byArtNum.get(artNum).push(node);
        if (!byPackAndArt.has(law.key)) byPackAndArt.set(law.key, new Map());
        const pm = byPackAndArt.get(law.key);
        if (!pm.has(artNum)) pm.set(artNum, []);
        pm.get(artNum).push(f.file);
      }
    }
  }

  const filesForCorpusKeyCache = new Map();
  const filesForCorpusKey = (ck) => {
    const hit = filesForCorpusKeyCache.get(ck);
    if (hit) return hit;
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

  const ci = JSON.parse(fs.readFileSync(path.join(subRoot, 'reports/citation_index.json'), 'utf8'));

  const scopeCache = new Map();
  const scopeForLawId = (lawId) => {
    if (scopeCache.has(lawId)) return scopeCache.get(lawId);
    const out = new Map();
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

  const titleScopeMap = new Map();
  {
    const addToTitle = (t, n) => {
      if (!t) return;
      if (!titleScopeMap.has(t)) titleScopeMap.set(t, []);
      titleScopeMap.get(t).push(n);
    };
    for (const n of nodeByFile.values()) {
      addToTitle(n.heading, n);
      addToTitle(n.lawTitle, n);
      for (const t of n.titles) addToTitle(t, n);
    }
  }
  const titleScopeFor = (title) => {
    if (!title) return [];
    const arr = titleScopeMap.get(title) || [];
    return [...new Map(arr.map((n) => [n.file, n])).values()];
  };

  const titleToUniquePackKeys = new Map();
  {
    const counts = new Map();
    for (const [pk, info] of packTitleMap) {
      const names = new Set([info.canonicalTitle, ...(info.titles || [])]);
      for (const name of names) {
        if (!name) continue;
        if (!counts.has(name)) counts.set(name, new Set());
        counts.get(name).add(pk);
      }
    }
    for (const [name, set] of counts) {
      if (set.size === 1) titleToUniquePackKeys.set(name, [...set][0]);
    }
  }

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

  const titleForSupporting = new Map();
  const resolvedTitleOf = (s) => {
    if (s.lawOfficialTitle && typeof s.lawOfficialTitle === 'string' && s.lawOfficialTitle.trim()) return s.lawOfficialTitle.trim();
    const key = String(s.lawId || '');
    if (titleForSupporting.has(key)) return titleForSupporting.get(key);
    const r = resolveLawTitleForModel({ lawId: key, lawOfficialTitle: '', lawRegKind: s.lawRegKind || 'registered' }, registries, overrideTitles);
    const t = r.lawTitle || '';
    titleForSupporting.set(key, t);
    return t;
  };

  const modelOutLinks = new Map();
  const modelMainNodeByModel = new Map();
  let mainLinkedModels = 0;
  let supportingTotalRaw = 0;
  let supportingMappedRaw = 0;

  for (const m of models || []) {
    if (!m || !m.id) continue;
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
      modelMainNodeByModel.set(m.id, mainNode);
      mainNode.mainModelIds.add(m.id);
      links.push({
        edgeKind: 'model-main',
        targetArticleKey: mainNode.file,
        targetLawTitle: mainNode.lawTitle,
        targetArticle: mArt || mainNode.artNum || '',
        role: 'none',
        evidence: '',
      });
    }

    const seenTargetKey = new Map();
    const pushDedup = (link) => {
      const k = `${link.targetArticleKey}::${link.targetArticle || ''}`;
      const prev = seenTargetKey.get(k);
      if (prev !== undefined) {
        if (link.edgeKind === 'model-supporting' && links[prev].edgeKind !== 'model-supporting') links[prev] = link;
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
        evidence: ev,
      });
    }

    const scopeNote = String(m.scopeNote || '');
    if (scopeNote) {
      const re = /第([零一二三四五六七八九十百千万两0-9]+)条/g;
      const seenArts = new Set();
      let match;
      while ((match = re.exec(scopeNote)) !== null) {
        const v = chineseNumeralToInt(match[1]);
        if (v === null) continue;
        const tArt = String(v);
        if (tArt === (mArt || '__self__')) continue;
        if (seenArts.has(tArt)) continue;
        seenArts.add(tArt);
        const mainPackKey = modelMainNodeByModel.get(m.id)?.packKey;
        let candidates = mainPackKey ? (byPackAndArt.get(mainPackKey)?.get(tArt) || []) : [];
        if (candidates.length === 0 && m.lawId) {
          candidates = scopeForLawId(m.lawId).filter((n) => n.artNum === tArt).map((n) => n.file);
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
            evidence: snippet,
          });
        }
      }
    }

    modelOutLinks.set(m.id, links);
  }

  // Article-to-article citation edges from citation_index.json incoming (resolved only)
  let ciCitesAdded = 0;
  const ciTargetCache = new Map();
  const resolveCiTarget = (corpusKey, artKey) => {
    const ck = `${corpusKey}#${artKey}`;
    if (ciTargetCache.has(ck)) return ciTargetCache.get(ck);
    const poolMap = new Map();
    for (const n of filesForCorpusKey(corpusKey)) poolMap.set(n.file, n);
    const pool = [...poolMap.values()].filter((n) => n.numsSet.has(String(Number(artKey))));
    const perArt = pool.filter((n) => n.artNum === String(Number(artKey)));
    let res = null;
    if (perArt.length === 1) res = perArt[0];
    else if (perArt.length === 0 && pool.length === 1) res = pool[0];
    ciTargetCache.set(ck, res);
    return res;
  };

  for (const [corpusKey, byArt] of Object.entries(ci.incoming || {})) {
    for (const [artKey, items] of Object.entries(byArt || {})) {
      if (!Array.isArray(items)) continue;
      const targetNode = resolveCiTarget(corpusKey, artKey);
      if (!targetNode) continue;
      const sourceFiles = new Set();
      for (const it of items) {
        if (it && it.status === 'resolved' && it.source && typeof it.source.file === 'string') sourceFiles.add(it.source.file);
      }
      for (const sf of sourceFiles) {
        const srcNode = nodeByFile.get(sf);
        if (srcNode && srcNode.file !== targetNode.file && !srcNode.citesOutSet.has(targetNode.file)) {
          srcNode.citesOutSet.add(targetNode.file);
          ciCitesAdded += 1;
        }
      }
    }
  }

  // Deterministic text supplements: 本法第X条 and 《完整书名》第X条
  let textCitesAdded = 0;
  for (const node of nodeByFile.values()) {
    const rawText = node.rawText;
    const localRe = /本法第([零一二三四五六七八九十百千万两0-9]+)条/g;
    let lm;
    while ((lm = localRe.exec(rawText)) !== null) {
      const v = chineseNumeralToInt(lm[1]);
      if (v === null) continue;
      const files = byPackAndArt.get(node.packKey)?.get(String(v)) || [];
      if (files.length === 1 && files[0] !== node.file && !node.citesOutSet.has(files[0])) {
        node.citesOutSet.add(files[0]);
        textCitesAdded += 1;
      }
    }
    const bookRe = /《([^《》]{2,60})》第([零一二三四五六七八九十百千万两0-9]+)条/g;
    let bm;
    while ((bm = bookRe.exec(rawText)) !== null) {
      const pk = titleToUniquePackKeys.get(bm[1]);
      const v = chineseNumeralToInt(bm[2]);
      if (!pk || v === null) continue;
      const files = byPackAndArt.get(pk)?.get(String(v)) || [];
      if (files.length === 1 && files[0] !== node.file && !node.citesOutSet.has(files[0])) {
        node.citesOutSet.add(files[0]);
        textCitesAdded += 1;
      }
    }
  }

  const articleItems = [];
  let articleCitesEdgeCount = 0;
  for (const node of nodeByFile.values()) {
    for (const dst of node.citesOutSet) {
      const dn = nodeByFile.get(dst);
      if (dn) dn.citedBySet.add(node.file);
    }
    articleItems.push(node);
  }
  for (const n of articleItems) articleCitesEdgeCount += n.citesOutSet.size;

  // Pack into 64 model buckets and 64 article buckets
  const graphDir = path.join(publicDir, 'model-data', 'graph-packs');
  fs.rmSync(graphDir, { recursive: true, force: true });
  fs.mkdirSync(graphDir, { recursive: true });

  const modelBucketMap = Array.from({ length: BUCKET_COUNT }, () => []);
  for (const [modelId, links] of modelOutLinks) {
    if (!links.length) continue;
    modelBucketMap[hashBucketKey(modelId, BUCKET_COUNT)].push({ modelId, links });
  }
  const articleBucketMap = Array.from({ length: BUCKET_COUNT }, () => []);
  for (const n of articleItems) {
    articleBucketMap[hashBucketKey(n.file, BUCKET_COUNT)].push({
      articleKey: n.file,
      lawTitle: n.lawTitle,
      article: n.artNum || '',
      mainModelIds: [...n.mainModelIds],
      citesOut: [...n.citesOutSet],
      citedBy: [...n.citedBySet],
    });
  }

  const modelBuckets = {};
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
    articleNodeCount: articleItems.length,
    modelCount: (models || []).length,
    mainLinkedModels,
    unlinkedMainModels: (models || []).length - mainLinkedModels,
    modelMainLinks,
    supportingNonEmptyModels,
    supportingTotalRaw,
    supportingMappedRaw,
    supportingMappedLinks,
    supportingExternalLinks,
    scopeNoteMentionLinks: scopeNoteLinks,
    articleCitesEdgeCount,
    ciCitesAdded,
    textCitesAdded,
    totalGraphBinBytes: totalBinBytes,
  };

  const index = {
    format: 'sizhi-law-graph-packs',
    version: 1,
    upstreamCommit,
    bucketCount: BUCKET_COUNT,
    modelBuckets,
    articleBuckets,
    stats,
  };
  fs.writeFileSync(path.join(publicDir, 'model-data', 'graph-pack-index.json'), JSON.stringify(index) + '\n', 'utf8');
  console.log(`[law-graph] 图分包完成（${Date.now() - t0}ms）：法条节点 ${stats.articleNodeCount}，主法条连接模型 ${mainLinkedModels}/${stats.modelCount}，supporting 映射 ${supportingMappedLinks} 边 / 外部 ${supportingExternalLinks} 边（supporting 非空模型 ${supportingNonEmptyModels}），说明提及 ${scopeNoteLinks}，条文引用边 ${articleCitesEdgeCount}，二进制分片合计 ${(totalBinBytes / 1024 / 1024).toFixed(2)} MB。`);
  return index;
}
