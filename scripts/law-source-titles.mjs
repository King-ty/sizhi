// Build-time lawTitle resolver and lawId -> corpus directory candidates.
// Pure resolution functions + thin upstream registry loader; fail loud (never fall back to raw lawId codes).

import fs from 'node:fs';
import path from 'node:path';

export function hasHan(text) {
  return typeof text === 'string' && /[\u3400-\u9fff]/.test(text);
}

export function isValidChineseLawTitle(value) {
  return typeof value === 'string'
    && value.trim().length > 0
    && hasHan(value)
    && !value.includes('pending:');
}

function readJsonFileStrict(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`[law-title] 上游${label}文件不存在（fail-closed）：${filePath}。上游目录结构若已变更，请同步更新 scripts/law-source-titles.mjs 的登记表来源。`);
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    throw new Error(`[law-title] 解析上游${label} JSON 失败（fail-closed）：${filePath}：${e.message}`);
  }
}

export function buildLawTitleRegistries(input) {
  const nationalTitleMap = input?.nationalTitleMap instanceof Map ? new Map(input.nationalTitleMap) : new Map(Object.entries(input?.nationalTitleMap || {}));
  const nationalDirSet = input?.nationalDirSet instanceof Set
    ? new Set(input.nationalDirSet)
    : (input?.nationalDirSet ? new Set(input.nationalDirSet) : new Set(nationalTitleMap.keys()));

  const corpusIdToNationalLawId = new Map();
  for (const link of input?.identityLinks || []) {
    if (link && typeof link.corpus_id === 'string' && typeof link.national_law_id === 'string') {
      corpusIdToNationalLawId.set(link.corpus_id, link.national_law_id);
    }
  }

  const skeletonTitleByLawId = new Map();
  for (const s of input?.skeletonStatutes || []) {
    if (s && s.law_id !== undefined && s.title_zh) {
      const key = String(s.law_id);
      const title = String(s.title_zh);
      if (skeletonTitleByLawId.has(key) && skeletonTitleByLawId.get(key) !== title) {
        throw new Error(`[law-title] 上游骨架表 law_id=${key} 出现冲突的多个 title_zh（fail-closed）`);
      }
      skeletonTitleByLawId.set(key, title);
    }
  }

  const citationTitleByKey = new Map();
  const citationTitlesByLawId = new Map();
  for (const [rawKey, entry] of Object.entries(input?.citationCorpora || {})) {
    if (!entry || typeof entry !== 'object' || !entry.title_zh) continue;
    const key = String(rawKey);
    const title = String(entry.title_zh);
    if (citationTitleByKey.has(key) && citationTitleByKey.get(key) !== title) {
      throw new Error(`[law-title] 上游 citation_index corpora key=${key} 出现冲突 title_zh（fail-closed）`);
    }
    citationTitleByKey.set(key, title);
    if (entry.law_id !== undefined && entry.law_id !== null) {
      const lid = String(entry.law_id);
      if (!citationTitlesByLawId.has(lid)) citationTitlesByLawId.set(lid, new Set());
      citationTitlesByLawId.get(lid).add(title);
    }
  }
  const citationTitleByUniqueLawId = new Map();
  for (const [lid, titles] of citationTitlesByLawId) {
    if (titles.size === 1) citationTitleByUniqueLawId.set(lid, [...titles][0]);
  }

  const adminRegTitlesByLawId = new Map();
  const collectAdminReg = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) collectAdminReg(item);
      return;
    }
    const om = obj.official_match;
    if (om && typeof om === 'object' && om.law_id !== undefined && om.title) {
      const lid = String(om.law_id);
      if (!adminRegTitlesByLawId.has(lid)) adminRegTitlesByLawId.set(lid, new Set());
      adminRegTitlesByLawId.get(lid).add(String(om.title));
    }
    for (const v of Object.values(obj)) collectAdminReg(v);
  };
  collectAdminReg(input?.adminRegLock || {});
  const adminRegTitleByLawId = new Map();
  for (const [lid, titles] of adminRegTitlesByLawId) {
    if (titles.size !== 1) {
      throw new Error(`[law-title] 上游 admin_regulations_lock law_id=${lid} 对应多个不同 title（fail-closed）：${[...titles].join(' | ')}`);
    }
    adminRegTitleByLawId.set(lid, [...titles][0]);
  }

  const nationalTitleToUniqueDir = new Map();
  const dirCountByTitle = new Map();
  for (const title of nationalTitleMap.values()) {
    dirCountByTitle.set(title, (dirCountByTitle.get(title) || 0) + 1);
  }
  for (const [dir, title] of nationalTitleMap) {
    if (dirCountByTitle.get(title) === 1 && nationalDirSet.has(dir)) nationalTitleToUniqueDir.set(title, dir);
  }

  return {
    nationalTitleMap,
    nationalDirSet,
    nationalTitleToUniqueDir,
    corpusIdToNationalLawId,
    skeletonTitleByLawId,
    citationTitleByKey,
    citationTitleByUniqueLawId,
    adminRegTitleByLawId,
  };
}

