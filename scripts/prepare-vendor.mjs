#!/usr/bin/env node
// A read-only, local check. Fetching is an explicit, separate operation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkResources } from '../adapters/node-resource-inventory.ts';
import { profileName, filesFor } from '../lib/resources/manifest.ts';
import { currentRelease } from './runtime-hashes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * @param {string} name
 * @param {string} fallback
 */
const flag = (name, fallback) => {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  if (!process.argv[i + 1] || process.argv[i + 1].startsWith('--')) throw new Error(`请给出 ${name} 的值`);
  return process.argv[i + 1];
};

try {
  const qa = process.argv.includes('--include-qa');
  const profile = profileName(flag('--profile', qa ? 'developer' : 'standard'));
  const dir = path.resolve(flag('--dir', path.join(root, 'public')));
  const m = profile === 'small' ? null : checkResources(dir, profile, currentRelease);
  if (qa) {
    const qaDir = path.resolve(flag('--qa-dir', path.join(root, 'qa-data')));
    for (const f of ['manifest.json', 'catalog.json', 'verification-vectors.json']) {
      if (!fs.statSync(path.join(qaDir, f), { throwIfNoEntry: false })?.size) throw new Error(`缺少验收文件 ${f}`);
    }
  }
  console.log(`[vendor] ${profile} 资源就绪，核验 ${m ? filesFor(m, profile).length : 0} 个文件。${m?.identity ?? ''}`);
} catch (e) {
  console.error(`[vendor] ${e instanceof Error ? e.message : String(e)}。未进行下载。可显式获取匹配的发行包，或从锁定上游构建所需组件。`);
  process.exitCode = 1;
}
