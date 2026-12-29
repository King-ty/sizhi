#!/usr/bin/env node
// Run once per engine and scope, with --expose-gc. RSS measures the process, not JS or WASM alone.
import { createSearchSession } from '../adapters/search-session.ts';
import fs from 'node:fs';
import path from 'node:path';
import { LocalFsSource } from '../adapters/node-resource-sources.ts';
const [engine, scope] = process.argv.slice(2);
if (!global.gc || (engine !== 'scan' && engine !== 'sqlite-fts5') ||
    (scope !== 'articles' && scope !== 'models' && scope !== 'all')) {
  throw new Error('node --expose-gc --experimental-strip-types scripts/measure-search-memory.mjs <scan|sqlite-fts5> <articles|models|all>');
}
/** @type {WeakRef<WebAssembly.Memory>[]} */
const memory = [];
const NativeInstance = WebAssembly.Instance;
WebAssembly.Instance = class extends NativeInstance {
  /**
   * @param {WebAssembly.Module} module
   * @param {WebAssembly.Imports} [imports]
   */
  constructor(module, imports) {
    super(module, imports);
    const imported = Object.values(imports || {}).flatMap(module => Object.values(module));
    for (const obj of new Set([...imported, ...Object.values(this.exports)])) {
      if (obj instanceof WebAssembly.Memory) memory.push(new WeakRef(obj));
    }
  }
};
/** @type {Map<string, number>} */
const files = new Map();
class Counted extends LocalFsSource {
  /** @param {string} file */
  async readBytes(file) {
    const bytes = await super.readBytes(file);
    files.set(file, bytes.length);
    return bytes;
  }
  /** @param {string} file */
  async readJson(file) {
    files.set(file, fs.statSync(path.join(this.rootDir, file)).size);
    return super.readJson(file);
  }
}
const resources = new Counted(path.resolve(import.meta.dirname, '../public'));
const sample = async () => {
  await new Promise(r => setImmediate(r));
  global.gc?.();
  const { rss, heapUsed } = process.memoryUsage();
  return { rss, heapUsed, wasm: memory.reduce((n, m) => n + (m.deref()?.buffer?.byteLength ?? 0), 0) };
};
const before = await sample();
/** @type {import('../lib/search/types.ts').SearchRequest} */
const request = { scope, query: '哺乳', limit: 5, includeGuidance: false };
const host = createSearchSession({ resources });
await host.search(request, engine);
const active = await sample();
const read = [...files.values()].reduce((sum, size) => sum + size, 0);
await host.release();
const report = { engine, scope, before, active, files: [...files].map(([file, size]) => [path.basename(file), size]),
  read, released: await sample() };
console.log(JSON.stringify(report));
