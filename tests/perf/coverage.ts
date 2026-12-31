import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import { readInventory } from '../../lib/resources/manifest.ts';
import type { ArticleTextRecord, ScanTextPack } from '../../lib/search/types.ts';
import type { CorpusLawEntry, CorpusRegistry } from '../../lib/verify/citation.ts';
import type { Subject } from './measure.ts';

type Law = { key: string; title: string; edition: string };
type Article = { law: string; ref: string; article: string; start: number; end: number };
type Changes<T> = { added: T[]; removed: T[] };
type Measurements = { resources: string; bytes: number; modelIndexBytes: number; manifestBytes: number };
export interface Coverage {
  baseline: Measurements;
  candidate: Measurements;
  laws: Changes<Law>;
  articles: Changes<Article>;
  models: Changes<string>;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('覆盖清单、检索记录或模型目录与锁定资源不一致，请重建后再测。');
}

function index<T>(items: T[]) {
  const records = new Map<string, T>();
  for (const item of items) {
    const key = JSON.stringify(item);
    check(!records.has(key));
    records.set(key, item);
  }
  return records;
}

// Keep locators only. A file can contain several sections without a number.
export function coverageIndex(laws: Pick<CorpusLawEntry, 'key' | 'canonicalTitle' | 'edition'>[],
  articles: ArticleTextRecord[], models: string[], subject: Subject, bytes: Omit<Measurements, 'resources'>) {
  const keys = new Set(laws.map(law => law.key));
  const files = new Set(articles.map(article => article.ref));
  const { size, resources } = subject;
  check(keys.size === laws.length && laws.length === size.laws && models.length === size.models
    && (size.articleRecords === undefined || articles.length === size.articleRecords) && files.size === size.corpusFiles);
  const lawIndex = index(laws.map(({ key, canonicalTitle: title, edition }) => {
    check(typeof key === 'string' && key && typeof title === 'string' && title);
    return { key, title, edition: edition ?? '' };
  }));
  const articleIndex = index(articles.map(({ ref, article, source }) => {
    check(source && keys.has(source.lawKey) && typeof article === 'string' && typeof ref === 'string'
      && /^(corpus|derived)\//.test(ref) && !ref.includes('\\') && !ref.split('/').includes('..')
      && Number.isSafeInteger(source.start) && Number.isSafeInteger(source.end)
      && source.start >= 0 && source.end > source.start);
    return { law: source.lawKey, ref, article, start: source.start, end: source.end };
  }));
  check(models.every(id => typeof id === 'string' && id.length > 0));
  return { laws: lawIndex, articles: articleIndex, models: index(models), measurements: { resources, ...bytes } };
}

type Index = ReturnType<typeof coverageIndex>;
export function coverageDiff(a: Index, b: Index): Coverage {
  function only<T>(x: Map<string, T>, y: Map<string, T>) {
    return [...x.keys()].filter(key => !y.has(key)).sort().map(key => x.get(key)!);
  }
  function diff<T>(x: Map<string, T>, y: Map<string, T>) {
    return { added: only(y, x), removed: only(x, y) };
  }
  return { baseline: a.measurements, candidate: b.measurements, laws: diff(a.laws, b.laws),
    articles: diff(a.articles, b.articles), models: diff(a.models, b.models) };
}

export function readCoverage(root: string, subject: Subject) {
  function both(name: string) {
    const bytes = fs.readFileSync(path.join(root, 'public', 'model-data', name));
    check(bytes.equals(fs.readFileSync(path.join(root, 'dist-web', 'model-data', name))));
    return bytes;
  }
  const manifest = both('resource-hashes.json');
  const inventory = readInventory(JSON.parse(manifest.toString()), {
    identity: subject.resources, upstreamCommit: subject.upstream,
  });
  check(isDeepStrictEqual(inventory.stats, subject.size) && inventory.applicationVersion === subject.application);
  function verified(name: string) {
    const bytes = both(name);
    const key = 'model-data/' + name;
    check(inventory.files[key]?.bytes === bytes.length
      && createHash('sha256').update(bytes).digest('hex') === inventory.hashes[key]);
    return bytes;
  }
  const laws: CorpusRegistry = JSON.parse(verified('corpus-registry.json').toString());
  const raw = verified('models-index.json');
  const models = parseModelsIndex(JSON.parse(raw.toString()));
  const pack: ScanTextPack = JSON.parse(gunzipSync(verified('search-packs/articles-text.json.gz')).toString());
  check(laws.format === 'sizhi-corpus-registry' && pack.format === 'sizhi-search-text-pack' && pack.kind === 'articles'
    && pack.count === pack.records.length && [laws, models, pack].every(x => x.upstreamCommit === subject.upstream));
  return coverageIndex(laws.laws, pack.records as ArticleTextRecord[], models.models.map(m => m.id), subject, {
    bytes: Object.values(inventory.files).reduce((sum, file) => sum + file.bytes, 0),
    modelIndexBytes: raw.length, manifestBytes: manifest.length,
  });
}

export function checkCoverage(diff: Coverage, a: Subject, b: Subject) {
  check(diff.baseline.resources === a.resources && diff.candidate.resources === b.resources);
  for (const stats of [diff.baseline, diff.candidate]) {
    check([stats.bytes, stats.modelIndexBytes, stats.manifestBytes].every(n => Number.isSafeInteger(n) && n > 0));
  }
  for (const key of ['laws', 'models', 'articles'] as const) {
    const { added, removed } = diff[key];
    const field = key === 'articles' ? 'articleRecords' : key;
    const before = a.size[field], after = b.size[field];
    check(Array.isArray(added) && Array.isArray(removed));
    if (before !== undefined && after !== undefined) {
      check(added.length <= after && removed.length <= before && added.length - removed.length === after - before);
    }
    const old = index<unknown>(removed);
    for (const id of index<unknown>(added).keys()) check(!old.has(id));
  }
}
