import { pendingDownload } from '../lib/resources/network.ts';
import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import { makeWasmLogicEvalFn } from '../lib/bridge/logic-eval.ts';
import type { ModelBridge, ModelSpec, ModelSummary, JsonValue, RunResult } from '../lib/bridge/types.ts';
import { joinRelPath, type ResourceSource } from '../lib/bridge/resource-source.ts';
import type { EmscriptenBridgeModule, WasmModuleFactory, WasmPackEntry, WasmPackIndexFile } from '../lib/bridge/wasm-module.ts';
import { IndexModelBridge } from '../lib/bridge/index-model-bridge.ts';

export type WasmGlueLoader = (mjsRelPath: string, pack: WasmPackEntry) => Promise<WasmModuleFactory>;

export interface SharedWasmModelBridgeOptions {
  resources: ResourceSource;
  metadata?: ModelBridge;
  dataBase?: string;
  wasmBase?: string;
  loadGlue: WasmGlueLoader;
  maxCachedPacks?: number;
}

export function callModelOnModule(mod: EmscriptenBridgeModule, modelId: string, argsJson: string): string {
  const ptr = Number(mod.ccall('bridge_call_c', 'number', ['string', 'string'], [modelId, argsJson]));
  if (!ptr) return JSON.stringify({ ok: false, error: 'WASM 返回空指针' });
  try {
    return mod.UTF8ToString(ptr);
  } finally {
    mod._bridge_free_c(ptr);
  }
}

/** The native and WASM bridges share exactly the same tagged failures. */
export function runInputError(tag: unknown): Pick<RunResult, 'inputError'> {
  return tag === 'formula' || tag === 'constraint' ? { inputError: tag } : {};
}

export function parseWasmRunOutput(rawStr: string): RunResult {
  let parsed: { ok?: boolean; result?: JsonValue; error?: string; inputError?: unknown };
  try {
    parsed = JSON.parse(rawStr) as { ok?: boolean; result?: JsonValue; error?: string; inputError?: unknown };
  } catch {
    return { status: 'error', message: `WASM 返回非 JSON：${rawStr.slice(0, 120)}`, engine: 'wasm', exhaustive: false };
  }
  if (!parsed.ok) {
    return { status: 'error', ...runInputError(parsed.inputError), message: parsed.error || 'WASM 模型执行返回错误', engine: 'wasm', exhaustive: false };
  }
  return { status: 'ok', result: parsed.result, engine: 'wasm', exhaustive: false };
}

export class WasmModelBridge implements ModelBridge {
  readonly resources: ResourceSource;
  private readonly meta: ModelBridge;
  private readonly metadata?: IndexModelBridge;
  private readonly wasmBase: string;
  private readonly loadGlue: WasmGlueLoader;
  private readonly maxCachedPacks: number;
  private indexPromise: Promise<WasmPackIndexFile> | null = null;
  private packCache = new Map<number, Promise<EmscriptenBridgeModule>>();
  private logicEvalFn: LogicEvalFn | null = null;

  constructor(opts: SharedWasmModelBridgeOptions) {
    this.resources = opts.resources;
    this.wasmBase = opts.wasmBase ?? 'wasm';
    this.loadGlue = opts.loadGlue;
    this.maxCachedPacks = opts.maxCachedPacks ?? 8;
    if (opts.metadata) {
      this.meta = opts.metadata;
      this.metadata = opts.metadata instanceof IndexModelBridge ? opts.metadata : undefined;
    } else {
      const idx = new IndexModelBridge({
        source: opts.resources,
        dataBase: opts.dataBase ?? 'model-data',
      });
      this.meta = idx;
      this.metadata = idx;
    }
  }

