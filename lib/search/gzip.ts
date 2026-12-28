// Pure gzip helper using standard DecompressionStream (available in modern browsers and Node >=18; injectable for older hosts).
export type GunzipFn = (bytes: Uint8Array) => Promise<Uint8Array>;

export async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前运行环境缺少标准 DecompressionStream，无法解压 gzip 分包，请注入解压函数');
  }
  const ds = new DecompressionStream('gzip');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(ds);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      parts.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}
