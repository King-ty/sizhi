// Shared Node runtime for CLI and MCP server: runs original Lean model functions via cross-compiled
// WASM (default) or StaticRunner precomputed tables. Never writes to stdout (safe for MCP stdio).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StaticRunner } from '../lib/bridge/static-runner.ts';
import { WasmRunner } from '../lib/bridge/wasm-runner.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const cache = new Map();

export function loadCorpusBundle(root = REPO_ROOT) {
  const p = path.join(root, 'public/model-data/corpus-bundle.json');
  if (!fs.existsSync(p)) throw new Error('缺少 public/model-data/corpus-bundle.json，请先运行 npm run build:models');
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

export function loadStaticBridge(root = REPO_ROOT) {
  const dataDir = path.join(root, 'public/model-data');
  const manifestPath = path.join(dataDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('缺少 public/model-data/manifest.json，请先运行 npm run build:models');
  return new StaticRunner({
    manifestUrl: manifestPath,
    fetchJson: async (url) => {
      const p = String(url);
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    },
  });
}

export async function getNodeBridge(engine = 'wasm', root = REPO_ROOT) {
  const key = `${root}::${engine}`;
  if (cache.has(key)) return cache.get(key);
  const promise = (async () => {
    const staticBridge = loadStaticBridge(root);
    if (engine === 'precompute') return staticBridge;
    if (engine !== 'wasm') throw new Error(`未知模型引擎：${engine}（支持 wasm / precompute）`);
    const wasmDir = path.join(root, 'public/wasm');
    const mjsPath = path.join(wasmDir, 'bridge_models.mjs');
    const wasmPath = path.join(wasmDir, 'bridge_models.wasm');
    if (!fs.existsSync(mjsPath) || !fs.existsSync(wasmPath)) {
      throw new Error('缺少模型 WASM 产物（public/wasm/bridge_models.*），请先运行 npm run build:wasm 或用 --engine precompute');
    }
    const factory = (await import(pathToFileURL(mjsPath).href)).default;
    const mod = await factory({ locateFile: (file) => path.join(wasmDir, file) });
    if (mod._bridge_init_c() !== 1) throw new Error('模型 WASM 初始化失败');
    const callWasm = async (_modelId, argsJson) => {
      const ptr = Number(mod.ccall('bridge_call_c', 'number', ['string', 'string'], [_modelId, argsJson]));
      if (!ptr) return JSON.stringify({ ok: false, error: 'WASM 返回空指针' });
      try {
        return mod.UTF8ToString(ptr);
      } finally {
        mod._bridge_free_c(ptr);
      }
    };
    return new WasmRunner(staticBridge, callWasm);
  })();
  cache.set(key, promise);
  return promise;
}

export const PARAM_FORMAT_HINT = [
  'args 数组顺序对应 ModelSpec.params：tri 取 "established"/"negated"/"undetermined"；',
  'option-int / int 取整数（option-int 未知填 null）；bool 取 true/false；struct 取按键名组织的 JSON 对象。',
].join('');
