import { canonicalKey } from './json-key.ts';
import type { JsonValue, ModelBridge, ModelSpec, ModelSummary, PrecomputeFile, ResultSpec, ParamSpec, RunResult } from './types.ts';

export interface StaticDataSource {
  manifestUrl: string;
  fetchJson: (url: string) => Promise<unknown>;
}

interface ManifestShape {
  format: string;
  upstreamCommit: string;
  lawFiles: { lawId: string; file: string; count: number }[];
  models: ModelSpec[];
  specPacks?: string[];
  modelToSpecPack?: Record<string, number>;
}

interface LawCache {
  map: Map<string, JsonValue>;
  meta: Map<string, { exhaustive: boolean; mode: 'exhaustive' | 'sample' }>;
}

export class StaticRunner implements ModelBridge {
  private manifest: ManifestShape | null = null;
  private lawCache = new Map<string, LawCache>();
  private source: StaticDataSource;
  private modelsIndex = new Map<string, ModelSpec>();
  private resolvedSpecCache = new Map<string, ModelSpec>();
  private specPackCache = new Map<number, Record<string, { params: ParamSpec[]; result: ResultSpec }>>();

  constructor(source: StaticDataSource) {
    this.source = source;
  }

  private resolveUrl(file: string): string {
    const base = this.source.manifestUrl;
    if (base.startsWith('http://') || base.startsWith('https://')) {
      return new URL(file, base).toString();
    }
    const slash = base.lastIndexOf('/');
    return (slash >= 0 ? base.slice(0, slash + 1) : '') + file;
  }

  private async ensureManifest(): Promise<ManifestShape> {
    if (this.manifest) return this.manifest;
    const raw = (await this.source.fetchJson(this.source.manifestUrl)) as ManifestShape;
    if (!raw || raw.format !== 'rule-sandbox-manifest' || !Array.isArray(raw.models)) {
      throw new Error('模型清单格式不正确');
    }
    this.manifest = raw;
    this.modelsIndex = new Map(raw.models.map((m) => [m.id, m]));
    return raw;
  }

  private async ensureLawFile(lawId: string): Promise<LawCache> {
    const existing = this.lawCache.get(lawId);
    if (existing) return existing;
    const manifest = await this.ensureManifest();
    const entry = manifest.lawFiles.find((f) => f.lawId === lawId);
    const combined = new Map<string, JsonValue>();
    const meta = new Map<string, { exhaustive: boolean; mode: 'exhaustive' | 'sample' }>();
    if (entry) {
      const raw = (await this.source.fetchJson(this.resolveUrl(entry.file))) as PrecomputeFile;
      if (!raw || raw.format !== 'rule-sandbox-precompute' || typeof raw.models !== 'object') {
        throw new Error(`预计算数据文件格式错误：${entry.file}`);
      }
      for (const [modelId, payload] of Object.entries(raw.models)) {
        meta.set(modelId, { exhaustive: Boolean(payload.exhaustive), mode: payload.mode });
        for (const item of payload.entries) {
          combined.set(`${modelId}::${canonicalKey(item.args)}`, item.result);
        }
      }
    }
    const cache = { map: combined, meta };
    this.lawCache.set(lawId, cache);
    return cache;
  }

  async listModels(filter?: { lawId?: string; text?: string; includeUnsupported?: boolean }): Promise<ModelSummary[]> {
    const manifest = await this.ensureManifest();
    const q = filter?.text?.trim().toLowerCase() ?? '';
    return manifest.models.filter((m) => {
      if (!filter?.includeUnsupported && m.supported === false) return false;
      if (filter?.lawId && m.lawId !== filter.lawId) return false;
      if (!q) return true;
      return [m.id, m.name, m.lawTitle ?? '', m.article, m.quote, m.conclusion].join(' ').toLowerCase().includes(q);
    });
  }

  async getModelSpec(modelId: string): Promise<ModelSpec> {
    const manifest = await this.ensureManifest();
    const spec = this.modelsIndex.get(modelId);
    if (!spec) throw new Error(`未找到模型：${modelId}`);
    if (Array.isArray(spec.params)) return spec;
    const cached = this.resolvedSpecCache.get(modelId);
    if (cached) return cached;
    const packIdx = manifest.modelToSpecPack ? manifest.modelToSpecPack[modelId] : undefined;
    const packFile = packIdx !== undefined && manifest.specPacks ? manifest.specPacks[packIdx] : undefined;
    if (packIdx === undefined || !packFile) throw new Error(`模型缺少参数分包索引：${modelId}`);
    let pack = this.specPackCache.get(packIdx);
    if (!pack) {
      const raw = (await this.source.fetchJson(this.resolveUrl(packFile))) as { models?: Record<string, { params: ParamSpec[]; result: ResultSpec }> };
      if (!raw || typeof raw.models !== 'object') throw new Error(`参数分包格式错误：${packFile}`);
      pack = raw.models;
      this.specPackCache.set(packIdx, pack);
    }
    const extra = pack[modelId];
    if (!extra) throw new Error(`参数分包 ${packFile} 中未找到模型：${modelId}`);
    const fullSpec: ModelSpec = { ...spec, params: extra.params, result: extra.result };
    this.resolvedSpecCache.set(modelId, fullSpec);
    return fullSpec;
  }

  async run(modelId: string, args: JsonValue[]): Promise<RunResult> {
    await this.ensureManifest();
    const summary = this.modelsIndex.get(modelId);
    if (!summary) return { status: 'error', message: `未找到模型：${modelId}`, engine: 'precompute', exhaustive: false };
    const cache = await this.ensureLawFile(summary.lawId);
    const key = `${modelId}::${canonicalKey(args)}`;
    if (!cache.map.has(key)) {
      return { status: 'not-in-precompute', engine: 'precompute', exhaustive: false, message: '该输入不在当前预计算数据范围内' };
    }
    const info = cache.meta.get(modelId);
    return { status: 'ok', result: cache.map.get(key)!, engine: 'precompute', exhaustive: Boolean(info?.exhaustive) };
  }
}
