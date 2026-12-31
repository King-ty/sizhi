import fs from 'node:fs';
import assert from 'node:assert/strict';
import type { SearchScope, SearchEngineKind } from '../../lib/search/types.ts';
import { elapsed, load, peak, reading, settle } from './target.ts';

export async function search(engine: SearchEngineKind, scope: SearchScope) {
  const { LocalFsSource } = await load('adapters/node-resource-sources.ts');
  const { createSearchSession } = await load('adapters/search-session.ts');
  const { metrics, facts } = reading();
  const files: string[] = [];
  let bytes = 0;
  const resources = new class extends LocalFsSource {
    override async readJson(file: string) {
      files.push(file);
      bytes += fs.statSync(this.pathFor(file)).size;
      return super.readJson(file);
    }
    override async readBytes(file: string) {
      const data = await super.readBytes(file);
      files.push(file);
      bytes += data.byteLength;
      return data;
    }
  }('public');
  // Invoke the real idle timeout without waiting 15 minutes for every sample.
  const timers = new Set<() => void>();
  const host = createSearchSession({ resources, schedule: (ms, expire) => {
    assert.equal(ms, 900_000);
    timers.add(expire);
    return () => { timers.delete(expire); };
  } });
  // Each worker handles one scenario. Weak references never retain a database.
  const memories: WeakRef<WebAssembly.Memory>[] = [];
  const Original = WebAssembly.Instance;
  WebAssembly.Instance = class extends Original {
    constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
      super(module, imports);
      const values = Object.values(imports ?? {}).flatMap(m => Object.values(m));
      for (const obj of new Set([...values, ...Object.values(this.exports)])) {
        if (obj instanceof WebAssembly.Memory) memories.push(new WeakRef(obj));
      }
    }
  };
  const allocated = () => memories.reduce((n, ref) => n + (ref.deref()?.buffer.byteLength ?? 0), 0);
  const before = await settle();
  const times: number[] = [];
  let hits = 0;
  try {
    for (let i = 0; i < 6; i++) {
      const start = performance.now();
      const result = await host.search({ query: '行政处罚法 第32条', scope, limit: 5, includeGuidance: false }, engine);
      const ms = elapsed(start);
      if (!i) metrics.coldMs = ms;
      else times.push(ms);
      assert.equal(result.engine, engine);
      assert.deepEqual(result.articleHits.map(h => h.article), scope === 'models' ? [] : ['32']);
      assert.deepEqual(result.modelHits.map(h => h.article), scope === 'articles' ? [] : ['32']);
      if (scope !== 'articles') assert.match(result.modelHits[0].modelId, /\.mitigationRequired$/);
      hits++;
    }
    const live = await settle();
    metrics.liveWasmBytes = allocated();
    assert.equal(timers.size, 1);
    for (const expire of timers) expire();
    await new Promise(resolve => setTimeout(resolve, 25));
    const idle = await settle();
    metrics.idleWasmBytes = allocated();
    const loaded = host.loaded();
    assert.ok(!loaded.scan && !loaded.sqlite);
    metrics.queriesMatched = hits;
    metrics.hotMs = [...times].sort((a, b) => a - b)[2];
    metrics.readBytes = bytes;
    metrics.packReads = files.filter(p => p.endsWith('.gz')).length;
    metrics.repeatReads = files.length - new Set(files).size;
    metrics.liveRssBytes = live.rss;
    metrics.idleRssBytes = idle.rss;
    metrics.liveMemoryBytes = live.heapUsed + live.external;
    metrics.idleMemoryBytes = idle.heapUsed + idle.external;
    metrics.heldBytes = Math.max(0, metrics.idleMemoryBytes - before.heapUsed - before.external);
    metrics.peakBytes = peak();
    facts.packs = files.filter(p => p.endsWith('.gz')).map(p => p.split('/').pop()).sort().join(',');
    return { metrics, facts, series: { hotMs: times } };
  } finally {
    WebAssembly.Instance = Original;
    await host.release();
  }
}
