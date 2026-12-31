// Declared by the Emscripten module immediately before the appended worker.
interface SizhiKernel {
  HEAPU8: Uint8Array;
  _malloc(length: number): number;
  _free(address: number): void;
  _extend_declarations(address: number, selection: number): number;
  _load_declarations(address: number, selection: number): number;
  _prove(address: number): number;
  UTF8ToString(address: number): string;
}

declare function createSizhiKernel(options: {
  wasmBinary: Uint8Array;
  locateFile(file: string): string;
  printErr(line: string): void;
}): Promise<SizhiKernel>;
