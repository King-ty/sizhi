import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const macros = [
  /\/Users\/[a-zA-Z0-9_.-]+\//, /\/home\/(?!web_user\/)[\w.-]+\//, /[a-z]:[\\/]Users[\\/][\w.-]+[\\/]/i,
  /\/private\/var\/folders\/[a-zA-Z0-9_-]+\//,
];
const sensitive = [
  /gh[pousr]_[a-zA-Z0-9]{34,}|github_pat_[A-Za-z0-9_]{70,}/,
  /-----BEGIN (?:OPENSSH |EC |RSA |DSA )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{35}/,
];

/** Never echo the matching bytes or absolute location into build or PR logs. */
/** @param {string} text */
function pathOccurrences(text) {
  const found = new Map();
  for (const re of macros) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags + 'g'))) {
      const match = text.slice(m.index, m.index + 256).split(/[\0\r\n]/, 1)[0];
      found.set(match, (found.get(match) ?? 0) + 1);
    }
  }
  return found;
}

/**
 * @param {Buffer} data
 * @param {string} label
 */
export function assertPortableBytes(data, label, executable = false) {
  const home = os.homedir();
  if (home.length > 3 && (data.includes(home + path.sep) || data.includes(home.replaceAll('\\', '/') + '/'))) {
    throw new Error(`交付物包含构建机目录，请清除旧对象并重建（${label}）`);
  }
  const raw = data.toString('latin1');
  const found = pathOccurrences(raw);
  if (found.size) {
    // Stock Node can contain compiler paths in third-party code. Compare exact strings and counts.
    // Check the SEA payload separately with no allowances. Our own home is always forbidden above.
    const original = executable ? pathOccurrences(fs.readFileSync(process.execPath, 'latin1')) : new Map();
    for (const [matched, count] of found) {
      if (count > (original.get(matched) ?? 0)) throw new Error(`交付物包含个人目录，请检查编译路径映射（${label}）`);
    }
  }
  if (sensitive.some(re => re.test(raw))) throw new Error(`交付物疑似含敏感凭据（${label}）`);
}

/** @param {string} root */
export function inspectDelivery(root) {
  /** @param {string} dir */
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (!entry.isFile()) throw new Error('交付目录含非普通文件。');
      const raw = fs.readFileSync(file);
      assertPortableBytes((entry.name.endsWith('.gz') || entry.name.endsWith('.gz.bin')) ? gunzipSync(raw, { maxOutputLength: 256 * 1024 * 1024 }) : raw,
        path.relative(root, file), ['sizhi', 'sizhi.exe'].includes(entry.name));
    }
  }
  visit(root);
}
