import { nodeProofReceipts } from '../adapters/node-proof-receipt.ts';
import type { ProofControl } from '../lib/selfcheck/dependence-proof.ts';
import { RequestInputError } from './request-schema.ts';
import type { ModelBridge, ModelSpec } from '../lib/bridge/types.ts';
import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import type { CorpusBundle } from '../lib/verify/types.ts';
import type { CatalogOptions } from '../adapters/node-catalog-source.ts';
import type { HostResources, GlueRegistry, BridgeOptions } from './contracts.ts';
import { installedRuntime } from './runtime-binding.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
// Shared Node runtime for CLI, MCP server and local HTTP server.
// Default model runs use shared WasmModelBridge over ResourceSource; metadata uses IndexModelBridge
// (models-index.json + spec-packs only, never fat manifest/catalog/precompute files).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StaticRunner } from '../lib/bridge/static-runner.ts';
import { IndexModelBridge } from '../lib/bridge/index-model-bridge.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import { runInputError, WasmModelBridge } from '../adapters/wasm-model-bridge.ts';
import os from 'node:os';
import { installedOverlay } from '../adapters/node-components.ts';
import { CatalogSource } from '../adapters/node-catalog-source.ts';
import { isOffline, withProofAccess } from '../adapters/node-network.ts';
import { inventoryPath } from '../lib/resources/manifest.ts';
import { LocalFsSource } from '../adapters/node-resource-sources.ts';
import { buildCorpusResolverFromRegistry, createCorpusResolverFromSource, loadCorpusBundleFromSource } from '../adapters/corpus-resolver.ts';

import { DEFAULT_PUBLIC_BASE_URL } from '../lib/bridge/defaults.ts';
export { DEFAULT_PUBLIC_BASE_URL };

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadCorpusBundle(root = REPO_ROOT): CorpusBundle {
  const p = path.join(root, 'public/model-data/corpus-bundle.json');
  if (!fs.existsSync(p)) throw new Error('缺少 public/model-data/corpus-bundle.json，请先运行 npm run build:models 或 npm run fetch:artifacts');
  const bundle = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!bundle || bundle.format !== 'rule-sandbox-corpus-bundle' || !Array.isArray(bundle.files)) {
    throw new Error('corpus-bundle.json 格式不正确');
  }
  return bundle;
}

const corpusResolverCache = new Map<string, ReturnType<typeof buildCorpusResolverFromRegistry>>();

export function loadNodeCorpusResolver(root = REPO_ROOT) {
  if (corpusResolverCache.has(root)) return corpusResolverCache.get(root)!;
  const localPublic = new LocalFsSource(path.join(root, 'public'));
  const regPath = path.join(root, 'public/model-data/corpus-registry.json');
  if (!fs.existsSync(regPath)) {
    throw new Error('缺少全语料注册表 public/model-data/corpus-registry.json，请先运行 npm run fetch:artifacts 或 npm run build:models');
  }
  const registry = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  const resolver = buildCorpusResolverFromRegistry(registry, (rel) => localPublic.readJson(rel), 'model-data');
  corpusResolverCache.set(root, resolver);
  return resolver;
}

export async function loadNodeCorpusResolverAsync(resources: HostResources, dataBase = 'model-data') {
  return createCorpusResolverFromSource(resources, dataBase);
}

const indexBridgeCache = new Map<string, IndexModelBridge>();

export function getNodeIndexBridge(root = REPO_ROOT, resources: HostResources | null = null) {
  if (!resources && indexBridgeCache.has(root)) return indexBridgeCache.get(root)!;
  const bridge = new IndexModelBridge({
    source: resources || new LocalFsSource(path.join(root, 'public')),
    dataBase: 'model-data',
  });
  if (!resources) indexBridgeCache.set(root, bridge);
  return bridge;
}

export function listCatalogModels(filter: Parameters<ModelBridge['listModels']>[0] = {}, root = REPO_ROOT) {
  return getNodeIndexBridge(root).listModels({
    text: filter.text,
    lawId: filter.lawId,
    includeUnsupported: Boolean(filter.includeUnsupported),
  });
}

