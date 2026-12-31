import { resourceFetch } from './resource-access.ts';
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
    const resources = new FetchResourceSource({ fetchFn: resourceFetch, baseUrl, name: 'web-fetch' });
    sharedBridge = new WasmModelBridge({
      resources,
      wasmBase: 'wasm',
      dataBase: 'model-data',
      maxCachedPacks: 8,
      loadGlue: async (mjsRel): Promise<WasmModuleFactory> => {
        const bytes = await resources.readBytes(`wasm/${mjsRel}`);
        const glueUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'text/javascript' }));
        try {
          const factoryMod = (await import(/* @vite-ignore */ glueUrl)) as { default: WasmModuleFactory };
          return factoryMod.default;
        } finally { URL.revokeObjectURL(glueUrl); }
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
