import { componentOf, type Component, type Inventory } from '../lib/resources/manifest.ts';
import { usageOf, validUsage, type ResourceUse } from '../lib/resources/updates.ts';

interface Entry extends ResourceUse { removing?: true }
interface Lease { ready: Promise<boolean>; release(): Promise<void> }
const ownership = 'X-Sizhi-Managed';

/** A shared lock lives as long as its page, or until that page uninstalls
 * the component. The browser drops it on crashes too. No liveness timers. */
function hold(name: string): Lease {
  let release!: () => void;
  const untilReleased = new Promise<void>(resolve => { release = resolve; });
  let finished: Promise<void> | undefined;
  const ready = new Promise<boolean>(resolve => {
    try {
      finished = navigator.locks.request(name, { mode: 'shared' }, () => {
        resolve(true);
        return untilReleased;
      }).then(() => undefined, () => resolve(false));
    } catch { resolve(false); }
  });
  return { ready, async release() { release(); await finished; } };
}

/** The v2 record still drives incremental updates. Per-content records keep
 * superseded versions discoverable until a switch has actually succeeded. */
export class ResourceOwnership {
  private readonly usage: string;
  private readonly records: string;
  private readonly unknown: string;
  private readonly leases = new Map<string, Lease>();
  private readonly base: string;

  constructor(base: string) {
    this.base = new URL('./', base).href;
    const path = new URL(this.base).pathname;
    const scope = path === '/' ? '' : '@' + encodeURIComponent(path) + ':';
    this.usage = 'sizhi.resource.v2.' + scope;
    this.records = 'sizhi.resource.v3.' + scope;
    this.unknown = 'sizhi.uncoordinated.v3.' + scope;
  }

  // A pre-lock client must never be able to evict a coordinated response,
  // even if both releases use the very same digest. Its cache stays read-only.
  key(digest: string) { return new URL('.sizhi/objects/v3/' + digest, this.base).href; }
  private legacyKey(digest: string) { return new URL('.sizhi/objects/' + digest, this.base).href; }
  async cached(cache: Cache, digest: string) {
    return await cache.match(this.key(digest)) ?? await cache.match(this.legacyKey(digest));
  }
  private lock(digest: string) { return 'sizhi:' + this.key(digest); }
  private id(row: Pick<ResourceUse, 'file' | 'digest'>) { return this.records + row.digest + ':' + row.file; }

  private scan(records: boolean, digest?: string) {
    const prefix = records ? this.records : this.usage;
    const rows: Entry[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix) || key.slice(prefix.length).startsWith('@')) continue;
      if (records && digest && !key.startsWith(prefix + digest + ':')) continue;
      const raw = localStorage.getItem(key);
      if (!records && digest && !raw?.includes(digest)) continue;
      const row: Entry = JSON.parse(raw ?? 'null');
      if (!validUsage(row) || key !== (records ? this.id(row) : this.usage + row.file)
        || (row.removing !== undefined && row.removing !== true)) throw new Error('资源记录不完整。');
      rows.push(row);
    }
    return rows;
  }

  used() {
    try { return this.scan(false); } catch { return []; }
  }

  async protect(digest: string) {
    let lease = this.leases.get(digest);
    if (!lease) {
      lease = hold(this.lock(digest));
      this.leases.set(digest, lease);
    }
    const coordinated = await lease.ready;
    if (!coordinated) {
      try { localStorage.setItem(this.unknown + digest, '1'); } catch { /* No shared storage. */ }
    }
    return coordinated;
  }

  async store(cache: Cache, bytes: Uint8Array, digest: string, coordinated: boolean) {
    const headers = coordinated ? { [ownership]: '1' } : undefined;
    await cache.put(this.key(digest), new Response(bytes as Uint8Array<ArrayBuffer>, { headers }));
  }

  remember(file: string, target: Inventory, managed: boolean) {
    try {
      const row = usageOf(target, file);
      const raw = JSON.stringify(row);
      if (managed && !localStorage.getItem(this.id(row))) localStorage.setItem(this.id(row), raw);
      localStorage.setItem(this.usage + file, raw);
    } catch { /* Verified in memory. Unknown ownership never licenses deletion. */ }
  }

  managed(response: Response) { return response.headers.get(ownership) === '1'; }

  restore(target: Inventory) {
    for (const file of Object.keys(target.files)) {
      const row = usageOf(target, file);
      const key = this.id(row);
      if (localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(row));
    }
  }

  private forget(row: Entry, legacy: boolean) {
    const key = this.usage + row.file;
    const current = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!legacy && current && current.digest === row.digest) localStorage.removeItem(key);
    localStorage.removeItem(this.id(row));
  }

  /** One pass at startup, after a verified switch, or on explicit uninstall.
   * Only consider recorded objects. Never walk or clear the whole cache. */
  async collect(cache: Cache, live: Map<string, string>, ready: (id: Component) => Promise<boolean>, remove?: Component) {
    const rows = this.scan(true);
    const observed = this.scan(false);
    const known = new Set(rows.map(r => this.id(r)));
    const unmarked = observed.filter(r => !known.has(this.id(r)));
    const keep = new Set(unmarked.map(r => r.digest));
    let deferred = unmarked.some(r => componentOf(r.file) === remove);
    const deleting = new Set(rows.filter(r => r.removing || componentOf(r.file) === remove).map(r => this.id(r)));
    for (const [file, digest] of live) {
      if (componentOf(file) !== remove && !deleting.has(this.id({ file, digest }))) keep.add(digest);
    }
    // Another page may still be on this release even before its first
    // model call. Pin only recorded current content, never the full catalog.
    const active = rows.filter(r => !deleting.has(this.id(r)) && live.get(r.file) === r.digest);
    await Promise.all([...new Set(active.map(r => r.digest))].map(digest => this.protect(digest)));
    const candidates = new Map<string, Entry[]>();
    for (const row of rows) {
      const component = componentOf(row.file);
      if (component === remove) {
        row.removing = true;
        localStorage.setItem(this.id(row), JSON.stringify(row));
      }
      if (!row.removing && (live.get(row.file) === row.digest || !await ready(component))) {
        keep.add(row.digest);
        continue;
      }
      const group = candidates.get(row.digest) ?? [];
      group.push(row);
      candidates.set(row.digest, group);
    }
    for (const [digest, group] of candidates) {
      const explicit = group.some(row => componentOf(row.file) === remove);
      if (keep.has(digest) || localStorage.getItem(this.unknown + digest)) {
        if (explicit) deferred = true;
        continue;
      }
      if (explicit) {
        const lease = this.leases.get(digest);
        this.leases.delete(digest);
        await lease?.release();
      }
      const deleted = await navigator.locks.request(this.lock(digest), { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock || localStorage.getItem(this.unknown + digest)) return false;
        // Recheck records after acquiring exclusivity. A new reader, a change
        // of path or a reinstall may have invalidated the initial decision.
        const before = new Map(group.map(row => [this.id(row), JSON.stringify(row)]));
        const current = this.scan(true, digest);
        if (before.size !== current.length || current.some(r => before.get(this.id(r)) !== JSON.stringify(r))
          || this.scan(false, digest).some(r => r.digest === digest && !before.has(this.id(r)))) return false;
        const key = this.key(digest);
        const hit = await cache.match(key);
        if (hit && (!this.managed(hit) || !await cache.delete(key))) return false;
        const legacy = !!await cache.match(this.legacyKey(digest));
        if (legacy && explicit) deferred = true;
        for (const row of current) this.forget(row, legacy);
        return true;
      });
      if (!deleted && explicit) deferred = true;
    }
    return { deferred };
  }
}
