import { parseArticleNumber } from '../verify/citation.ts';
import { sharedLoad } from './shared-load.ts';
import type { ResourceSource } from './resource-source.ts';
import { joinRelPath } from './resource-source.ts';
import type { JsonValue, ModelBridge, ModelSpec, ModelSource, ModelSummary, ParamSpec, ResultSpec, RunResult } from './types.ts';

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
}

export interface ModelsIndexFile {
  format: 'sizhi-models-index';
  version: 1;
  upstreamCommit: string;
  specPacks: string[];
  models: ModelsIndexEntry[];
}

export type SpecPackExtra = {
  params: ParamSpec[];
  result: ResultSpec;
} & Partial<Omit<ModelSpec, 'params' | 'result'>>;

export function parseModelsIndex(raw: unknown): ModelsIndexFile {
  if (!raw || typeof raw !== 'object') throw new Error('models-index.json 格式不正确');
  const j = raw as Partial<ModelsIndexFile>;
  if (j.format !== 'sizhi-models-index' || !Array.isArray(j.models) || !Array.isArray(j.specPacks)) {
    throw new Error('models-index.json 格式不正确（期望 format=sizhi-models-index）');
  }
  return raw as ModelsIndexFile;
}

export function modelIndexEntryToSummary(e: ModelsIndexEntry): ModelSummary {
  return {
    id: e.id,
    name: e.id,
    lawId: e.lawId || '',
    ...(e.lawTitle !== undefined ? { lawTitle: e.lawTitle } : {}),
    article: e.article || '',
    paragraph: e.paragraph ?? '',
    edition: e.edition || '',
    supported: e.supported !== false,
    paramCount: e.paramCount ?? 0,
    quoteVerbatim: Boolean(e.quoteVerbatim),
    sourceStatus: e.sourceStatus ?? 'unverified',
    ...(e.quoteLocation ? { quoteLocation: e.quoteLocation }
      : e.sourceStatus === 'verified' ? { quoteLocation: { lawKey: e.lawId, lawTitle: e.lawTitle ?? e.lawId,
        edition: e.sourceEdition ?? e.edition, article: parseArticleNumber(e.article) } } : {}),
    ...(e.skipReason ? { skipReason: e.skipReason } : {}),
  };
}

export function matchesModelSummary(m: { id: string; lawId?: string; lawTitle?: string; article?: string; paragraph?: string }, filter?: { lawId?: string; text?: string }): boolean {
  if (filter?.lawId && m.lawId !== filter.lawId) return false;
  const q = filter?.text?.trim().toLowerCase() ?? '';
  if (!q) return true;
  return [m.id, m.lawId ?? '', m.lawTitle ?? '', String(m.article ?? ''), String(m.paragraph ?? '')].join(' ').toLowerCase().includes(q);
}

export interface IndexModelBridgeOptions {
  source: ResourceSource;
  dataBase?: string;
  runFn?: (modelId: string, args: JsonValue[]) => Promise<RunResult>;
  maxCachedSpecPacks?: number;
}

export class UnknownModelError extends Error {}

export class IndexModelBridge implements ModelBridge {
  private readonly source: ResourceSource;
  private readonly dataBase: string;
  private readonly runFn?: (modelId: string, args: JsonValue[]) => Promise<RunResult>;
  private readonly maxCachedSpecPacks: number;
  private specPackCache = new Map<number, Promise<Record<string, SpecPackExtra>>>();
  private resolvedSpecCache = new Map<string, ModelSpec>();

  constructor(opts: IndexModelBridgeOptions) {
    this.source = opts.source;
    this.dataBase = opts.dataBase ?? 'model-data';
    this.runFn = opts.runFn;
    this.maxCachedSpecPacks = opts.maxCachedSpecPacks ?? 16;
  }

  private dataPath(rel: string): string {
    return joinRelPath(this.dataBase, rel);
  }

