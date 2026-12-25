export interface EmscriptenBridgeModule {
  ccall: (fn: string, returnType: string, argTypes: string[], args: (string | number)[]) => number | string | null;
  UTF8ToString: (ptr: number) => string;
  _bridge_free_c: (ptr: number) => void;
  _bridge_init_c?: () => number;
}

let cachedModule: Promise<EmscriptenBridgeModule> | null = null;

export function loadWasmBridgeModule(): Promise<EmscriptenBridgeModule> {
  if (!cachedModule) {
    cachedModule = (async () => {
      const base = `${import.meta.env.BASE_URL || './'}wasm/`.replace(/([^:]\/)\/+/g, '$1');
      const glueUrl = new URL(`${base}bridge_models.mjs`, document.baseURI).href;
      const factoryMod = (await import(/* @vite-ignore */ glueUrl)) as {
        default: (opts?: { locateFile?: (path: string, prefix: string) => string }) => Promise<EmscriptenBridgeModule>;
      };
      const factory = factoryMod.default;
      const instance = await factory({
        locateFile: (path: string) => new URL(`${base}${path}`, document.baseURI).href,
      });
      if (typeof instance._bridge_init_c === 'function') {
        instance._bridge_init_c();
      }
      return instance;
    })();
  }
  return cachedModule;
}

export function makeWasmCallFn(mod: EmscriptenBridgeModule): (modelId: string, argsJson: string) => Promise<string> {
  return async (modelId: string, argsJson: string) => {
    const ptr = Number(mod.ccall('bridge_call_c', 'number', ['string', 'string'], [modelId, argsJson]));
    try {
      return mod.UTF8ToString(ptr);
    } finally {
      mod._bridge_free_c(ptr);
    }
  };
}
