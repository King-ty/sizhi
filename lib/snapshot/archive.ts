import { unzipSync, zipSync } from 'fflate';
import { sha256Hex } from '../selfcheck/sha256.ts';
import {
  type Members, assetPath, decode, encode, maxArchiveBytes, maxExpandedBytes, maxFileBytes, maxFiles, validHash,
} from './format.ts';

const names = ['snapshot.json', 'origin.json', 'runtime.mjs', 'case/input.json', 'case/report.json'];
const invalid = () => new Error('ZIP 归档损坏，含未声明路径、重复成员或超出大小限制。');

function member(name: string) {
  if (names.includes(name)) return;
  if (!name.startsWith('resources/')) throw invalid();
  assetPath(name.slice(10));
}

export function packSnapshot(files: Members) {
  if (files.size > maxFiles) throw invalid();
  let total = 0;
  for (const [name, bytes] of files) {
    member(name);
    total += bytes.length;
    if (!bytes.length || bytes.length > maxFileBytes || total > maxExpandedBytes) throw invalid();
  }
  const zip = zipSync(Object.fromEntries(files), { level: 6, mtime: new Date(2000, 0, 1) });
  if (zip.length > maxArchiveBytes) throw invalid();
  return zip;
}

/** Accept the single-volume, non-ZIP64 format written above. Check both
 * directories before decompression. Files never become filesystem paths. */
function directory(bytes: Uint8Array) {
  const end = bytes.length - 22;
  if (end < 0 || bytes.length > maxArchiveBytes) throw invalid();
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => data.getUint32(at, true);
  const u16 = (at: number) => data.getUint16(at, true);
  if (u32(end) !== 0x06054b50 || u32(end + 4) || u16(end + 20)) throw invalid();
  const count = u16(end + 10);
  let offset = u32(end + 16);
  if (count > maxFiles || !count || u16(end + 8) !== count || u32(end + 12) + offset !== end) throw invalid();
  const base = offset;
  const sizes = new Map<string, number>();
  let local = 0;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || local + 30 > base || u32(offset) !== 0x02014b50 || u32(local) !== 0x04034b50
      || u32(offset + 42) !== local || u16(offset + 30) || u16(offset + 32) || u16(offset + 34)
      || u32(offset + 38) || u16(local + 28) || u16(offset + 8) & ~6 || ![0, 8].includes(u16(offset + 10))) throw invalid();
    const size = u32(offset + 24);
    const packed = u32(offset + 20);
    const length = u16(offset + 28);
    total += size;
    if (!size || !packed || size > maxFileBytes || total > maxExpandedBytes || length > 256
      || (!u16(offset + 10) && size !== packed)) throw invalid();
    for (let j = 0; j < 24; j++) if (bytes[offset + 6 + j] !== bytes[local + 4 + j]) throw invalid();
    const name = decode(bytes.subarray(offset + 46, offset + 46 + length));
    if (name !== decode(bytes.subarray(local + 30, local + 30 + length)) || sizes.has(name)) throw invalid();
    member(name);
    sizes.set(name, size);
    offset += 46 + length;
    local += 30 + length + packed;
    if (local > base || offset > end) throw invalid();
  }
  if (local !== base || offset !== end) throw invalid();
  return sizes;
}

export function unpackSnapshot(bytes: Uint8Array): Members {
  try {
    const sizes = directory(bytes);
    const entries = new Map(Object.entries(unzipSync(bytes)));
    if (entries.size !== sizes.size) throw invalid();
    for (const [key, size] of sizes) if (entries.get(key)?.length !== size) throw invalid();
    return entries;
  } catch { throw invalid(); }
}

const magic = encode('age-encryption.org/v1\n');
export function checkContainer(bytes: Uint8Array, receipt: string, hash: (bytes: Uint8Array) => string = sha256Hex) {
  if (bytes.length > maxArchiveBytes || !bytes.length) throw invalid();
  const expected = receipt.trim().toLowerCase();
  if (!validHash(expected) || expected !== hash(bytes)) throw new Error('外部文件摘要不符。未解密或执行，请核对独立保存的 SHA-256。');
  return magic.every((b, i) => b === bytes[i]);
}

export async function protect(zip: Uint8Array, password?: string) {
  if (password === undefined) return zip;
  if (!password.trim()) throw new Error('加密密码不能为空。');
  const { Encrypter } = await import('age-encryption');
  const cipher = new Encrypter();
  cipher.setPassphrase(password);
  const bytes = await cipher.encrypt(zip);
  if (bytes.length > maxArchiveBytes) throw invalid();
  return bytes;
}

export async function openSnapshot(bytes: Uint8Array, receipt: string, password?: string, hash?: (data: Uint8Array) => string) {
  if (!checkContainer(bytes, receipt, hash)) return unpackSnapshot(bytes);
  if (!password?.trim()) throw new Error('此快照已加密，请在本机输入密码。');
  const { Decrypter } = await import('age-encryption');
  const cipher = new Decrypter();
  cipher.addPassphrase(password);
  let clear: Uint8Array;
  try { clear = await cipher.decrypt(bytes); }
  catch { throw new Error('快照解密失败，请核对密码及文件是否完整。'); }
  try { return unpackSnapshot(clear); }
  finally { clear.fill(0); }
}
