export interface EmscriptenBridgeModule {
  ccall: (fn: string, returnType: string, argTypes: string[], args: (string | number)[]) => number | string | null;
  UTF8ToString: (ptr: number) => string;
  _bridge_free_c: (ptr: number) => void;
  _bridge_init_c?: () => number;
}

export type WasmModuleFactory = (opts?: Record<string, unknown>) => Promise<EmscriptenBridgeModule>;

export interface WasmPackEntry {
  mjs: string;
  wasm: string;
  modelCount?: number;
  bytes?: number;
  sha256?: string;
  mjsSha256?: string;
}

export interface WasmPackIndexFile {
  packs: WasmPackEntry[];
  modelToPack: Record<string, number> | null;
  upstreamCommit?: string;
}
