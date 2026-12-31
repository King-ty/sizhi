import { canonicalEdition } from '../bridge/catalog-editions.ts';
import { catalogFor, type CatalogQuery } from '../bridge/catalog.ts';
import type { ModelBridge, ModelSummary } from '../bridge/types.ts';

export type ModelDetail = 'basic' | 'summary' | 'full';

export async function describeModels(bridge: ModelBridge, rows: readonly ModelSummary[], detail: ModelDetail = 'summary') {
  // Project only the selected page. Large exports finish a batch before loading more shards.
  const describe = async (m: ModelSummary) => {
    const { id, lawId, lawTitle, article, paragraph, edition, supported, skipReason, paramCount,
      quoteVerbatim, sourceStatus = 'unverified', quoteLocation, precomputeMode } = m;
    const basic = { id, ...(m.primarySource ? { primarySource: m.primarySource } : {}), canonicalEdition: canonicalEdition(m), editionDates: m.editionLink?.dates, matchedFields: m.matchedFields, lawId, lawTitle, article, paragraph, edition, supported, skipReason, paramCount,
      quoteVerbatim, sourceStatus, quoteLocation, precomputeMode };
    if (detail === 'basic') return basic;
    if (detail === 'summary') {
      if (typeof m.conclusion !== 'string') {
        throw new Error('此目录不含上游结论，请更新索引或改用 basic 查目录、full 查分包。');
      }
      return { ...basic, conclusion: m.conclusion };
    }
    const spec = await bridge.getModelSpec(id);
    if (typeof spec.quote !== 'string') throw new Error(`模型 ${id} 的引文分包不完整。`);
    return { ...basic, conclusion: spec.conclusion, quote: spec.quote, quoteVerbatim: spec.quoteVerbatim,
      sourceStatus: spec.sourceStatus ?? sourceStatus, quoteLocation: spec.quoteLocation ?? quoteLocation,
      quoteSourceFile: spec.quoteSourceFile, quoteFileSha256: spec.quoteFileSha256, precomputeMode: spec.precomputeMode };
  };
  const out = [];
  for (let i = 0; i < rows.length; i += 200) {
    out.push(...await Promise.all(rows.slice(i, i + 200).map(describe)));
  }
  return out;
}

export async function modelPage(bridge: ModelBridge, args: CatalogQuery & { detail?: ModelDetail }, asOf?: string) {
  const { detail = 'summary', ...query } = args;
  const catalog = await catalogFor(bridge);
  const { models, ...info } = catalog.page(query, asOf);
  const context = { ...args, detail, catalogVersion: info.catalogVersion };
  return { ...info, detail,
    nextCall: info.hasMore ? { ...context, offset: info.nextOffset, relatedOffset: 0 } : null,
    relatedNextCall: info.relatedHasMore ? { ...context, relatedOffset: info.relatedNextOffset } : null,
    allEditionsCall: info.editionPolicy.hidden ? { ...context, edition: 'all', offset: query.all ? undefined : 0, relatedOffset: 0 } : null,
    models: await describeModels(bridge, models, detail) };
}
