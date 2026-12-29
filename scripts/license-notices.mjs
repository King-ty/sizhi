import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Include exact notices from the pinned packages. Dedupe only identical texts.
export function thirdPartyNotices() {
  const groups = new Map();
  for (const name of ['age-encryption', 'fflate', '@noble/hashes', '@noble/curves', '@scure/base',
    '@noble/ciphers', '@noble/post-quantum']) {
    const directory = path.join(root, 'node_modules', name);
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const notice = fs.readFileSync(path.join(directory, 'LICENSE'), 'utf8').trim();
    if (!notice || pkg.name !== name) throw new Error(`无法读取 ${name} 的许可说明。`);
    const entries = groups.get(notice) || [];
    entries.push(`${name} ${pkg.version} (${pkg.license})`);
    groups.set(notice, entries);
  }
  let out = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8').trimEnd() + '\n';
  for (const [license, labels] of groups) out += '\n' + labels.join('、') + '\n\n```text\n' + license + '\n```\n';
  return out;
}
