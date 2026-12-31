import { trackModule } from './engine-status.ts';
import { webResources } from './versioned-resources.ts';
import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import type { EmscriptenBridgeModule, WasmModuleFactory } from '../lib/bridge/wasm-module.ts';
import { WasmModelBridge } from '../adapters/wasm-model-bridge.ts';

export type { EmscriptenBridgeModule };

class WebModelBridge extends WasmModelBridge {
  private observed = new WeakSet<Promise<EmscriptenBridgeModule>>();
  override getPackModule(index = 0) {
    const promise = super.getPackModule(index);
    if (this.observed.has(promise)) return promise;
    this.observed.add(promise);
    return trackModule(promise);
  }
}

let sharedBridge: WasmModelBridge | null = null;

export function getWebWasmBridge(): WasmModelBridge {
  if (!sharedBridge) {
    const resources = webResources();
    sharedBridge = new WebModelBridge({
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
