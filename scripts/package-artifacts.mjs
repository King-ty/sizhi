#!/usr/bin/env node
// Build a local candidate only. Never publish or edit the download lock.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { portableArchive } from './portable-archive.mjs';
import { fileURLToPath } from 'node:url';
import { checkResources, copyResources, digestFile } from '../adapters/node-resource-inventory.ts';
import { selectInventory, profileName } from '../lib/resources/manifest.ts';
import { currentRelease } from './runtime-hashes.mjs';
import { inspectDelivery } from './release-privacy.mjs';
import { qaFiles } from './stage-resources.mjs';
import { fetchArtifacts } from './fetch-artifacts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'public');
/** @param {import('../lib/resources/manifest.ts').Profile} profile */
export async function packageArtifact(profile, includeQa = false, out = path.join(root, 'release-dist')) {
  if (!['standard', 'developer', 'full', 'sqlite', 'z3', 'proof'].includes(profile)) throw new Error('请选择可交付的资源规格。');
  if (includeQa && profile !== 'developer') throw new Error('仅开发资源包可包含 QA。');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-archive-'));
  const stage = path.join(tmp, 'stage');
  try {
    const selected = selectInventory(checkResources(src, profile, currentRelease), profile);
    copyResources(src, stage, selected);
    checkResources(stage, profile, { ...currentRelease, identity: selected.identity });
    if (includeQa) {
      const qa = path.join(root, 'qa-data');
      fs.mkdirSync(path.join(stage, 'qa-data'));
      for (const name of [...qaFiles, ...fs.readdirSync(qa).filter(n => /^precompute-[\w.-]+\.json$/.test(n))]) {
        fs.copyFileSync(path.join(qa, name), path.join(stage, 'qa-data', name));
      }
    }
    inspectDelivery(stage);
    const name = `sizhi-artifacts-${profile}-v${currentRelease.applicationVersion}.tar.gz`;
    const archive = path.join(tmp, name);
    await portableArchive(archive, stage, fs.readdirSync(stage).sort());
    const sha256 = digestFile(archive);
    await fetchArtifacts({ archive, sha256, profile, identity: selected.identity, destDir: path.join(tmp, 'check'), includeQa });
    fs.mkdirSync(out, { recursive: true });
    fs.copyFileSync(archive, path.join(out, name));
    fs.writeFileSync(path.join(out, name + '.sha256'), `${sha256}  ${name}\n`);
    console.log(`[artifacts] 已回读校验 ${name}，清单 ${selected.identity}`);
    return path.join(out, name);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--profile');
  const profile = profileName(index >= 0 ? process.argv[index + 1] : 'developer');
  await packageArtifact(profile, process.argv.includes('--include-qa'));
}
