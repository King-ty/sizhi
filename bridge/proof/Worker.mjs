// Appended to the trusted Emscripten module. Only accept bytes and the restricted expression protocol.
async function startKernelWorker() {
  const port = globalThis;
  /** @type {SizhiKernel | undefined} */
  let engine;
  /**
   * @template T
   * @param {SizhiKernel} engine
   * @param {Uint8Array} bytes
   * @param {(address: number) => T} invoke
   */
  function call(engine, bytes, invoke) {
    const address = engine._malloc(bytes.length + 1);
    if (!address) throw new Error('memory');
    try {
      engine.HEAPU8.set(bytes, address);
      engine.HEAPU8[address + bytes.length] = 0;
      return invoke(address);
    } finally { engine._free(address); }
  }

  /** @param {{ wasm?: Uint8Array, data?: Uint8Array, query?: string }} message */
  async function receive({ wasm, data, query }) {
    try {
      if (wasm && data && !engine) {
        engine = await createSizhiKernel({ wasmBinary: wasm, locateFile: f => f, printErr: () => {} });
        const ok = call(engine, data, engine._load_declarations);
        port.postMessage({ result: ok ? 'ready' : 'invalid', heap: engine.HEAPU8.byteLength });
      } else if (engine && typeof query === 'string' && query.length <= 262144) {
        const current = engine;
        const result = call(current, new TextEncoder().encode(query), p => current.UTF8ToString(current._prove(p)));
        port.postMessage({ result, heap: engine.HEAPU8.byteLength });
      } else port.postMessage({ result: 'invalid' });
    } catch { port.postMessage({ result: 'failed' }); }
  }

  port.onmessage = e => receive(e.data);
}
await startKernelWorker();