// Developer-only precompute table runner (reads qa-data/, never part of default web/CLI runtime).
export function loadStaticBridge(root = REPO_ROOT): ModelBridge {
  const qaDir = path.join(root, 'qa-data');
  const manifestPath = path.join(qaDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('缺少开发者预计算资源 qa-data/manifest.json。precompute 模式仅限开发者验收使用（运行 npm run build:models 或 npm run fetch:artifacts -- --include-qa）；默认自证/试算请使用 wasm 引擎（不依赖 qa-data）。');
  }
  const inner = new StaticRunner({
    manifestUrl: manifestPath,
    fetchJson: async (url) => JSON.parse(fs.readFileSync(String(url), 'utf8')),
  });
  return {
    listModels: (filter) => inner.listModels(filter),
    async getModelSpec(modelId) {
      try {
        return await inner.getModelSpec(modelId);
      } catch (e) {
        const catPath = path.join(qaDir, 'catalog.json');
        if (fs.existsSync(catPath)) {
          const cat: { models?: ModelSpec[] } = JSON.parse(fs.readFileSync(catPath, 'utf8'));
          const hit = (cat.models || []).find((m) => m.id === modelId);
          if (hit) return hit;
        }
        throw e;
      }
    },
    run: (modelId, args) => inner.run(modelId, args),
  };
}

function nativeBinPath(root: string) {
  const p = path.join(root, '.cache/bridge/bin/bridge_native');
  if (!fs.existsSync(p)) throw new Error(`找不到原生桥接可执行文件：${p}，请先运行 npm run build:models（原生桥仅用于 CI/开发对拍）`);
  return p;
}

function getNativeBridge(root = REPO_ROOT): ModelBridge {
  const indexBridge = getNodeIndexBridge(root);
  return {
    listModels: (filter) => indexBridge.listModels(filter),
    getModelSpec: (id) => indexBridge.getModelSpec(id),
    async run(modelId, args) {
      const bin = nativeBinPath(root);
      try {
        const out = execFileSync(bin, ['--eval', modelId, JSON.stringify(args)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        const parsed = JSON.parse(out.trim());
        if (!parsed.ok) return { status: 'error', ...runInputError(parsed.inputError), message: parsed.error || '原生模型执行报错', engine: 'native', exhaustive: false };
        return { status: 'ok', result: parsed.result, engine: 'native', exhaustive: false };
      } catch (e) {
        return { status: 'error', message: String(e instanceof Error ? ('stdout' in e && e.stdout) || e.message : e), engine: 'native', exhaustive: false };
      }
    },
  };
}

async function materializeMjsLocalPath(resources: HostResources, mjsRelPath: string, root: string) {
  if (typeof resources.materializeFile === 'function') {
    return resources.materializeFile(joinRelPath('wasm', mjsRelPath));
  }
  const bytes = await resources.readBytes(joinRelPath('wasm', mjsRelPath));
  const digest = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const dir = path.join(root, '.cache/sizhi-node-glue');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${path.basename(mjsRelPath, '.mjs')}-${digest}.mjs`);
  if (!fs.existsSync(out)) {
    const tmp = `${out}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, out);
  }
  return out;
}

const wasmBridgesBySource = new WeakMap<HostResources, Promise<WasmModelBridge>>();
const keyedWasmBridges = new Map<string, Promise<WasmModelBridge>>();
const httpSourceCache = new Map<string, CatalogSource>();
const localFsSourceCache = new Map<string, LocalFsSource>();
let bundledGlueRegistry: GlueRegistry | null = null;

export function setBundledGlueRegistry(reg: GlueRegistry | null) {
  bundledGlueRegistry = reg;
}

function getLocalFsSource(dir: string) {
  const abs = path.resolve(dir);
  if (!localFsSourceCache.has(abs)) localFsSourceCache.set(abs, new LocalFsSource(abs));
  return localFsSourceCache.get(abs)!;
}

export function resourceCacheDir(explicit?: string) {
  return path.resolve(explicit || process.env.SIZHI_CACHE_DIR || path.join(os.homedir(), '.cache/sizhi/http-cache'));
}

