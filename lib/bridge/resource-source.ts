export interface ResourceSource {
  readonly name: string;
  readJson(relPath: string): Promise<unknown>;
  readBytes(relPath: string): Promise<Uint8Array>;
}

export function normalizeRelPath(relPath: string): string {
  const raw = String(relPath || '').replace(/\\/g, '/').trim();
  if (!raw) throw new Error('资源相对路径不能为空');
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) throw new Error(`资源路径必须为相对路径：${relPath}`);
  const parts = raw.split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') throw new Error(`资源相对路径不允许包含 .. 段：${relPath}`);
    out.push(p);
  }
  if (out.length === 0) throw new Error(`资源相对路径无效：${relPath}`);
  return out.join('/');
}

export function joinRelPath(base: string, rel: string): string {
  const b = String(base || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const r = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return normalizeRelPath(b ? `${b}/${r}` : r);
}
