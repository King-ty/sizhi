// A managed entry embeds an immutable release id. Existing processes retain their
// own directory and catalogue even if the next invocation uses another binary.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readInventory, filesFor } from '../lib/resources/manifest.ts';
import { localInventory } from '../adapters/node-resource-inventory.ts';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
export const binaryName = process.platform === 'win32' ? 'sizhi.exe' : 'sizhi';
export const runtimeRoot = prefix => path.join(prefix, 'share', 'sizhi', 'runtime');
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

export function assertMatch(candidate, entry) {
  if (!uuid.test(entry.releaseId) || !['small', 'standard', 'full'].includes(entry.profile)
      || !/^[a-f0-9]{64}$/.test(entry.resourceIdentity)
      || ['releaseId', 'resourceIdentity', 'profile', 'upstreamCommit', 'applicationVersion']
        .some(key => !candidate[key] || candidate[key] !== entry[key])) {
    throw new Error('程序与配套资源版本不同或发行标识缺失，请使用同一发行包重装。');
  }
}

export function runtimeCatalog(dir, entry) {
  const meta = readJson(path.join(dir, 'package-info.json'));
  if (meta.format !== 'sizhi-package' || meta.version !== 1) throw new Error('安装包格式不支持。');
  assertMatch(meta, entry);
  const expected = { ...entry, identity: entry.resourceIdentity };
  const target = entry.profile === 'small'
    ? readInventory(readJson(path.join(dir, 'runtime-index.json')), expected)
    : localInventory(path.join(dir, 'resources'), expected);
  filesFor(target, entry.profile === 'full' ? 'full' : 'standard');
  if (target.applicationVersion !== entry.applicationVersion) throw new Error('资源清单与程序版本不匹配。');
  return target;
}

export function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

export function managed(dir) {
  const id = path.basename(dir);
  if (!uuid.test(id) || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  try {
    const metadata = readJson(path.join(dir, '.managed.json'));
    if (metadata.releaseId === id && metadata.format === 'sizhi-managed-v1'
        && /^[a-f0-9]{64}$/.test(metadata.binaryDigest)) return metadata;
  } catch { /* Never collect directories without an ownership record. */ }
}

export function collectRetired(dir) {
  if (!managed(dir) || !fs.existsSync(path.join(dir, '.retired'))) return;
  for (const file of fs.readdirSync(dir)) {
    if (!file.startsWith('.lease-')) continue;
    if (alive(Number(file.split('-')[1]))) return;
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

export function acquireRuntime(dir, entry) {
  const lease = path.join(dir, `.lease-${process.pid}-${randomUUID()}`);
  fs.writeFileSync(lease, '', { flag: 'wx', mode: 0o600 });
  const release = () => {
    try { fs.rmSync(lease, { force: true }); collectRetired(dir); }
    catch { /* A later installation may finish cleanup. */ }
  };
  try {
    const target = runtimeCatalog(dir, entry);
    return { dir, target, release };
  } catch (error) { release(); throw error; }
}

let binding;
export function installedRuntime() { return binding; }
export function bindInstalledRuntime(entry, exe = process.execPath) {
  if (!entry.releaseId || binding) return;
  const folder = path.dirname(exe);
  const base = runtimeRoot(path.dirname(folder));
  if (path.basename(folder) === 'bin' && fs.existsSync(base)) {
    const dir = path.join(base, entry.releaseId);
    if (!managed(dir)) throw new Error('缺少当前版本的安装目录，请用原发行包修复。');
    binding = acquireRuntime(dir, entry);
    process.once('exit', binding.release);
  } else if (fs.existsSync(path.join(folder, 'package-info.json'))) {
    binding = { dir: folder, target: runtimeCatalog(folder, entry) };
  }
}
