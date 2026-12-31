import { canonicalJson } from '../selfcheck/sha256.ts';
import {
  extensions, selectInventory, type Extension, type Inventory,
} from './manifest.ts';

export type ExtensionCatalog = Partial<Record<Extension, Inventory>>;
export type ComponentFiles = ReadonlyMap<string, Uint8Array>;
export const engineChoice = 'Scan 扫描原文，SQLite FTS5 按 BM25 排序。候选结果和顺序可能不同，不影响 Lean 模型计算。';
export const extensionTitles = { sqlite: 'SQLite FTS5 检索', z3: 'Z3 辅助求解', proof: 'Lean 证明' };

export function asExtension(input: unknown): Extension {
  if (!extensions.includes(input as Extension)) throw new Error('组件须为 sqlite、z3 或 proof。');
  return input as Extension;
}

/** Only the release builder chooses these pins. Importing a package cannot add a trusted digest. */
export function extensionCatalog(inventory: Inventory): ExtensionCatalog {
  const result: ExtensionCatalog = {};
  for (const id of extensions) {
    if (inventory.components[id]) result[id] = selectInventory(inventory, id);
  }
  return result;
}

export function extensionTarget(catalog: ExtensionCatalog, id: Extension) {
  const target = catalog[asExtension(id)];
  if (!target) throw new Error(`此程序未声明 ${extensionTitles[id]} 的匹配版本，请先更新程序。`);
  return target;
}

export function compareExtension(target: Inventory, candidate: Inventory) {
  if (candidate.upstreamCommit !== target.upstreamCommit || candidate.applicationVersion !== target.applicationVersion
    || canonicalJson(candidate.files) !== canonicalJson(target.files)
    || canonicalJson(candidate.hashes) !== canonicalJson(target.hashes)) {
    throw new Error('组件与当前程序、语料版本或资源摘要不匹配，请选择同一发行版。');
  }
}

export function verifyFile(target: Inventory, file: string, bytes: Uint8Array, hash: (bytes: Uint8Array) => string) {
  if (!Object.hasOwn(target.files, file) || target.files[file].bytes !== bytes.length || target.hashes[file] !== hash(bytes)) {
    throw new Error(`组件资源长度或 SHA-256 不匹配，拒绝使用 ${file}。请更新对应组件。`);
  }
}

export function verifyExtension(target: Inventory, files: ComponentFiles, hash: (bytes: Uint8Array) => string) {
  for (const name of Object.keys(target.files)) {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`安装包缺少 ${name}。`);
    verifyFile(target, name, bytes, hash);
  }
  if (files.size !== Object.keys(target.files).length) throw new Error('组件包含未声明的文件。');
}
