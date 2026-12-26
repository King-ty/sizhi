import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import { makeWasmLogicEvalFn } from '../lib/bridge/logic-eval.ts';

export interface EmscriptenBridgeModule {
  ccall: (fn: string, returnType: string, argTypes: string[], args: (string | number)[]) => number | string | null;
  UTF8ToString: (ptr: number) => string;
  _bridge_free_c: (ptr: number) => void;
  _bridge_init_c?: () => number;
}

interface WasmPackEntry {
  mjs: string;
  wasm: string;
}

interface WasmPackIndex {
  packs: WasmPackEntry[];
  modelToPack: Record<string, number> | null;
}

function wasmBaseUrl(): string {
  const base = `${import.meta.env.BASE_URL || './'}wasm/`.replace(/([^:]\/)\/+/g, '$1');
  return new URL(`${base}`, document.baseURI).href;
}

const packModuleCache = new Map<number, Promise<EmscriptenBridgeModule>>();
let indexPromise: Promise<WasmPackIndex> | null = null;

export function loadWasmPackIndex(): Promise<WasmPackIndex> {
  if (!indexPromise) {
    indexPromise = (async () => {
      const url = new URL('wasm-packs.json', wasmBaseUrl()).href;
      try {
        const r = await fetch(url);
        if (r.ok) {
          const j = (await r.json()) as { packs?: WasmPackEntry[]; modelToPack?: Record<string, number> };
          if (Array.isArray(j.packs) && j.packs.length > 0) {
            return { packs: j.packs, modelToPack: j.modelToPack || null };
          }
        }
      } catch { /* fall back to single default pack */ }
      return { packs: [{ mjs: 'bridge_models.mjs', wasm: 'bridge_models.wasm' }], modelToPack: null };
    })();
  }
  return indexPromise;
}

const MAX_CACHED_WASM_PACKS = 8;

export function loadWasmPackModule(packIndex = 0): Promise<EmscriptenBridgeModule> {
  const existing = packModuleCache.get(packIndex);
  if (existing) {
    packModuleCache.delete(packIndex);
    packModuleCache.set(packIndex, existing);
    return existing;
  }
  if (packModuleCache.size >= MAX_CACHED_WASM_PACKS) {
    const oldestKey = packModuleCache.keys().next().value;
    if (oldestKey !== undefined) packModuleCache.delete(oldestKey);
  }
  {
    const promise = (async () => {
      const idx = await loadWasmPackIndex();
      const entry = idx.packs[packIndex] || idx.packs[0];
      const base = wasmBaseUrl();
      const glueUrl = new URL(entry.mjs, base).href;
      const factoryMod = (await import(/* @vite-ignore */ glueUrl)) as {
        default: (opts?: { locateFile?: (path: string) => string }) => Promise<EmscriptenBridgeModule>;
      };
      const instance = await factoryMod.default({
        locateFile: (file: string) => new URL(file.split('/').pop() || file, base).href,
      });
      if (typeof instance._bridge_init_c === 'function' && instance._bridge_init_c() !== 1) {
        throw new Error('WASM 模型模块初始化失败');
      }
      return instance;
    })();
    packModuleCache.set(packIndex, promise);
  }
  return packModuleCache.get(packIndex)!;
}

export function loadWasmBridgeModule(): Promise<EmscriptenBridgeModule> {
  return loadWasmPackModule(0);
}

function callOnModule(mod: EmscriptenBridgeModule, modelId: string, argsJson: string): string {
  const ptr = Number(mod.ccall('bridge_call_c', 'number', ['string', 'string'], [modelId, argsJson]));
  if (!ptr) return JSON.stringify({ ok: false, error: 'WASM 返回空指针' });
  try {
    return mod.UTF8ToString(ptr);
  } finally {
    mod._bridge_free_c(ptr);
  }
}

export function makeWasmCallFn(mod: EmscriptenBridgeModule): (modelId: string, argsJson: string) => Promise<string> {
  return async (modelId: string, argsJson: string) => callOnModule(mod, modelId, argsJson);
}

export function makePackAwareWasmCallFn(): (modelId: string, argsJson: string) => Promise<string> {
  return async (modelId: string, argsJson: string) => {
    const idx = await loadWasmPackIndex();
    let pi = 0;
    if (idx.modelToPack && Object.prototype.hasOwnProperty.call(idx.modelToPack, modelId)) {
      pi = idx.modelToPack[modelId];
    } else if (idx.modelToPack && idx.packs.length > 1) {
      return JSON.stringify({ ok: false, error: `模型 ${modelId} 未编入当前 WASM 可算分包（或尚未加载该模型所属法律分包）` });
    }
    const mod = await loadWasmPackModule(pi);
    return callOnModule(mod, modelId, argsJson);
  };
}

export function makeWebLogicEvalFn(): LogicEvalFn {
  return async (logic, results) => {
    const mod = await loadWasmPackModule(0);
    return makeWasmLogicEvalFn(mod)(logic, results);
  };
}
