// Pure build-time exporter for runtime model index (models-index.json) + lazy spec-packs.
// Runtime spec-packs hold full params/result plus verbatim model reading fields (never test vectors).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encodeModelsIndex } from '../lib/bridge/model-index.ts';

export const SPEC_PACK_SIZE = 200;
export const MAX_MODELS_INDEX_BYTES = 8 * 1024 * 1024;

/** @param {import('../lib/bridge/types.ts').ModelSpec} m */
export function modelToSpecExtra(m) {
  const efArr = Array.isArray(m.externalFactsArr)
    ? m.externalFactsArr.filter((s) => typeof s === 'string')
    : (m.externalFacts ? [String(m.externalFacts)] : []);
  const assumpArr = Array.isArray(m.assumptions) ? m.assumptions.filter((s) => typeof s === 'string') : [];
  /** @type {import('../lib/bridge/index-model-bridge.ts').SpecPackExtra} */
  const out = {
    params: Array.isArray(m.params) ? m.params : [],
    result: m.result || { kind: 'other', typeLabel: 'unknown' },
    quote: typeof m.quote === 'string' ? m.quote : '',
    quoteVerbatim: Boolean(m.quoteVerbatim),
    conclusion: typeof m.conclusion === 'string' ? m.conclusion : '',
    scopeNote: typeof m.scopeNote === 'string' ? m.scopeNote : '',
    externalFacts: typeof m.externalFacts === 'string' ? m.externalFacts : '',
    externalFactsArr: efArr,
    assumptions: assumpArr,
    precomputeMode: m.precomputeMode || (m.supported === false ? 'unsupported' : 'sample'),
    quoteVerified: Boolean(m.quoteVerified),
  };
  if (m.intervalProofs) out.intervalProofs = m.intervalProofs;
  if (m.editionLink) out.editionLink = m.editionLink;
  if (m.sourceStatus) out.sourceStatus = m.sourceStatus;
  if (m.quoteLocation) out.quoteLocation = m.quoteLocation;
  if (m.skipReason) out.skipReason = m.skipReason;
  if (m.quoteSourceFile) {
    out.quoteSourceFile = m.quoteSourceFile;
    if (m.quoteFileSha256) out.quoteFileSha256 = m.quoteFileSha256;
  }
  if (m.dataFile) out.dataFile = m.dataFile;
  return out;
}

/**
 * @param {import('../lib/bridge/types.ts').ModelSpec} m
 * @param {number} specPackIndex
 */
export function modelToIndexEntry(m, specPackIndex) {
  /** @type {import('../lib/bridge/model-index.ts').ModelsIndexEntry} */
  const entry = {
    id: m.id,
    lawId: m.lawId || '',
    lawTitle: m.lawTitle || '',
    article: m.article || '',
    paragraph: m.paragraph ?? '',
    edition: m.edition || '',
    supported: m.supported !== false,
    paramCount: typeof m.paramCount === 'number' ? m.paramCount : (Array.isArray(m.params) ? m.params.length : 0),
    specPackIndex,
    conclusion: typeof m.conclusion === 'string' ? m.conclusion : '',
    precomputeMode: m.precomputeMode || (m.supported === false ? 'unsupported' : 'sample'),
    quoteVerbatim: Boolean(m.quoteVerbatim),
  };
  if (m.editionLink) entry.editionLink = m.editionLink;
  if (m.primarySource) entry.primarySource = m.primarySource;
  if (m.sourceStatus) entry.sourceStatus = m.sourceStatus;
  // The declaration already identifies an exact hit. Keep alternative locations visible in list results.
  if (m.quoteLocation && (m.sourceStatus !== 'verified' || m.quoteLocation.lawKey !== m.lawId
    || m.quoteLocation.lawTitle !== m.lawTitle)) entry.quoteLocation = m.quoteLocation;
  else if (m.quoteLocation && m.quoteLocation.edition !== m.edition) entry.sourceEdition = m.quoteLocation.edition;
  if (m.skipReason) entry.skipReason = m.skipReason;
  return entry;
}

/**
 * @param {string} runtimeDataDir
 * @param {string} upstreamCommit
 * @param {import('../lib/bridge/types.ts').ModelSpec[]} catalogModels
 */
export function exportRuntimeModelData(runtimeDataDir, upstreamCommit, catalogModels) {
  if (!Array.isArray(catalogModels)) throw new Error('catalogModels 必须为数组');
  const specDir = path.join(runtimeDataDir, 'spec-packs');
  fs.rmSync(specDir, { recursive: true, force: true });
  fs.mkdirSync(specDir, { recursive: true });

  const specPacks = [];
  const packCount = Math.ceil(catalogModels.length / SPEC_PACK_SIZE);
  const indexModels = [];
  for (let p = 0; p < packCount; p += 1) {
    const slice = catalogModels.slice(p * SPEC_PACK_SIZE, (p + 1) * SPEC_PACK_SIZE);
    /** @type {Record<string, ReturnType<typeof modelToSpecExtra>>} */
    const models = {};
    for (const m of slice) models[m.id] = modelToSpecExtra(m);
    const fname = `spec-packs/spec-pack-${p}.json`;
    fs.writeFileSync(path.join(runtimeDataDir, fname), JSON.stringify({ format: 'sizhi-spec-pack', version: 1, models }), 'utf8');
    specPacks.push(fname);
    for (const m of slice) indexModels.push(modelToIndexEntry(m, p));
  }

  const indexObj = encodeModelsIndex(upstreamCommit, specPacks, indexModels);
  const versionId = createHash('sha256').update(JSON.stringify(indexObj)).digest('hex');
  const text = JSON.stringify({ ...indexObj, versionId });
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_MODELS_INDEX_BYTES) {
    throw new Error(`models-index.json 体积超限（${(bytes / 1024 / 1024).toFixed(2)}MB > 8MB），拒绝写出超标索引`);
  }
  fs.rmSync(path.join(runtimeDataDir, 'summary.json'), { force: true });
  fs.writeFileSync(path.join(runtimeDataDir, 'models-index.json'), text, 'utf8');
  return {
    specPackCount: specPacks.length,
    indexModelCount: indexModels.length,
    indexBytes: bytes,
    indexPath: path.join(runtimeDataDir, 'models-index.json'),
  };
}

/**
 * @overload
 * @param {import('../lib/bridge/types.ts').ModelSpec[]} value
 * @returns {import('../lib/bridge/types.ts').ModelSpec[]}
 */
/**
 * @overload
 * @param {unknown} value
 * @returns {unknown}
 */
/**
 * @param {unknown} value
 * @returns {unknown}
 */
export function stripFactHintDeep(value) {
  if (Array.isArray(value)) return value.map(stripFactHintDeep);
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'factHint') continue;
      out[k] = stripFactHintDeep(v);
    }
    return out;
  }
  return value;
}