export function loadUpstreamLawRegistries(subRoot, nationalTitleMap, nationalDirSet) {
  const skeleton = readJsonFileStrict(path.join(subRoot, 'reports/national_300_skeleton_index.json'), '骨架登记表（reports/national_300_skeleton_index.json）');
  const citation = readJsonFileStrict(path.join(subRoot, 'reports/citation_index.json'), '引文索引（reports/citation_index.json）');
  const adminLock = readJsonFileStrict(path.join(subRoot, 'corpus/catalog/admin_regulations_lock.json'), '行政法规目录锁定表（corpus/catalog/admin_regulations_lock.json）');
  const catalog = readJsonFileStrict(path.join(subRoot, 'corpus/catalog/sources.json'), '法源目录（corpus/catalog/sources.json）');
  if (!Array.isArray(skeleton?.statutes)) throw new Error('[law-title] national_300_skeleton_index.json 缺少 statutes 数组（fail-closed）');
  if (!citation?.corpora || typeof citation.corpora !== 'object') throw new Error('[law-title] citation_index.json 缺少 corpora 对象（fail-closed）');
  return buildLawTitleRegistries({
    nationalTitleMap,
    nationalDirSet,
    skeletonStatutes: skeleton.statutes,
    citationCorpora: citation.corpora,
    adminRegLock: adminLock,
    identityLinks: Array.isArray(catalog?.law_identity_links) ? catalog.law_identity_links : [],
  });
}

export function normalizeLawRegKind(model) {
  if (model.lawRegKind === 'pending' || model.lawRegKind === 'registered') return model.lawRegKind;
  if (typeof model.lawId === 'string' && model.lawId.startsWith('pending:')) return 'pending';
  return 'registered';
}

export function resolveLawTitleForModel(model, registries, overrideTitles = {}) {
  const lawId = typeof model?.lawId === 'string' ? model.lawId : '';
  const regKind = normalizeLawRegKind(model);
  if (!lawId) {
    if (model?.typeSupported === false) return { lawTitle: '', lawTitleSource: 'none', lawRegKind: regKind };
    return { error: `模型 ${model?.id || '<unknown>'} 缺少 lawId 且非显式类型不支持记录` };
  }

  const override = overrideTitles[lawId];
  const isPending = regKind === 'pending';
  const trySteps = isPending
    ? [
      ['pending-officialTitle', () => (typeof model.lawOfficialTitle === 'string' ? model.lawOfficialTitle.trim() : '')],
      ['manual-override', () => override],
    ]
    : [
      ['national-dir', () => registries.nationalTitleMap.get(lawId)],
      ['identity-link', () => {
        const nid = registries.corpusIdToNationalLawId.get(lawId);
        return nid ? registries.nationalTitleMap.get(nid) : undefined;
      }],
      ['skeleton', () => registries.skeletonTitleByLawId.get(lawId)],
      ['citation-key', () => registries.citationTitleByKey.get(lawId)],
      ['citation-unique-law-id', () => registries.citationTitleByUniqueLawId.get(lawId)],
      ['admin-lock', () => registries.adminRegTitleByLawId.get(lawId)],
      ['manual-override', () => override],
    ];

  for (const [sourceLayer, getter] of trySteps) {
    const candidate = getter();
    if (isValidChineseLawTitle(candidate)) {
      return { lawTitle: candidate.trim(), lawTitleSource: sourceLayer, lawRegKind: regKind };
    }
  }

  return {
    error: `lawId=${JSON.stringify(lawId)}（lawRegKind=${regKind}）在全部上游权威来源与 config/upstream.json lawTitles 中均无有效中文法名（lawOfficialTitle=${JSON.stringify(model.lawOfficialTitle || '')}）`,
  };
}