  private readonly ensureIndex = sharedLoad(async () => {
    try {
      return parseModelsIndex(await this.source.readJson(this.dataPath('models-index.json')));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`加载 models-index.json 失败（请检查运行索引或离线包）：${msg}`, { cause: e });
    }
  });

  private readonly ensureEntryMap = sharedLoad(async () => {
    const idx = await this.ensureIndex();
    return new Map(idx.models.map((m) => [m.id, m]));
  });

  async listModels(filter?: { lawId?: string; text?: string; includeUnsupported?: boolean }): Promise<ModelSummary[]> {
    const idx = await this.ensureIndex();
    const out: ModelSummary[] = [];
    for (const e of idx.models) {
      if (!filter?.includeUnsupported && e.supported === false) continue;
      if (!matchesModelSummary(e, filter)) continue;
      out.push(modelIndexEntryToSummary(e));
    }
    return out;
  }

  async getUpstreamCommit(): Promise<string> {
    const idx = await this.ensureIndex();
    return idx.upstreamCommit || 'unknown';
  }

  private loadSpecPack(packIdx: number, file: string): Promise<Record<string, SpecPackExtra>> {
    const existing = this.specPackCache.get(packIdx);
    if (existing) {
      this.specPackCache.delete(packIdx);
      this.specPackCache.set(packIdx, existing);
      return existing;
    }
    const p = this.source.readJson(this.dataPath(file)).then((raw) => {
      if (!raw || typeof raw !== 'object' || typeof (raw as { models?: unknown }).models !== 'object') {
        throw new Error(`参数分包格式错误：${file}`);
      }
      return (raw as { models: Record<string, SpecPackExtra> }).models;
    });
    this.specPackCache.set(packIdx, p);
    if (this.specPackCache.size > this.maxCachedSpecPacks) {
      const oldestKey = this.specPackCache.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== packIdx) {
        this.specPackCache.delete(oldestKey);
      }
    }
    p.catch(() => {
      if (this.specPackCache.get(packIdx) === p) this.specPackCache.delete(packIdx);
    });
    return p;
  }

  async getModelSpec(modelId: string): Promise<ModelSpec> {
    const cached = this.resolvedSpecCache.get(modelId);
    if (cached) return cached;
    const idx = await this.ensureIndex();
    const map = await this.ensureEntryMap();
    const entry = map.get(modelId);
    if (!entry) throw new UnknownModelError(`未找到模型：${modelId}`);
    const packFile = idx.specPacks[entry.specPackIndex];
    if (!packFile) throw new Error(`模型缺少参数分包索引：${modelId}（specPackIndex=${entry.specPackIndex}）`);
    const pack = await this.loadSpecPack(entry.specPackIndex, packFile);
    const extra = pack[modelId];
    if (!extra) throw new Error(`参数分包 ${packFile} 中未找到模型：${modelId}`);
    if (!Array.isArray(extra.params) || extra.params.length !== entry.paramCount) {
      throw new Error(`参数分包 ${packFile} 的签名与运行目录不一致`);
    }
    const summary = modelIndexEntryToSummary(entry);
    const dot = modelId.lastIndexOf('.');
    const moduleName = extra.module || (dot > 0 ? modelId.slice(0, dot) : modelId);
    const fullSpec: ModelSpec = {
      ...summary,
      ...extra,
      id: modelId,
      module: moduleName,
      name: modelId,
      quote: typeof extra.quote === 'string' ? extra.quote : '',
      conclusion: typeof extra.conclusion === 'string' ? extra.conclusion : '',
      precomputeMode: extra.precomputeMode || (entry.supported !== false ? 'sample' : 'unsupported'),
      params: Array.isArray(extra.params) ? extra.params : [],
      result: extra.result || { kind: 'other', typeLabel: 'unknown' },
    };
    this.resolvedSpecCache.set(modelId, fullSpec);
    return fullSpec;
  }

  async run(modelId: string, args: JsonValue[]): Promise<RunResult> {
    if (this.runFn) return this.runFn(modelId, args);
    return {
      status: 'error',
      message: '当前桥仅提供模型目录与签名查询，模型计算须使用共享 WasmModelBridge 执行',
      engine: 'wasm',
      exhaustive: false,
    };
  }
}
