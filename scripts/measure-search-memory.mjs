#!/usr/bin/env node
// Run once per engine and scope, with --expose-gc. RSS measures the process, not JS or WASM alone.
import { createSearchSession } from '../adapters/search-session.ts';
import fs from 'node:fs';
import path from 'node:path';
import { LocalFsSource } from '../adapters/node-resource-sources.ts';
const [engine, scope] = process.argv.slice(2);
if (!global.gc || !['scan','sqlite-fts5'].includes(engine) || !['articles','models','all'].includes(scope)) {
  throw new Error('node --expose-gc --experimental-strip-types scripts/measure-search-memory.mjs <scan|sqlite-fts5> <articles|models|all>');
}
const memory = [];
const NativeInstance = WebAssembly.Instance;
WebAssembly.Instance = class extends NativeInstance {
  constructor(...args) {
    super(...args);
    const imported = Object.values(args[1] || {}).flatMap(module => Object.values(module));
    for (const obj of new Set([...imported, ...Object.values(this.exports)])) {
      if (obj instanceof WebAssembly.Memory) memory.push(new WeakRef(obj));
    }
  }
};
const files = new Map();
class Counted extends LocalFsSource {
  async readBytes(file) {
    const bytes = await super.readBytes(file);
    files.set(file, bytes.length);
    return bytes;
  }
  async readJson(file) {
    files.set(file, fs.statSync(path.join(this.rootDir, file)).size);
    return super.readJson(file);
  }
}
const resources = new Counted(path.resolve(import.meta.dirname, '../public'));
const sample = async () => {
  await new Promise(r => setImmediate(r));
  global.gc();
  const { rss, heapUsed } = process.memoryUsage();
  return { rss, heapUsed, wasm: memory.reduce((n, m) => n + (m.deref()?.buffer?.byteLength ?? 0), 0) };
};
const report = { engine, scope, before: await sample() };
const request = { scope, query: '哺乳', limit: 5, includeGuidance: false };
const host = createSearchSession({ resources });
await host.search(request, engine);
report.active = await sample();
report.files = [...files].map(([file, size]) => [path.basename(file), size]);
report.read = report.files.reduce((n, [,size]) => n + size, 0);
await host.release();
report.released = await sample();
console.log(JSON.stringify(report));
