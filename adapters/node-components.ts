import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { componentOf, extensions, type Extension, type Inventory } from '../lib/resources/manifest.ts';
import { extensionCatalog, extensionTarget, type ComponentFiles, type ExtensionCatalog, verifyFile, verifyExtension } from '../lib/resources/extensions.ts';
import { parseComponentTar, maxComponentBytes } from './component-archive.ts';
import { localInventory } from './node-resource-inventory.ts';
import { sha256HexBytes } from './node-resource-sources.ts';

declare global {
  var __SIZHI_EXTENSIONS__: ExtensionCatalog | undefined;
}

let dev: ExtensionCatalog | undefined;
export function nodeExtensions() {
  if (globalThis.__SIZHI_EXTENSIONS__) return globalThis.__SIZHI_EXTENSIONS__;
  if (!dev) {
    const dir = fileURLToPath(new URL('../public/', import.meta.url));
    dev = fs.existsSync(path.join(dir, 'model-data/resource-hashes.json')) ? extensionCatalog(localInventory(dir)) : {};
  }
  return dev;
}

export interface ComponentOptions {
  cacheDir?: string;
  installDir?: string;
}
export function installPath(id: Extension, opts: ComponentOptions = {}) {
  if (id === 'sqlite' && (opts.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR)) {
    return path.resolve(opts.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR!);
  }
  const base = opts.cacheDir || process.env.SIZHI_CACHE_DIR || path.join(os.homedir(), '.cache', 'sizhi');
  return path.resolve(base, id === 'sqlite' ? 'search-sqlite-installed' : `${id}-installed`);
}

const marker = 'installed.json';
const formatOf = (id: Extension) => `sizhi-${id}-installed`;
function ownedPath(root: string, file: string) {
  if (file !== marker) componentOf(file);
  let current = path.resolve(root);
  const parts = file.split('/');
  for (const part of ['', ...parts]) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || (current === path.resolve(root, file) ? !stat.isFile() : !stat.isDirectory()))) {
      throw new Error(`安装位置含链接或文件类型异常，已停止操作 ${file}。`);
    }
  }
  return current;
}

interface Receipt {
  format: string;
  version: number;
  installedAt: string;
  upstreamCommit: string;
  applicationVersion?: string;
  identity?: string;
  files: Record<string, { sha256: string; bytes: number }>;
}
function receipt(id: Extension, root: string): Receipt | undefined {
  const file = ownedPath(root, marker);
  if (!fs.existsSync(file)) return;
  const invalid = () => new Error(`无法确认 ${id} 组件目录的归属，未修改该目录。`);
  if (fs.statSync(file).size > 64 * 1024) throw invalid();
  let raw: Receipt;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw invalid(); }
  if (raw?.format !== formatOf(id) || raw.version !== 1 || typeof raw.files !== 'object' || !raw.files
    || typeof raw.upstreamCommit !== 'string' || typeof raw.installedAt !== 'string') throw invalid();
  return raw;
}

function matches(target: Inventory, info: Receipt) {
  return info.upstreamCommit === target.upstreamCommit &&
    (!info.applicationVersion || info.applicationVersion === target.applicationVersion) &&
    Object.keys(target.files).every(file => info.files[file]?.sha256 === target.hashes[file]);
}

export function installedInfo(id: Extension, root: string, verify = false) {
  const target = nodeExtensions()[id];
  const info = receipt(id, root);
  const missing: string[] = [];
  let sizeBytes = 0;
  let damaged = false;
  if (target) for (const name of Object.keys(target.files)) {
    const file = ownedPath(root, name);
    if (!fs.existsSync(file)) { missing.push(name); continue; }
    const size = fs.statSync(file).size;
    sizeBytes += size;
    if (target.files[name].bytes !== size || (verify && sha256HexBytes(fs.readFileSync(file)) !== target.hashes[name])) damaged = true;
  }
  const installed = Boolean(info && target && !missing.length && !damaged && matches(target, info));
  return {
    id, installed, installDir: root, broken: Boolean(info || sizeBytes) && !installed, sizeBytes, missing,
    upstreamCommit: info?.upstreamCommit ?? '', applicationVersion: info?.applicationVersion ?? '',
    installedAt: info?.installedAt ?? '', files: info?.files ?? {},
    identity: info?.identity, available: Boolean(target), targetIdentity: target?.identity,
    targetVersion: target?.applicationVersion, targetUpstream: target?.upstreamCommit,
  };
}

export function readInstalled(root: string, id: Extension, file: string) {
  const info = receipt(id, root);
  if (!info) return null;
  const target = extensionTarget(nodeExtensions(), id);
  if (!matches(target, info)) throw new Error(`${id} 组件与当前语料或程序版本不一致，请运行 sizhi component update ${id}。`);
  if (!Object.hasOwn(target.files, file)) throw new Error('未声明的组件资源。');
  const p = ownedPath(root, file);
  if (fs.statSync(p, { throwIfNoEntry: false })?.size !== target.files[file].bytes) throw new Error(`组件缺件或损坏 ${file}，请更新 ${id}。`);
  const bytes = fs.readFileSync(p);
  verifyFile(target, file, bytes, sha256HexBytes);
  return bytes;
}

