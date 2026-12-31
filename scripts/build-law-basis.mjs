// Build-time law-basis pack: extracts upstream admin_regulations_lock statutory_basis and manifest norm_level.
// Zero hardcoded instrument/target lists: new upstream entries flow in automatically on build:models.

import fs from 'node:fs';
import path from 'node:path';
import { normalizeSearchText } from '../lib/search/normalize.ts';
import { LAW_BASIS_PACK_FORMAT, LAW_BASIS_PACK_VERSION } from '../lib/search/types.ts';

const QUERY_CANDIDATES = ['不予行政处罚', '从轻', '减轻', '处罚', '许可', '期限', '赔偿', '责任', '义务', '权利', '不得', '应当', '规定'];

/**
 * @param {string} a
 * @param {string} b
 */
const compareCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param {string} filePath
 * @param {string} label
 */
function readJsonStrict(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`[law-basis] 上游${label}不存在（fail-closed）：${path.relative(process.cwd(), filePath)}`);
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    throw new Error(`[law-basis] 解析上游${label} JSON 失败（fail-closed）：${e instanceof Error ? e.message : String(e)}`);
  }
}

/** @typedef {import('./law-types.ts').Instrument} Instrument */
/** @param {Instrument} inst */
function aliasesForInstrument(inst) {
  const raw = [inst.title, inst.short_title, inst.official_match?.title, inst.official_match?.short_title]
    .filter((x) => typeof x === 'string').filter((x) => x.trim());
  /** @type {Set<string>} */
  const out = new Set();
  for (const a of raw) {
    const t = a.trim();
    out.add(t);
    if (t.startsWith('中华人民共和国') && t.length > 7) out.add(t.slice(7));
    else if (!t.startsWith('中华人民共和国')) out.add(`中华人民共和国${t}`);
  }
  return [...out];
}

/**
 * @param {{publicDir:string, subRoot:string, upstreamCommit:string, models:import('../lib/bridge/types.ts').ModelSpec[], articleRows:Array<{lawTitle:string,text:string}>}} options
 */