export function resolveNodeResourceSource(root = REPO_ROOT, opts: BridgeOptions = {}): HostResources {
  if (opts.resources) return opts.resources;
  const offline = isOffline(opts.offline);
  const explicitDir = opts.resourcesDir || process.env.SIZHI_RESOURCES_DIR;
  const runtime = installedRuntime();
  const candidates = explicitDir ? [explicitDir] : runtime ? [path.join(runtime.dir, 'resources')] : [
    path.join(path.dirname(process.execPath), 'resources'),
    path.join(path.dirname(process.execPath), '..', 'resources'),
    path.join(path.dirname(process.execPath), '..', 'share', 'sizhi', 'resources'),
    path.join(root, 'resources'),
    path.join(root, 'public'),
  ];
  let localDir;
  if (!opts.forceHttp) {
    for (const candidate of candidates) {
      const dir = path.resolve(candidate);
      if (fs.existsSync(path.join(dir, inventoryPath))) { localDir = dir; break; }
      // An unversioned developer directory must never be mixed with a different release.
      if (!runtime && fs.existsSync(path.join(dir, 'model-data/models-index.json'))) return getLocalFsSource(dir);
    }
  }
  const baseUrl = opts.baseUrl || process.env.SIZHI_BASE_URL || DEFAULT_PUBLIC_BASE_URL;
  const cacheDir = resourceCacheDir(opts.cacheDir);
  const source: CatalogOptions = { localDir, baseUrl, cacheDir, offline, identity: opts.identity ?? runtime?.target.identity,
    trackUsage: localDir !== path.join(root, 'public') || Boolean(opts.cacheDir || process.env.SIZHI_CACHE_DIR) };
  const key = JSON.stringify([source, opts.cacheDir ?? null, opts.installDir ?? null, process.env.SIZHI_SEARCH_SQLITE_DIR ?? null]);
  source.overlay = installedOverlay(opts);
  if (runtime) source.target = runtime.target;
  if (opts.prompt || opts.fetchFn || opts.bypassCache) return new CatalogSource({ ...source, prompt: opts.prompt, fetchFn: opts.fetchFn });
  if (!httpSourceCache.has(key)) httpSourceCache.set(key, new CatalogSource(source));
  return httpSourceCache.get(key)!;
}

export function getNodeWasmBridge(root = REPO_ROOT, opts: BridgeOptions = {}) {
  const resources = resolveNodeResourceSource(root, opts);
  const key = opts.cacheKey;
  const cached = key ? keyedWasmBridges.get(key) : wasmBridgesBySource.get(resources);
  if (!opts.bypassCache && cached) return cached;
  const promise = (async () => {
    const indexBridge = opts.indexBridge || new IndexModelBridge({ source: resources, dataBase: 'model-data' });
    return new WasmModelBridge({
      resources,
      metadata: indexBridge,
      wasmBase: 'wasm',
      maxCachedPacks: opts.maxCachedPacks ?? 8,
      loadGlue: async (mjsRel) => {
        const reg = opts.glueRegistry || bundledGlueRegistry;
        if (reg && reg[mjsRel]) return reg[mjsRel];
        if (opts.glueLoader) return opts.glueLoader(mjsRel);
        if (resources instanceof CatalogSource) {
          const bytes = await resources.readBytes(joinRelPath('wasm', mjsRel));
          const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(bytes).toString('base64');
          return (await import(moduleUrl)).default;
        }
        const mjsPath = await materializeMjsLocalPath(resources, mjsRel, root);
        const mod = await import(pathToFileURL(mjsPath).href);
        return mod.default;
      },
    });
  })();
  if (!opts.bypassCache) {
    if (key) keyedWasmBridges.set(key, promise);
    else wasmBridgesBySource.set(resources, promise);
    promise.catch(() => {
      if (key) {
        if (keyedWasmBridges.get(key) === promise) keyedWasmBridges.delete(key);
      } else if (wasmBridgesBySource.get(resources) === promise) wasmBridgesBySource.delete(resources);
    });
  }
  return promise;
}

// A long-lived host keeps one set of independent loaders per resource source.
// Constructing the bridge reads neither the model index nor any WASM bytes.
export function createNodeRuntime(engine = 'wasm', root = REPO_ROOT, opts: BridgeOptions = {}) {
  const source = sharedLoad(() => resolveNodeResourceSource(root, opts));
  const options = sharedLoad(async () => engine === 'wasm' ? { ...opts, resources: await source() } : {});
  const getModels = sharedLoad(async () => ({ bridge: await getNodeBridge(engine, root, await options()) }));
  const getBundle = sharedLoad(async () => engine === 'wasm'
    ? loadCorpusBundleFromSource(await source()) : loadCorpusBundle(root));
  const getResolver = sharedLoad(async () => engine === 'wasm'
    ? createCorpusResolverFromSource(await source()) : loadNodeCorpusResolver(root));
  const getQuotes = sharedLoad(async () => {
    const [{ bridge }, corpus, corpusResolver] = await Promise.all([getModels(), getBundle(), getResolver()]);
    return { bridge, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit };
  });
  const useProof = opts.dependenceProof ?? (process.env.SIZHI_DEPENDENCE_PROOF === 'auto');
  const proofHost = sharedLoad(async () => (await import('../adapters/node-proof.ts')).nodeProofHost(await source()));
  const selected = { host: proofHost, access: withProofAccess, receipts: nodeProofReceipts };
  const getDeps = sharedLoad(async () => ({
    ...(useProof ? { dependenceProof: selected } : {}),
    ...await getQuotes(), logicEval: getNodeLogicEval(engine, root, await options()),
  }));
  function forRequest<T>(load: () => Promise<T>, enabled?: boolean,
    proof: Pick<ProofControl, 'mode' | 'resume' | 'signal' | 'progress' | 'receipts'> = {}) {
    const specified = !!proof.mode || proof.resume !== undefined;
    if (enabled === false && specified) throw new RequestInputError('关闭消元证明时不能指定证明批次或续跑。');
    const on = enabled ?? (useProof || specified);
    const mode = proof.mode ?? (proof.resume !== undefined ? 'all' : 'batch');
    return async () => ({ ...await load(), dependenceProof: on ? { ...selected, ...proof, mode } : undefined });
  }
  return { getModels, getQuotes, getDeps, forRequest };
}

