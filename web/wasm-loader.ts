import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import type { EmscriptenBridgeModule, WasmModuleFactory } from '../lib/bridge/wasm-module.ts';
import { FetchResourceSource } from '../adapters/resource-sources.ts';
import { WasmModelBridge } from '../adapters/wasm-model-bridge.ts';

export type { EmscriptenBridgeModule };

function webRootBaseUrl(): string {
  const raw = `${import.meta.env.BASE_URL || './'}`;
  return new URL(raw.endsWith('/') ? raw : `${raw}/`, document.baseURI).href;
}

let sharedBridge: WasmModelBridge | null = null;

export function getWebWasmBridge(): WasmModelBridge {
  if (!sharedBridge) {
    const baseUrl = webRootBaseUrl();
    const resources = new FetchResourceSource({ baseUrl, name: 'web-fetch' });
    sharedBridge = new WasmModelBridge({
      resources,
      wasmBase: 'wasm',
      dataBase: 'model-data',
      maxCachedPacks: 8,
      loadGlue: async (mjsRel): Promise<WasmModuleFactory> => {
        const glueUrl = new URL(`wasm/${mjsRel}`, baseUrl).href;
        const factoryMod = (await import(/* @vite-ignore */ glueUrl)) as { default: WasmModuleFactory };
        return factoryMod.default;
      },
    });
  }
  return sharedBridge;
}

export function loadWasmPackModule(packIndex = 0): Promise<EmscriptenBridgeModule> {
  return getWebWasmBridge().getPackModule(packIndex);
}

export function loadWasmBridgeModule(): Promise<EmscriptenBridgeModule> {
  return loadWasmPackModule(0);
}

export function makeWebLogicEvalFn(): LogicEvalFn {
  return getWebWasmBridge().logicEval();
}