export function installationSource(root: string, id: Extension): ResourceSource {
  const info = installedInfo(id, root);
  if (!info.installed) throw new Error(`${id} 安装缺失、损坏或语料版本不一致。请安装或更新索引。`);
  const readBytes = async (file: string) => {
    const bytes = readInstalled(root, id, file);
    if (!bytes) throw new Error(`未安装 ${id}。`);
    return bytes;
  };
  return {
    name: `installed:${root}:${info.installedAt}:${info.identity}`,
    readBytes,
    readJson: async file => JSON.parse((await readBytes(file)).toString('utf8')),
  };
}

export function archiveFiles(id: Extension, archive: Uint8Array) {
  if (!archive.byteLength || archive.byteLength > maxComponentBytes(id)) throw new Error('组件文件大小超出限制。');
  const data = gunzipSync(archive, { maxOutputLength: maxComponentBytes(id) });
  return parseComponentTar(data, extensionTarget(nodeExtensions(), id), sha256HexBytes);
}

export async function fetchComponent(source: ResourceSource, id: Extension) {
  const target = extensionTarget(nodeExtensions(), id);
  const files = new Map<string, Uint8Array>();
  for (const file of Object.keys(target.files)) {
    const bytes = await source.readBytes(file);
    verifyFile(target, file, bytes, sha256HexBytes);
    files.set(file, bytes);
  }
  return files;
}

function transaction<T>(root: string, action: () => T) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  ownedPath(root, marker);
  const lock = path.join(root, '.sizhi-component-lock');
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch { throw new Error('组件安装目录正忙。若上次被中断，请确认没有安装进程再移除 .sizhi-component-lock 空目录。'); }
  try { return action(); }
  finally { fs.rmdirSync(lock); }
}

export function saveComponent(id: Extension, root: string, data: ComponentFiles) {
  const target = extensionTarget(nodeExtensions(), id);
  verifyExtension(target, data, sha256HexBytes);
  return transaction(root, () => {
    const prior = receipt(id, root);
    const files: Receipt['files'] = {};
    for (const [file, bytes] of data) {
      if (fs.existsSync(ownedPath(root, file)) && !prior?.files[file]) throw new Error(`拒绝覆盖不属于本组件的文件 ${file}。`);
      files[file] = { bytes: bytes.length, sha256: target.hashes[file] };
    }
    const info: Receipt = {
      format: formatOf(id), version: 1, applicationVersion: target.applicationVersion, upstreamCommit: target.upstreamCommit,
      identity: target.identity, installedAt: new Date().toISOString(), files,
    };
    const work = fs.mkdtempSync(path.join(root, '.component-'));
    const changes: { file: string; backup?: string; replaced?: boolean }[] = [];
    let clean = true;
    try {
      const entries = new Map(data);
      entries.set(marker, Buffer.from(JSON.stringify(info) + '\n'));
      let i = 0;
      for (const [key, bytes] of entries) {
        const file = ownedPath(root, key);
        const temp = path.join(work, String(i++));
        fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        const backup = fs.existsSync(file) ? temp + '.previous' : undefined;
        if (backup) fs.renameSync(file, backup);
        changes.push({ file, backup });
        fs.renameSync(temp, file);
        changes[changes.length - 1].replaced = true;
      }
      const saved = installedInfo(id, root, true);
      if (!saved.installed) throw new Error('组件落盘回读检查未通过。');
      return saved;
    } catch (error) {
      for (const { file, backup, replaced } of changes.reverse()) {
        try {
          if (replaced) fs.unlinkSync(file);
          if (backup) fs.renameSync(backup, file);
        } catch { clean = false; }
      }
      if (!clean) throw new Error('安装回滚未完成，原组件备份保留在 .component- 临时目录，请检查磁盘。');
      throw error;
    } finally { if (clean) fs.rmSync(work, { recursive: true, force: true }); }
  });
}

export function removeComponent(id: Extension, root: string) {
  if (!fs.existsSync(root)) return 0;
  return transaction(root, () => {
    const prior = receipt(id, root);
    if (!prior) return 0;
    const paths = Object.keys(extensionTarget(nodeExtensions(), id).files)
      .filter(file => Object.hasOwn(prior.files, file)).map(file => ownedPath(root, file));
    let count = 0;
    for (const file of paths) if (fs.existsSync(file)) { fs.unlinkSync(file); count++; }
    fs.unlinkSync(ownedPath(root, marker));
    return count;
  });
}

export function installedOverlay(opts: ComponentOptions) {
  return (file: string) => {
    const id = componentOf(file) as Extension;
    if (!extensions.includes(id)) return null;
    return readInstalled(installPath(id, opts), id, file);
  };
}
