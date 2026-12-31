// The portable program has no resource locator. It can only ask its parent for a
// named, pinned asset. The parent closes the worker on completion or timeout.
import { runSelfCheck } from '../lib/selfcheck/engine.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { WasmModuleFactory } from '../lib/bridge/wasm-module.ts';
import { WasmModelBridge } from './wasm-model-bridge.ts';
import { createCorpusResolverFromSource, loadCorpusBundleFromSource } from './corpus-resolver.ts';

const browser = typeof globalThis.document === 'undefined' && typeof globalThis.location !== 'undefined';
for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker',
  'caches', 'indexedDB', 'BroadcastChannel', 'importScripts', 'process', 'require']) {
  Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
}

const pending = new Map<number, (bytes: Uint8Array) => void>();
let next = 0;
let running = false;
const source: ResourceSource = {
  name: 'snapshot',
  readBytes: (file: string) => new Promise(resolve => {
    const id = ++next;
    pending.set(id, resolve);
    postMessage({ type: 'load', file, id });
  }),
  async readJson(file) { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await source.readBytes(file))); },
};

async function loadGlue(name: string): Promise<WasmModuleFactory> {
  const data = new Uint8Array(await source.readBytes(`wasm/${name}`));
  let url: string;
  if (browser) url = URL.createObjectURL(new Blob([data], { type: 'text/javascript' }));
  else {
    let str = '';
    for (let i = 0; i < data.length; i += 8192) str += String.fromCharCode(...data.subarray(i, i + 8192));
    url = 'data:text/javascript;base64,' + btoa(str);
  }
  try { return (await import(/* @vite-ignore */ url)).default; }
  finally { if (browser) URL.revokeObjectURL(url); }
}

async function verify(input: unknown) {
  const bridge = new WasmModelBridge({ resources: source, loadGlue });
  const corpus = await loadCorpusBundleFromSource(source);
  const corpusResolver = await createCorpusResolverFromSource(source);
  if (await bridge.getUpstreamCommit() !== corpus.upstreamCommit) throw new Error('模型和语料版本不一致。');
  return runSelfCheck(input, { bridge, corpus, corpusResolver, logicEval: bridge.logicEval(), upstreamCommit: corpus.upstreamCommit });
}

globalThis.onmessage = (event: MessageEvent) => {
  const msg = event.data;
  if (msg?.type === 'asset' && pending.has(msg.id)) {
    pending.get(msg.id)!(msg.bytes);
    pending.delete(msg.id);
  } else if (msg?.type === 'run' && !running) {
    running = true;
    void verify(msg.input).then(report => postMessage({ type: 'result', report }),
      () => postMessage({ type: 'error' }));
  }
};
