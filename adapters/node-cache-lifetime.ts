import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { type ResourceUse, validUsage } from '../lib/resources/updates.ts';
import type { Inventory } from '../lib/resources/manifest.ts';

const sessions = new Map<string, () => void>();
let listening = false;

function plainDirectory(base: string, ...parts: string[]) {
  let current = path.resolve(base);
  for (const part of ['', ...parts]) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('避开缓存目录中的链接。');
  }
  return current;
}

function atomicRecord(dir: string, name: string, data: unknown) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, path.join(dir, name));
  } finally { fs.rmSync(temp, { force: true }); }
}

function alive(pid: number) {
  if (pid === process.pid) return true;
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/** Only drop known content-addressed pairs with a size and digest receipt. */
export function forgetDownload(base: string, file: string, digest: string) {
  if (!/^[0-9a-f]{64}$/.test(digest)) return;
  const dir = plainDirectory(base, 'objects', digest.slice(0, 2));
  const name = path.join(dir, digest + path.extname(file));
  const meta = name + '.sizhi-meta.json';
  const size = fs.lstatSync(name, { throwIfNoEntry: false });
  if (!size?.isFile() || !fs.lstatSync(meta, { throwIfNoEntry: false })?.isFile()) return;
  const receipt = JSON.parse(fs.readFileSync(meta, 'utf8'));
  if (receipt.sha256 !== digest || receipt.size !== size.size || !/^[a-f0-9]{64}$/.test(receipt.sourceId)) return;
  fs.unlinkSync(name);
  fs.unlinkSync(meta);
}

function collect(base: string, current: () => ResourceUse[]) {
  const dir = plainDirectory(base, 'retired');
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
  if (!entries.length) return;
  const keep = new Set(current().map(use => use.digest));
  const leases = plainDirectory(base, 'leases');
  for (const name of fs.readdirSync(leases)) {
    const match = /^([0-9]+)-[a-f0-9-]{36}\.json$/.exec(name);
    const file = path.join(leases, name);
    if (!match || !fs.lstatSync(file).isFile()) continue;
    if (!alive(Number(match[1]))) { fs.unlinkSync(file); continue; }
    const hashes = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(hashes)) return;
    for (const hash of hashes) keep.add(hash);
  }
  for (const name of entries) {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!validUsage(old) || keep.has(old.digest)) continue;
    forgetDownload(base, old.file, old.digest);
    fs.unlinkSync(file);
  }
}

export class CacheLifetime {
  private base?: string;
  private lease?: string;
  private current: () => ResourceUse[];

  constructor(base: string | undefined, current: () => ResourceUse[]) {
    this.base = base;
    this.current = current;
  }

  pin(inventory: Inventory) {
    if (!this.base || this.lease) return;
    try {
      const dir = plainDirectory(this.base, 'leases');
      const name = `${process.pid}-${randomUUID()}.json`;
      atomicRecord(dir, name, Object.values(inventory.hashes));
      this.lease = path.join(dir, name);
      sessions.set(this.lease, () => this.release());
      if (!listening) {
        listening = true;
        process.once('exit', () => { for (const close of sessions.values()) close(); });
      }
    } catch { /* A read-only cache cannot be collected by this host. */ }
  }

  retire(old: ResourceUse) {
    if (!this.base || !this.lease) return;
    const key = createHash('sha256').update(old.file + old.digest).digest('hex');
    atomicRecord(plainDirectory(this.base, 'retired'), key + '.json', old);
  }

  release() {
    if (!this.lease || !this.base) return;
    const lease = this.lease;
    sessions.delete(lease);
    this.lease = undefined;
    try {
      fs.rmSync(lease, { force: true });
      collect(this.base, this.current);
    } catch { /* Another reader or a read-only directory may defer reclamation. */ }
  }
}
