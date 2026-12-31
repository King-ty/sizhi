import { compareExtension, verifyExtension } from '../lib/resources/extensions.ts';
import { type Inventory, inventoryPath, readInventory } from '../lib/resources/manifest.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';

// The sharded proof catalog includes typed bridge entries. Bound both upload and expansion
// separately. Only an explicitly selected proof component gets this allowance.
export function maxComponentBytes(id: string) {
  return (id === 'proof' ? 128 : 64) * 1024 * 1024;
}
const invalid = () => new Error('组件归档损坏，或含有非普通文件、重复文件和未声明的路径。');
const decoder = new TextDecoder('utf-8', { fatal: true });

// Old SQLite packs written by macOS bsdtar may have per-file timestamps
// and provenance. Parse by byte length, ignore only those metadata fields,
// and never use any pax value to construct the path, size or content.
function ignoreLegacyMetadata(data: Uint8Array) {
  if (!data.length || data.length > 4096) throw invalid();
  let start = 0;
  while (start < data.length) {
    const space = data.indexOf(32, start);
    const eq = data.indexOf(61, space + 1);
    const digits = decoder.decode(data.subarray(start, space));
    if (space < 0 || !/^[1-9]\d{0,3}$/.test(digits)) throw invalid();
    const end = start + Number(digits);
    if (end > data.length || data[end - 1] !== 10 || eq <= space || eq >= end - 1) throw invalid();
    const key = decoder.decode(data.subarray(space + 1, eq));
    if (!['mtime', 'atime', 'ctime', 'LIBARCHIVE.xattr.com.apple.provenance',
      'SCHILY.xattr.com.apple.provenance'].includes(key)) throw invalid();
    start = end;
  }
}

/** The shipped archives use short ASCII names. Never expand paths from a tar header on disk. */
function readMembers(data: Uint8Array, allow: Set<string>, legacy: string[]) {
  if (data.length > maxComponentBytes(allow.has('proof/index.json') ? 'proof' : '') || data.length % 512) throw invalid();
  const members = new Map<string, Uint8Array>();
  let offset = 0;
  let pending: string | undefined;
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    if (!header.some(Boolean)) {
      if (pending || data.length - offset < 1024 || data.subarray(offset).some(Boolean)) throw invalid();
      return members;
    }
    const field = (start: number, width: number) => decoder.decode(header.subarray(start, start + width)).replace(/\0.*$/s, '');
    const octal = (start: number, width: number) => {
      const value = field(start, width).trim();
      if (!/^[0-7]+$/.test(value)) throw invalid();
      return parseInt(value, 8);
    };
    const sum = header.reduce((a, b, i) => a + (i >= 148 && i < 156 ? 32 : b), 0);
    if (sum !== octal(148, 8)) throw invalid();
    const size = octal(124, 12);
    const name = field(0, 100);
    const kind = header[156];
    offset += 512;
    if (field(345, 155) || offset + size > data.length) throw invalid();
    if (kind === 120 && !pending && name.startsWith('PaxHeader/')) {
      pending = name.slice('PaxHeader/'.length);
      if (!legacy.includes(pending)) throw invalid();
      ignoreLegacyMetadata(data.subarray(offset, offset + size));
      offset += Math.ceil(size / 512) * 512;
      continue;
    }
    if (pending && (name !== pending || kind !== 48)) throw invalid();
    pending = undefined;
    if (kind === 53 && size === 0 && [...allow].some(file => file.startsWith(name.replace(/\/?$/, '/')))) continue;
    if ((kind !== 0 && kind !== 48) || !allow.has(name) || members.has(name)) throw invalid();
    members.set(name, data.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  throw invalid();
}

export function parseComponentTar(data: Uint8Array, target: Inventory, hash: (bytes: Uint8Array) => string = sha256Hex) {
  const paths = Object.keys(target.files);
  const acceptsLegacy = Boolean(target.components.sqlite);
  const legacy = acceptsLegacy ? ['SHA256SUMS', ...paths.map(f => f.split('/').pop()!)] : [];
  const files = readMembers(data, new Set([...paths, inventoryPath, ...legacy]), legacy);
  if (files.has(inventoryPath)) {
    compareExtension(target, readInventory(JSON.parse(decoder.decode(files.get(inventoryPath)))));
    files.delete(inventoryPath);
  } else if (acceptsLegacy && files.has('SHA256SUMS')) {
    const sums = decoder.decode(files.get('SHA256SUMS')).trim().split(/\r?\n/);
    if (sums.length !== paths.length) throw invalid();
    files.delete('SHA256SUMS');
    for (const name of paths) {
      const short = name.split('/').pop()!;
      if (!sums.includes(`${target.hashes[name]}  ${short}`) || !files.has(short) || files.has(name)) throw invalid();
      files.set(name, files.get(short)!);
      files.delete(short);
    }
  } else throw invalid();
  verifyExtension(target, files, hash);
  return files;
}

export async function importComponent(archive: Blob, target: Inventory) {
  const limit = maxComponentBytes(target.components.proof ? 'proof' : '');
  if (archive.size > limit) throw invalid();
  const input = archive.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await input.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw invalid();
      chunks.push(value);
    }
    return parseComponentTar(new Uint8Array(await new Blob(chunks).arrayBuffer()), target);
  } finally { await input.cancel().catch(() => {}); }
}