export function getNodeRuntimeDeps(engine = 'wasm', root = REPO_ROOT, opts: BridgeOptions = {}) {
  return createNodeRuntime(engine, root, opts).getDeps();
}

const nativeBridgeCache = new Map<string, ModelBridge>();
const staticBridgeCache = new Map<string, ModelBridge>();

export async function getNodeBridge(engine = 'wasm', root = REPO_ROOT, opts: BridgeOptions = {}) {
  if (engine === 'precompute') {
    const key = path.resolve(root);
    if (!staticBridgeCache.has(key)) staticBridgeCache.set(key, loadStaticBridge(key));
    return staticBridgeCache.get(key)!;
  }
  if (engine === 'native') {
    const key = path.resolve(root);
    if (!nativeBridgeCache.has(key)) nativeBridgeCache.set(key, getNativeBridge(key));
    return nativeBridgeCache.get(key)!;
  }
  if (engine !== 'wasm') throw new Error(`未知模型引擎：${engine}（支持 wasm / native / 开发者 precompute）`);
  return getNodeWasmBridge(root, opts);
}

const logicCache = new Map<string, LogicEvalFn>();

export function getNodeLogicEval(engine = 'wasm', root = REPO_ROOT, opts: BridgeOptions = {}): LogicEvalFn {
  if (engine === 'wasm') {
    return async (logic, results) => {
      const bridge = await getNodeWasmBridge(root, opts);
      return bridge.logicEval()(logic, results);
    };
  }
  if (engine === 'native') {
    const key = `${root}::native-logic`;
    if (logicCache.has(key)) return logicCache.get(key)!;
    const fn: LogicEvalFn = async (logic, results) => {
      const bin = nativeBinPath(root);
      const out = execFileSync(bin, ['--logic', JSON.stringify(logic), JSON.stringify(results)], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      const parsed = JSON.parse(out.trim());
      if (!parsed.ok) throw new Error(parsed.error || '原生 Lean 公式求值报错');
      return parsed.result;
    };
    logicCache.set(key, fn);
    return fn;
  }
  throw new Error(`logicEval 不支持的引擎：${engine}（支持 wasm / native）`);
}

export const PARAM_FORMAT_HINT = [
  '所有参数的 nameStatus 为 original 时也可将 args 写成以 originalName 为键的对象，不得混用 p0 等位置标签和原名；否则请用位置数组。argIndex 始终按原始位置从 0 起算。',
  'args 数组顺序对应 ModelSpec.params：tri 取 "established"/"negated"/"undetermined"（bool 也可作三值参数）；',
  'option-int / option 未知填 null，int（Nat）取非负整数（若 params 项带 allowedNumbers 则只能取其中整数），bool 取 true/false，string 取字符串；',
  'list 取 JSON 数组，tuple 取固定长度数组，struct 取按字段名组织的 JSON 对象；',
  'enum 取 values 数组中的字符串，adt 取 {tag, fields:{字段名:值}}（依赖分支打包参数同 adt 格式），fin 取 0..size-1 整数，sum 取 {tag:"inl"|"inr", value}，fun-table 取含全部 domainKeys 的真值表对象（系统还原为真实 Lean 函数）；',
  'fn-expr（无限定义域函数参数）取 JSON 公式对象（op 支持 lit/arg/var/let/field/not/and/or/implies/cmp/if/add/sub/mul/div/toBool/toTri），系统经 Lean 求值器生成真实函数传入原版模型；params 末尾若含返回函数外提/点求值参数，按顺序传普通值即可；返回树中的 Prop 命题已按输入判定输出三值字符串；',
  'selfcheck 的 logic AST：{op:"var",id:"论据id",extract?:{field:"字段名"}|{index:0}} | {op:"lit",value:"established"} | {op:"not",arg} | {op:"and"/"or",args:[...]} | {op:"implies",a,b} | {op:"cmp",cmpOp:"<=",a,b}。',
].join('');
