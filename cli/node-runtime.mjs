// Shared Node runtime for CLI and MCP server: runs original Lean model functions via cross-compiled
// WASM packs (default) or StaticRunner precomputed tables. Never writes to stdout (safe for MCP stdio).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StaticRunner } from '../lib/bridge/static-runner.ts';
import { WasmRunner } from '../lib/bridge/wasm-runner.ts';
import { makeWasmLogicEvalFn } from '../lib/bridge/logic-eval.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bridgeCache = new Map();
const logicCache = new Map();
const packModuleCache = new Map();

export function loadCorpusBundle(root = REPO_ROOT) {
  const p = path.join(root, 'public/model-data/corpus-bundle.json');
  if (!fs.existsSync(p)) throw new Error('缺少 public/model-data/corpus-bundle.json，请先运行 npm run build:models 或 npm run fetch:artifacts');
  const bundle = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!bundle || bundle.format !== 'rule-sandbox-corpus-bundle' || !Array.isArray(bundle.files)) {
    throw new Error('corpus-bundle.json 格式不正确');
  }
  return bundle;
}

let cachedRegistryResolver = null;

export function loadNodeCorpusResolver(root = REPO_ROOT) {
  if (cachedRegistryResolver && cachedRegistryResolver.root === root) return cachedRegistryResolver.resolver;
  const dataDir = path.join(root, 'public/model-data');
  const regPath = path.join(dataDir, 'corpus-registry.json');
  if (!fs.existsSync(regPath)) {
    throw new Error('缺少全语料注册表 public/model-data/corpus-registry.json，请先运行 npm run fetch:artifacts 或 npm run build:models');
  }
  const registry = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  if (!registry || registry.format !== 'sizhi-corpus-registry' || !Array.isArray(registry.laws)) {
    throw new Error('corpus-registry.json 格式不正确');
  }

  const packCache = new Map();
  const loadPackFiles = async (packPath) => {
    if (packCache.has(packPath)) return packCache.get(packPath);
    const p = path.join(dataDir, packPath);
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!j || j.format !== 'sizhi-corpus-pack' || !Array.isArray(j.files)) {
      throw new Error(`语料分包格式错误：${packPath}`);
    }
    packCache.set(packPath, j.files);
    return j.files;
  };

  let allFilesPromise = null;
  const searchAllPacks = async () => {
    if (allFilesPromise) return allFilesPromise;
    allFilesPromise = (async () => {
      const seen = new Set();
      const out = [];
      for (const law of registry.laws) {
        const files = await loadPackFiles(law.pack);
        for (const f of files) {
          if (seen.has(f.file)) continue;
          seen.add(f.file);
          out.push(f);
        }
      }
      return out;
    })();
    return allFilesPromise;
  };

  const resolver = { registry, loadPackFiles, searchAllPacks };
  cachedRegistryResolver = { root, resolver };
  return resolver;
}

const catalogCache = new Map();

export function loadCatalogModels(root = REPO_ROOT) {
  if (catalogCache.has(root)) return catalogCache.get(root);
  const p = path.join(root, 'public/model-data/catalog.json');
  if (!fs.existsSync(p)) return null;
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const models = Array.isArray(j.models) ? j.models : [];
  catalogCache.set(root, models);
  return models;
}

export function listCatalogModels(filter = {}, root = REPO_ROOT) {
  const cat = loadCatalogModels(root);
  if (!cat || !filter.includeUnsupported) {
    const st = loadStaticBridge(root);
    return st.listModels(filter);
  }
  const q = String(filter.text || '').trim().toLowerCase();
  return Promise.resolve(cat.filter((m) => {
    if (!filter.includeUnsupported && m.supported === false) return false;
    if (filter.lawId && m.lawId !== filter.lawId) return false;
    if (!q) return true;
    return [m.id, m.name, m.lawTitle || '', String(m.article), m.quote || '', m.conclusion || ''].join(' ').toLowerCase().includes(q);
  }));
}