export function buildLawBasisPack({ publicDir, subRoot, upstreamCommit, models, articleRows }) {
  /** @type {{instruments:Instrument[]}} */
  const lock = readJsonStrict(path.join(subRoot, 'corpus/catalog/admin_regulations_lock.json'), '行政法规锁定表 admin_regulations_lock.json');
  /** @type {{corpora:import('./law-types.ts').CorpusSource[]}} */
  const manifest = readJsonStrict(path.join(subRoot, 'corpus/manifest.json'), '语料总清单 manifest.json');
  if (!Array.isArray(lock?.instruments)) throw new Error('[law-basis] admin_regulations_lock.json 缺少 instruments 数组（fail-closed）');
  if (!Array.isArray(manifest?.corpora)) throw new Error('[law-basis] manifest.json 缺少 corpora 数组（fail-closed）');

  /** @type {Map<string, Instrument>} */
  const instByPath = new Map();
  /** @type {Map<string, Instrument>} */
  const byOfficialLid = new Map();
  /** @type {Map<string, Set<string>>} */
  const aliasToPaths = new Map();
  for (const inst of lock.instruments) {
    if (!inst || typeof inst.path !== 'string' || !inst.path) continue;
    instByPath.set(inst.path, inst);
    if (inst.official_match?.law_id !== undefined && inst.official_match?.law_id !== null && String(inst.official_match.law_id) !== '') {
      byOfficialLid.set(String(inst.official_match.law_id), inst);
    }
    for (const alias of aliasesForInstrument(inst)) {
      aliasToPaths.set(alias, (aliasToPaths.get(alias) ?? new Set()).add(inst.path));
    }
  }
  /** @type {Map<string, string>} */
  const uniqueAliasToPath = new Map();
  for (const [alias, paths] of aliasToPaths) {
    if (paths.size === 1) uniqueAliasToPath.set(alias, [...paths][0]);
  }

  /** @type {Map<string, Set<string>>} */
  const manNormCandidates = new Map();
  for (const e of manifest.corpora) {
    if (!e || typeof e.title_zh !== 'string' || typeof e.norm_level !== 'string' || !e.norm_level) continue;
    manNormCandidates.set(e.title_zh, (manNormCandidates.get(e.title_zh) ?? new Set()).add(e.norm_level));
  }
  /** @type {Map<string, string>} */
  const manNorm = new Map();
  for (const [t, s] of manNormCandidates) if (s.size === 1) manNorm.set(t, [...s][0]);

  /** @type {Map<string, {modelCount:number,lawIds:Set<string>}>} */
  const byLawTitle = new Map();
  for (const m of models || []) {
    const lt = typeof m?.lawTitle === 'string' ? m.lawTitle.trim() : '';
    if (!lt) continue;
    const info = byLawTitle.get(lt) ?? { modelCount: 0, lawIds: new Set() };
    byLawTitle.set(lt, info);
    info.modelCount += 1;
    if (m.lawId !== undefined && m.lawId !== null) info.lawIds.add(String(m.lawId));
  }

  /** @type {Map<string, string>} */
  const ltToInstPath = new Map();
  let conflictSkippedLawTitles = 0;
  for (const [lt, info] of byLawTitle) {
    /** @type {Set<string>} */
    const idPaths = new Set();
    for (const lid of info.lawIds) {
      const official = byOfficialLid.get(lid);
      if (official) idPaths.add(official.path);
      if (lid.startsWith('pending:') && instByPath.has(lid.slice('pending:'.length))) idPaths.add(lid.slice('pending:'.length));
    }
    const aliasPath = uniqueAliasToPath.get(lt);
    let chosen = null;
    if (idPaths.size === 1) {
      const p0 = [...idPaths][0];
      if (aliasPath && aliasPath !== p0) conflictSkippedLawTitles += 1;
      else chosen = p0;
    } else if (idPaths.size > 1) {
      conflictSkippedLawTitles += 1;
    } else if (aliasPath) {
      chosen = aliasPath;
    }
    if (chosen) ltToInstPath.set(lt, chosen);
  }

  /** @type {Map<string, string[]>} */
  const articleRowsByTitle = new Map();
  for (const r of articleRows || []) {
    if (!r || typeof r.lawTitle !== 'string' || typeof r.text !== 'string') continue;
    const rows = articleRowsByTitle.get(r.lawTitle) ?? [];
    rows.push(normalizeSearchText(r.text));
    articleRowsByTitle.set(r.lawTitle, rows);
  }
  const normCandidates = QUERY_CANDIDATES.map((q) => ({ raw: q, norm: normalizeSearchText(q) }));

  const allLawTitles = new Set([...ltToInstPath.keys(), ...manNorm.keys()]);
  const sortedLawTitles = [...allLawTitles].sort(compareCodeUnit);
  const laws = [];
  let lawTitlesWithStatutoryBasis = 0;
  let modelsCoveredByStatutoryBasis = 0;
  let statutoryBasisLinks = 0;
  let followupResolvedLinks = 0;
  let nonNationalLawNormLevelLawTitles = 0;
  const NON_NAT = new Set(['adminRegulation', 'departmentalRule', 'localRegulation', 'normativeDocument', 'judicialInterpretation']);

  for (const lt of sortedLawTitles) {
    const instPath = ltToInstPath.get(lt);
    const inst = instPath ? instByPath.get(instPath) : null;
    const normLevel = manNorm.get(lt) || (inst ? 'adminRegulation' : 'unknown');
    const normLevelSource = manNorm.has(lt) ? 'manifest.norm_level' : (inst ? 'admin-lock' : 'none');
    if (NON_NAT.has(normLevel)) nonNationalLawNormLevelLawTitles += 1;

    const statutoryBasis = [];
    const seenTarget = new Set();
    const rawSb = inst && Array.isArray(inst.statutory_basis) ? inst.statutory_basis : [];
    for (const b of rawSb) {
      const targetTitle = b && typeof b.title === 'string' ? b.title.trim() : '';
      if (!targetTitle || seenTarget.has(targetTitle)) continue;
      seenTarget.add(targetTitle);
      const clause = b && typeof b.clause === 'string' ? b.clause : '';
      /** @type {import('../lib/search/types.ts').LawBasisBasisItem} */
      const item = { targetTitle, clause };
      const rows = articleRowsByTitle.get(targetTitle);
      if (rows && rows.length > 0) {
        for (const cand of normCandidates) {
          if (rows.some((t) => t.includes(cand.norm))) {
            item.suggestedCall = { query: cand.raw, lawTitle: targetTitle, exactLawTitle: true, scope: 'all' };
            followupResolvedLinks += 1;
            break;
          }
        }
      }
      statutoryBasis.push(item);
      statutoryBasisLinks += 1;
    }
    statutoryBasis.sort((a, b) => compareCodeUnit(a.targetTitle, b.targetTitle));

    if (normLevel === 'unknown' && statutoryBasis.length === 0) continue;
    if (statutoryBasis.length > 0) {
      lawTitlesWithStatutoryBasis += 1;
      modelsCoveredByStatutoryBasis += byLawTitle.get(lt)?.modelCount || 0;
    }
    laws.push({ lawTitle: lt, normLevel, normLevelSource, statutoryBasis });
  }

  const stats = {
    totalInstrumentsInLock: lock.instruments.length,
    instrumentsWithStatutoryBasis: lock.instruments.filter((i) => Array.isArray(i?.statutory_basis) && i.statutory_basis.length > 0).length,
    matchedLawTitles: ltToInstPath.size,
    conflictSkippedLawTitles,
    lawTitlesWithStatutoryBasis,
    modelsCoveredByStatutoryBasis,
    statutoryBasisLinks,
    followupResolvedLinks,
    nonNationalLawNormLevelLawTitles,
  };

  /** @type {import('../lib/search/types.ts').LawBasisPack} */
  const pack = {
    format: LAW_BASIS_PACK_FORMAT,
    version: LAW_BASIS_PACK_VERSION,
    upstreamCommit: String(upstreamCommit || ''),
    laws,
    stats,
  };
  const json = `${JSON.stringify(pack)}\n`;
  const outPath = path.join(publicDir, 'model-data/law-basis.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, json, 'utf8');

  return { pack, stats, byteLength: Buffer.byteLength(json, 'utf8'), outFile: 'model-data/law-basis.json' };
}