  loadPackIndex(): Promise<WasmPackIndexFile> {
    if (!this.indexPromise) {
      const p = this.resources.readJson(joinRelPath(this.wasmBase, 'wasm-packs.json')).then((raw) => {
        const j = raw as { packs?: WasmPackEntry[]; modelToPack?: Record<string, number>; upstreamCommit?: string };
        if (j && Array.isArray(j.packs) && j.packs.length > 0) {
          return { packs: j.packs, modelToPack: j.modelToPack || null, upstreamCommit: j.upstreamCommit };
        }
        throw new Error('wasm-packs.json 缺少有效的 WASM 分包目录');
      });
      this.indexPromise = p;
      p.catch(() => { if (this.indexPromise === p) this.indexPromise = null; });
    }
    return this.indexPromise;
  }

  getPackModule(packIndex = 0): Promise<EmscriptenBridgeModule> {
    const existing = this.packCache.get(packIndex);
    if (existing) {
      this.packCache.delete(packIndex);
      this.packCache.set(packIndex, existing);
      return existing;
    }
    const p = (async () => {
      const idx = await this.loadPackIndex();
      const entry = idx.packs[packIndex];
      if (!entry) throw new Error('wasm-packs.json 中没有可用分包');
      const factory = await this.loadGlue(entry.mjs, entry);
      const wasmBytes = await this.resources.readBytes(joinRelPath(this.wasmBase, entry.wasm || 'bridge_models.wasm'));
      const instance = await factory({
        wasmBinary: wasmBytes,
        locateFile: (file: string) => file,
      });
      if (typeof instance._bridge_init_c === 'function' && instance._bridge_init_c() !== 1) {
        throw new Error(`WASM 模型分包 ${entry.mjs} 初始化失败（_bridge_init_c 未返回 1）`);
      }
      return instance;
    })();
    this.packCache.set(packIndex, p);
    if (this.packCache.size > this.maxCachedPacks) {
      const oldestKey = this.packCache.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== packIndex) this.packCache.delete(oldestKey);
    }
    p.catch(() => {
      if (this.packCache.get(packIndex) === p) this.packCache.delete(packIndex);
    });
    return p;
  }

  listModels(filter?: { lawId?: string; text?: string; includeUnsupported?: boolean }): Promise<ModelSummary[]> {
    return this.meta.listModels(filter);
  }

  getModelSpec(modelId: string): Promise<ModelSpec> {
    return this.meta.getModelSpec(modelId);
  }

  async getCatalogVersion() { return this.meta.getCatalogVersion?.(); }

  async getUpstreamCommit(): Promise<string> {
    if (this.metadata) return this.metadata.getUpstreamCommit();
    const idx = await this.loadPackIndex();
    return idx.upstreamCommit || 'unknown';
  }

  async resolvePackIndex(modelId: string): Promise<number | null> {
    const idx = await this.loadPackIndex();
    if (idx.modelToPack && Object.prototype.hasOwnProperty.call(idx.modelToPack, modelId)) {
      return Number(idx.modelToPack[modelId]);
    }
    if (idx.packs.length === 1) return 0;
    return null;
  }

  async run(modelId: string, args: JsonValue[]): Promise<RunResult> {
    try {
      const pi = await this.resolvePackIndex(modelId);
      if (pi === null) {
        return {
          status: 'error',
          message: `模型 ${modelId} 未编入 WASM 可算分包（或不在当前可算目录中）`,
          engine: 'wasm',
          exhaustive: false,
        };
      }
      const mod = await this.getPackModule(pi);
      return parseWasmRunOutput(callModelOnModule(mod, modelId, JSON.stringify(args)));
    } catch (e) {
      if (pendingDownload(e)) throw e;
      return {
        status: 'error',
        message: e instanceof Error ? e.message : String(e),
        engine: 'wasm',
        exhaustive: false,
      };
    }
  }

  logicEval(): LogicEvalFn {
    if (!this.logicEvalFn) {
      this.logicEvalFn = async (logic, results) => {
        const mod = await this.getPackModule(0);
        return makeWasmLogicEvalFn(mod)(logic, results);
      };
    }
    return this.logicEvalFn;
  }
}
