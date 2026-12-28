// Pure remote runtime core: works with ANY ResourceSource (Fetch/Memory/HashVerifying/Custom) — zero node:* imports.

import { inventoryPath, readInventory, type Inventory } from '../lib/resources/manifest.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { normalizeRelPath } from '../lib/bridge/resource-source.ts';
import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import type { JsonValue, ModelBridge, ModelSpec, ModelSummary, RunResult } from '../lib/bridge/types.ts';
import type { CorpusBundle, QuoteInput } from '../lib/verify/types.ts';
import type { CorpusPackResolver } from '../lib/verify/citation.ts';
import {
  getModelSpecUseCase, listModelsUseCase, runModelUseCase, selfCheckUseCase, verifyQuoteUseCase,
} from '../lib/app/usecases.ts';
import type { SelfCheckReport } from '../lib/selfcheck/types.ts';
import { WasmModelBridge, type WasmGlueLoader } from './wasm-model-bridge.ts';
import { IndexModelBridge } from '../lib/bridge/index-model-bridge.ts';
import { createCorpusResolverFromSource, loadCorpusBundleFromSource } from './corpus-resolver.ts';

export type Sha256AsyncFn = (bytes: Uint8Array) => Promise<string>;

async function defaultSubtleSha256(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('当前环境缺少 crypto.subtle，请通过 sha256 注入哈希函数');
  const digest = await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface HashVerifyingMemorySourceOptions {
  inner: ResourceSource;
  sha256?: Sha256AsyncFn;
  maxCachedBytes?: number;
}

/**
 * In-memory caching ResourceSource that verifies SHA-256 of downloaded files against
 * model-data/resource-hashes.json on first read and never touches local disk.
 */
export class HashVerifyingMemorySource implements ResourceSource {
  readonly name: string;
  readonly inner: ResourceSource;
  private readonly sha256: Sha256AsyncFn;
  private readonly maxCachedBytes: number;
  private byteCache = new Map<string, Promise<Uint8Array>>();
  private hashesPromise: Promise<Inventory> | null = null;

  constructor(opts: HashVerifyingMemorySourceOptions) {
    this.inner = opts.inner;
    this.sha256 = opts.sha256 || defaultSubtleSha256;
    this.maxCachedBytes = opts.maxCachedBytes ?? 48;
    this.name = `hash-mem(${opts.inner.name})`;
  }

  private ensureHashes(): Promise<Inventory> {
    if (!this.hashesPromise) {
      const pending = this.inner.readJson(inventoryPath).then(raw => readInventory(raw));
      this.hashesPromise = pending;
      pending.catch(() => { if (this.hashesPromise === pending) this.hashesPromise = null; });
    }
    return this.hashesPromise;
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const norm = normalizeRelPath(relPath);
    const cached = this.byteCache.get(norm);
    if (cached) {
      this.byteCache.delete(norm);
      this.byteCache.set(norm, cached);
      return cached;
    }
    const p = (async () => {
      const target = await this.ensureHashes();
      if (norm === inventoryPath) return new TextEncoder().encode(JSON.stringify(target));
      const expected = target.hashes[norm];
      if (!expected || !Object.hasOwn(target.files, norm)) throw new Error(`清单未声明资源 ${norm}`);
      const bytes = await this.inner.readBytes(norm);
      if (expected) {
        const actual = await this.sha256(bytes);
        if (target.files[norm].bytes !== bytes.byteLength || actual !== expected) {
          throw new Error(`CDN 资源 SHA-256 校验失败（fail-closed）：${norm}，期望 ${expected}，实际 ${actual}`);
        }
      }
      return bytes;
    })();
    this.byteCache.set(norm, p);
    if (this.byteCache.size > this.maxCachedBytes) {
      const oldest = this.byteCache.keys().next().value;
      if (oldest !== undefined && oldest !== norm) this.byteCache.delete(oldest);
    }
    p.catch(() => {
      if (this.byteCache.get(norm) === p) this.byteCache.delete(norm);
    });
    return p;
  }

  async readJson(relPath: string): Promise<unknown> {
    const bytes = await this.readBytes(relPath);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  }
}

export interface RemoteRuntimeCoreOptions {
  resources: ResourceSource;
  loadGlue: WasmGlueLoader;
}

export interface RemoteRuntimeClient {
  resources: ResourceSource;
  bridge: ModelBridge;
  logicEval: LogicEvalFn;
  corpus: CorpusBundle;
  corpusResolver: CorpusPackResolver;
  upstreamCommit: string;
  listModels(query?: { text?: string; lawId?: string; includeUnsupported?: boolean; limit?: number }): Promise<ModelSummary[]>;
  getModelSpec(modelId: string): Promise<ModelSpec>;
  run(modelId: string, args: JsonValue[]): Promise<RunResult>;
  selfCheck(request: unknown): Promise<SelfCheckReport>;
  verifyQuote(quotes: QuoteInput[]): ReturnType<typeof verifyQuoteUseCase>;
}

export async function createRemoteRuntimeCore(opts: RemoteRuntimeCoreOptions): Promise<RemoteRuntimeClient> {
  const { resources } = opts;
  const indexBridge = new IndexModelBridge({ source: resources, dataBase: 'model-data' });
  const bridge = new WasmModelBridge({
    resources,
    metadata: indexBridge,
    dataBase: 'model-data',
    wasmBase: 'wasm',
    maxCachedPacks: 8,
    loadGlue: opts.loadGlue,
  });
  const logicEval = bridge.logicEval();
  const [corpus, corpusResolver] = await Promise.all([
    loadCorpusBundleFromSource(resources, 'model-data'),
    createCorpusResolverFromSource(resources, 'model-data'),
  ]);
  const deps = { bridge, logicEval, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit };

  return {
    resources,
    bridge,
    logicEval,
    corpus,
    corpusResolver,
    upstreamCommit: corpus.upstreamCommit,
    listModels: async (query = {}) => {
      const list = await listModelsUseCase(deps, query);
      return query.limit && query.limit > 0 ? list.slice(0, query.limit) : list;
    },
    getModelSpec: (modelId) => getModelSpecUseCase(deps, modelId),
    run: (modelId, args) => runModelUseCase(deps, modelId, args),
    selfCheck: (request) => selfCheckUseCase(deps, request),
    verifyQuote: (quotes) => verifyQuoteUseCase(deps, quotes),
  };
}
