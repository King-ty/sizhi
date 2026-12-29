import { encode, maxArchiveBytes } from './format.ts';

export function snapshotName(value: string, encrypted: boolean) {
  const name = value.trim().normalize('NFC');
  if (!name || name.length > 96 || /[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(name) || /^\.+$/.test(name)) {
    throw new Error('请输入简短的文件名，不含目录、特殊字符或控制符。');
  }
  return name + (encrypted ? '.sizhi.zip.age' : '.sizhi.zip');
}

export function receiptBytes(hash: string) { return encode(hash + '\n'); }
export function fileSize(bytes: number) { return (bytes / 1024 / 1024).toFixed(2) + ' MiB'; }
export function checkSize(size: number) {
  if (size < 1 || size > maxArchiveBytes) throw new Error('快照文件为空或超过 320 MiB。');
}