export function resolveLawTitlesOrThrow(models, registries, overrideTitles = {}) {
  if (!overrideTitles || typeof overrideTitles !== 'object' || Array.isArray(overrideTitles)) {
    throw new Error('[law-title] config/upstream.json lawTitles 必须为对象映射（fail-closed）');
  }
  for (const [k, v] of Object.entries(overrideTitles)) {
    if (!isValidChineseLawTitle(v)) {
      throw new Error(`[law-title] config/upstream.json lawTitles 中键 ${JSON.stringify(k)} 的值不是合法中文法名（须含中文且不含 pending:）：${JSON.stringify(v)}`);
    }
  }

  const resolvedById = new Map();
  const failuresByLawId = new Map();
  for (const m of models) {
    const r = resolveLawTitleForModel(m, registries, overrideTitles);
    if (r.error) {
      if (!failuresByLawId.has(m.lawId)) {
        failuresByLawId.set(m.lawId, {
          lawId: m.lawId,
          lawRegKind: normalizeLawRegKind(m),
          count: 0,
          sampleModelId: m.id || '',
          sampleArticle: m.article || '',
          sampleQuote: String(m.quote || '').slice(0, 80),
          reason: r.error,
        });
      }
      failuresByLawId.get(m.lawId).count += 1;
      continue;
    }
    resolvedById.set(m.id, r);
  }

  if (failuresByLawId.size > 0) {
    const list = [...failuresByLawId.values()].sort((a, b) => (a.lawId < b.lawId ? -1 : a.lawId > b.lawId ? 1 : 0));
    const lines = list.map((f) => `  - lawId=${JSON.stringify(f.lawId)} (${f.lawRegKind}, 影响 ${f.count} 个模型) 示例 model=${f.sampleModelId} 第${f.sampleArticle}条 引文片段=${JSON.stringify(f.sampleQuote)}`);
    throw new Error(
      `[law-title] fail loud：发现 ${list.length} 个无法确定中文法名的 lawId，已拒绝生成模型目录（绝不回退用编号当法名）。\n`
      + lines.join('\n')
      + '\n处理方式：优先在上游补充正式法源登记/语料目录；确属上游暂未收录的特殊编号时，在 config/upstream.json 的 lawTitles 中显式补一条中文名映射（须保持最小，测试会拒绝多余冗余条目）。',
    );
  }
  return resolvedById;
}

export function quoteVerbatimCorpusCandidates(model, resolvedInfo, registries) {
  const lawId = typeof model?.lawId === 'string' ? model.lawId : '';
  const out = [];
  const seen = new Set();
  const push = (key) => {
    if (key && !seen.has(key) && registries.nationalDirSet.has(key)) {
      seen.add(key);
      out.push(key);
    }
  };
  push(lawId);
  const linkedNationalId = registries.corpusIdToNationalLawId.get(lawId);
  push(linkedNationalId);
  if (resolvedInfo?.lawRegKind !== 'pending' && resolvedInfo?.lawTitle) {
    push(registries.nationalTitleToUniqueDir.get(resolvedInfo.lawTitle));
  }
  return out;
}