export function loadStaticBridge(root = REPO_ROOT) {
  const dataDir = path.join(root, 'public/model-data');
  const manifestPath = path.join(dataDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('缺少 public/model-data/manifest.json，请先运行 npm run build:models 或 npm run fetch:artifacts');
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
        const cat = loadCatalogModels(root);
        const hit = cat?.find((m) => m.id === modelId);
        if (hit) return hit;
        throw e;
      }
    },
    run: (modelId, args) => inner.run(modelId, args),
  };
}

function nativeBinPath(root) {
  const p = path.join(root, '.cache/bridge/bin/bridge_native');
  if (!fs.existsSync(p)) throw new Error(`找不到原生桥接可执行文件：${p}，请先运行 npm run build:models`);
  return p;
}

function getNativeBridge(root = REPO_ROOT) {
  const key = `${root}::native`;
  if (bridgeCache.has(key)) return bridgeCache.get(key);
  const staticBridge = loadStaticBridge(root);
  const bin = nativeBinPath(root);
  const bridge = {
    listModels: (filter) => staticBridge.listModels(filter),
    getModelSpec: (id) => staticBridge.getModelSpec(id),
    async run(modelId, args) {
      try {
        const out = execFileSync(bin, ['--eval', modelId, JSON.stringify(args)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        const parsed = JSON.parse(out.trim());
        if (!parsed.ok) return { status: 'error', message: parsed.error || '原生模型执行报错', engine: 'native', exhaustive: false };
        return { status: 'ok', result: parsed.result, engine: 'native', exhaustive: false };
      } catch (e) {
        return { status: 'error', message: String(e.stdout || e.message || e), engine: 'native', exhaustive: false };
      }
    },
  };
  bridgeCache.set(key, bridge);
  return bridge;
}

const wasmPackIndexCache = new Map();

function loadWasmPackIndex(root) {
  if (wasmPackIndexCache.has(root)) return wasmPackIndexCache.get(root);
  const wasmDir = path.join(root, 'public/wasm');
  const idxPath = path.join(wasmDir, 'wasm-packs.json');
  let result;
  if (fs.existsSync(idxPath)) {
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    result = {
      packs: idx.packs || [],
      modelToPack: new Map(Object.entries(idx.modelToPack || {}).map(([k, v]) => [k, Number(v)])),
    };
  } else {
    result = { packs: [{ mjs: 'bridge_models.mjs', wasm: 'bridge_models.wasm' }], modelToPack: null };
  }
  wasmPackIndexCache.set(root, result);
  return result;
}

const PACK_MODULE_CACHE_LIMIT = 8;

async function getPackModule(root, packIndex) {
  const key = `${root}::pack::${packIndex}`;
  if (packModuleCache.has(key)) {
    const existing = packModuleCache.get(key);
    packModuleCache.delete(key);
    packModuleCache.set(key, existing);
    return existing;
  }
  const promise = (async () => {
    const wasmDir = path.join(root, 'public/wasm');
    const idx = loadWasmPackIndex(root);
    const pack = idx.packs[packIndex] || idx.packs[0];
    if (!pack) throw new Error('wasm-packs.json 中没有可用分包');
    const mjsPath = path.join(wasmDir, pack.mjs);
    const wasmPath = path.join(wasmDir, pack.wasm || 'bridge_models.wasm');
    if (!fs.existsSync(mjsPath) || !fs.existsSync(wasmPath)) {
      throw new Error(`缺少 WASM 分包产物 ${pack.mjs} / ${pack.wasm}`);
    }
    const factory = (await import(pathToFileURL(mjsPath).href)).default;
    const mod = await factory({ locateFile: (file) => path.join(wasmDir, file) });
    if (mod._bridge_init_c() !== 1) throw new Error(`模型 WASM 分包 ${pack.mjs} 初始化失败`);
    return mod;
  })();
  packModuleCache.set(key, promise);
  if (packModuleCache.size > PACK_MODULE_CACHE_LIMIT) {
    const oldestKey = packModuleCache.keys().next().value;
    if (oldestKey && oldestKey !== key) packModuleCache.delete(oldestKey);
  }
  return promise;
}

async function resolvePackIndex(root, modelId) {
  const idx = loadWasmPackIndex(root);
  if (idx.modelToPack && idx.modelToPack.has(modelId)) return idx.modelToPack.get(modelId);
  if (idx.packs.length === 1) return 0;
  throw new Error(`WASM 分包索引未收录模型 ${modelId}（该模型可能未接入可算集合）`);
}

export async function getNodeBridge(engine = 'wasm', root = REPO_ROOT) {
  const key = `${root}::${engine}`;
  if (bridgeCache.has(key)) return bridgeCache.get(key);
  const promise = (async () => {
    const staticBridge = loadStaticBridge(root);
    if (engine === 'precompute') return staticBridge;
    if (engine === 'native') return getNativeBridge(root);
    if (engine !== 'wasm') throw new Error(`未知模型引擎：${engine}（支持 wasm / precompute / native）`);
    const callWasm = async (modelId, argsJson) => {
      const pi = await resolvePackIndex(root, modelId);
      const mod = await getPackModule(root, pi);
      const ptr = Number(mod.ccall('bridge_call_c', 'number', ['string', 'string'], [modelId, argsJson]));
      if (!ptr) return JSON.stringify({ ok: false, error: 'WASM 返回空指针' });
      try {
        return mod.UTF8ToString(ptr);
      } finally {
        mod._bridge_free_c(ptr);
      }
    };
    return new WasmRunner(staticBridge, callWasm);
  })();
  bridgeCache.set(key, promise);
  return promise;
}

export function getNodeLogicEval(engine = 'wasm', root = REPO_ROOT) {
  const key = `${root}::${engine}`;
  if (logicCache.has(key)) return logicCache.get(key);
  if (engine === 'wasm') {
    const fn = async (logic, results) => {
      const mod = await getPackModule(root, 0);
      return makeWasmLogicEvalFn(mod)(logic, results);
    };
    logicCache.set(key, fn);
    return fn;
  }
  if (engine === 'native') {
    const bin = nativeBinPath(root);
    const fn = async (logic, results) => {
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
  'args 数组顺序对应 ModelSpec.params：tri 取 "established"/"negated"/"undetermined"（bool 也可作三值参数）；',
  'option-int / option 未知填 null，int（Nat）取非负整数（若 params 项带 allowedNumbers 则只能取其中整数），bool 取 true/false，string 取字符串；',
  'list 取 JSON 数组，tuple 取固定长度数组，struct 取按字段名组织的 JSON 对象；',
  'enum 取 values 数组中的字符串，adt 取 {tag, fields:{字段名:值}}（依赖分支打包参数同 adt 格式），fin 取 0..size-1 整数，sum 取 {tag:"inl"|"inr", value}，fun-table 取含全部 domainKeys 的真值表对象（系统还原为真实 Lean 函数）；',
  'fn-expr（无限定义域函数参数）取 JSON 公式对象（op 支持 lit/arg/var/let/field/not/and/or/implies/cmp/if/add/sub/mul/div/toBool/toTri），系统经 Lean 求值器生成真实函数传入原版模型；params 末尾若含返回函数外提/点求值参数，按顺序传普通值即可；返回树中的 Prop 命题已按输入判定输出三值字符串；',
  'selfcheck 的 logic AST：{op:"var",id:"论据id",extract?:{field:"字段名"}|{index:0}} | {op:"lit",value:"established"} | {op:"not",arg} | {op:"and"/"or",args:[...]} | {op:"implies",a,b} | {op:"cmp",cmpOp:"<=",a,b}。',
].join('');
