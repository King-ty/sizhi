import { primarySource } from '../verify/primary-source.ts';
import { validEditionLink, type EditionLink } from '../verify/edition.ts';
import type { ModelSource, ModelSummary, QuoteLocation } from './types.ts';

export interface ModelsIndexEntry extends ModelSource {
  id: string;
  lawId: string;
  lawTitle?: string;
  article: string;
  paragraph?: string;
  edition: string;
  supported: boolean;
  paramCount: number;
  specPackIndex: number;
  sourceEdition?: string;
  quoteVerbatim?: boolean;
  skipReason?: string;
  conclusion?: string;
  precomputeMode?: ModelSummary['precomputeMode'];
}

export interface ModelsIndexFile {
  format: 'sizhi-models-index';
  version: 1 | 2;
  versionId?: string;
  upstreamCommit: string;
  specPacks: string[];
  models: ModelsIndexEntry[];
}

type Law = [id: string, title: string, edition: string];
type Attributes = [supported: boolean, verbatim: boolean, status: ModelsIndexEntry['sourceStatus'] | null,
  sourceEdition: string | null, skipReason: string | null, precomputeMode: ModelSummary['precomputeMode'] | null, link?: EditionLink];
type Row = [prefix: number, name: string, law: number, article: string, paragraph: string,
  attributes: number, paramCount: number, specPackIndex: number, alternateLocation?: QuoteLocation];

function dictionary<T>() {
  const codes = new Map<string, number>();
  const entries: T[] = [];
  function code(value: T) {
    const key = JSON.stringify(value);
    const old = codes.get(key);
    if (old !== undefined) return old;
    const id = entries.push(value) - 1;
    codes.set(key, id);
    return id;
  }
  return { code, entries };
}

/** Dictionary compression is lossless, including the exact Lean name, evidence and shard number. */
export function encodeModelsIndex(upstreamCommit: string, specPacks: string[], models: ModelsIndexEntry[]) {
  const laws = dictionary<Law>(), prefixes = dictionary<string>(), attrs = dictionary<Attributes>();
  const rows = models.map(m => {
    const dot = m.id.lastIndexOf('.') + 1;
    const law = laws.code([m.lawId, m.lawTitle ?? '', m.edition]);
    const values: Attributes = [m.supported, Boolean(m.quoteVerbatim), m.sourceStatus ?? null,
      m.sourceEdition ?? null, m.skipReason ?? null, m.precomputeMode ?? null];
    if (m.editionLink) values.push(m.editionLink);
    const details = attrs.code(values);
    const row: Row = [prefixes.code(m.id.slice(0, dot)), m.id.slice(dot), law, m.article, m.paragraph ?? '',
      details, m.paramCount, m.specPackIndex];
    if (m.quoteLocation) row.push(m.quoteLocation);
    return row;
  });
  return { format: 'sizhi-models-index', version: 2, upstreamCommit, specPacks,
    laws: laws.entries, prefixes: prefixes.entries, attributes: attrs.entries, rows,
    ...(models.some(m => m.primarySource) ? { primary: models.map(m => m.primarySource?.kind ?? null) } : {}),
    conclusions: models.map(m => m.conclusion ?? '') } as const;
}

function invalid(): never { throw new Error('models-index.json 格式不兼容或索引损坏，请更新资源或重新运行 build:models。'); }
function natural(n: number) { return Number.isSafeInteger(n) && n >= 0; }
function string(value: unknown) { return typeof value === 'string'; }

export function parseModelsIndex(raw: unknown): ModelsIndexFile {
  const data = raw as ReturnType<typeof encodeModelsIndex> | ModelsIndexFile;
  if (!data || data.format !== 'sizhi-models-index' || !Array.isArray(data.specPacks)
      || !data.specPacks.every(string) || !string(data.upstreamCommit)) invalid();
  if (data.version === 1 && Array.isArray(data.models)) return data;
  if (data.version !== 2 || !('rows' in data) || !Array.isArray(data.rows)
      || !Array.isArray(data.conclusions) || data.conclusions.length !== data.rows.length
      || !Array.isArray(data.laws) || !Array.isArray(data.attributes) || !Array.isArray(data.prefixes)
      || !data.prefixes.every(string)) invalid();
  for (const law of data.laws) if (!Array.isArray(law) || law.length !== 3 || !law.every(string)) invalid();
  for (const tuple of data.attributes) {
    if (!Array.isArray(tuple) || (tuple.length !== 6 && (tuple.length !== 7 || !validEditionLink(tuple[6]))) || typeof tuple[0] !== 'boolean' || typeof tuple[1] !== 'boolean'
        || ![null, 'verified', 'different-source', 'unverified'].includes(tuple[2] ?? null)
        || !(tuple[3] === null || string(tuple[3])) || !(tuple[4] === null || string(tuple[4]))
        || ![null, 'exhaustive', 'sample', 'unsupported'].includes(tuple[5] ?? null)) invalid();
  }
  if (data.primary !== undefined && (!Array.isArray(data.primary) || data.primary.length !== data.rows.length)) invalid();
  const seen = new Set<string>();
  const models = data.rows.map((row, i): ModelsIndexEntry => {
    if (!Array.isArray(row) || (row.length !== 8 && row.length !== 9)) invalid();
    const [prefix, name, law, article, paragraph, attr, paramCount, specPackIndex, location] = row;
    const conclusion = data.conclusions[i];
    if (!natural(prefix) || data.prefixes[prefix] === undefined || !string(name) || !name || !natural(law) || !data.laws[law]
        || !string(article) || !string(paragraph) || !natural(attr) || !data.attributes[attr] || !natural(paramCount)
        || !natural(specPackIndex) || !data.specPacks[specPackIndex] || !string(conclusion)) invalid();
    const id = data.prefixes[prefix] + name;
    if (seen.has(id)) invalid();
    seen.add(id);
    const [lawId, lawTitle, edition] = data.laws[law];
    const [supported, quoteVerbatim, sourceStatus, sourceEdition, skipReason, precomputeMode] = data.attributes[attr];
    const entry: ModelsIndexEntry = { id, lawId, lawTitle, article, paragraph, edition, supported, paramCount,
      specPackIndex, quoteVerbatim, conclusion };
    const kind = data.primary?.[i];
    if (kind !== undefined && kind !== null) {
      if (typeof kind !== 'string') invalid();
      entry.primarySource = primarySource(kind);
    }
    const link = data.attributes[attr][6];
    if (link) {
      if (sourceStatus !== 'verified' || !link.dates.includes(edition)) invalid();
      entry.editionLink = link;
    }
    if (sourceStatus) entry.sourceStatus = sourceStatus;
    if (sourceEdition !== null) entry.sourceEdition = sourceEdition;
    if (skipReason !== null) entry.skipReason = skipReason;
    if (precomputeMode) entry.precomputeMode = precomputeMode;
    if (row.length === 9) {
      if (!location || !string(location.lawKey) || !string(location.lawTitle)
          || (location.edition !== undefined && !string(location.edition))
          || (location.article !== undefined && !string(location.article))) invalid();
      entry.quoteLocation = location;
    }
    return entry;
  });
  const { format, version, upstreamCommit, specPacks } = data;
  const id = 'versionId' in data ? data.versionId : undefined;
  if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) invalid();
  return { format, version, versionId: id, upstreamCommit, specPacks, models };
}
