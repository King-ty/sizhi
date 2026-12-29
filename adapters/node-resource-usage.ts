import fs from 'node:fs';
import { CacheLifetime } from './node-cache-lifetime.ts';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Inventory } from '../lib/resources/manifest.ts';
import { validUsage, usageOf, type ResourceUse } from '../lib/resources/updates.ts';

function id(value: string) { return createHash('sha256').update(value).digest('hex'); }
export function catalogKey(address: string) { return `catalogs/${id(address)}.json`; }
export function contentKey(file: string, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('目标清单缺少摘要。');
  return `objects/${digest.slice(0, 2)}/${digest}${path.extname(file)}`;
}

/** Bounded by distinct resource paths. No requests, arguments, search terms, timestamps or reports. */
export class ResourceUsage {
  private readonly directory?: string;
  private readonly seen = new Set<string>();
  readonly lifetime: CacheLifetime;
  constructor(cacheDir?: string) {
    this.lifetime = new CacheLifetime(cacheDir, () => this.list());
    if (cacheDir) this.directory = path.join(cacheDir, 'usage');
  }

  list(): ResourceUse[] {
    const records: ResourceUse[] = [];
    if (!this.directory || !fs.existsSync(this.directory)) return records;
    for (const file of fs.readdirSync(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      try {
        const full = path.join(this.directory, file);
        if (!fs.lstatSync(full).isFile()) continue;
        const item = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (validUsage(item) && file === id(item.file) + '.json') records.push(item);
      } catch { /* A damaged usage entry never authorizes a fetch. */ }
    }
    return records;
  }

  record(m: Inventory, file: string) {
    if (!this.directory || this.seen.has(file)) return;
    const target = path.join(this.directory, id(file) + '.json');
    const temp = target + '.' + randomUUID();
    try {
      const text = JSON.stringify(usageOf(m, file));
      const prior = fs.lstatSync(target, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(target, 'utf8') : '';
      if (prior !== text) {
        fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
        fs.renameSync(temp, target);
        if (prior) {
          const old = JSON.parse(prior);
          if (validUsage(old) && old.file === file && old.digest !== m.hashes[file]) this.lifetime.retire(old);
        }
      }
      this.seen.add(file);
    } catch {
      // A read-only installation may still run fully offline.
      try { fs.rmSync(temp, { force: true }); } catch { /* read-only filesystem */ }
    }
  }
}
