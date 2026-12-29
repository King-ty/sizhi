#!/usr/bin/env node
// CI round trip for the two *public, fictional* bundled examples. No user inputs are accepted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalFsSource, sha256HexBytes } from '../adapters/node-resource-sources.ts';
import { nodeProofHost } from '../adapters/node-proof.ts';
import { nodeSnapshotHost } from '../adapters/node-snapshot.ts';
import { capture, replay } from '../lib/snapshot/run.ts';
import { digest, validHash } from '../lib/snapshot/format.ts';
import { packSnapshot, protect, openSnapshot } from '../lib/snapshot/archive.ts';
import { assertPortableBytes } from './release-privacy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [mode, directory, anchor] = process.argv.slice(2);
const cases = [
  { result: 'pass', includeCase: false, encrypted: false },
  { result: 'pass', includeCase: true, encrypted: true },
  { result: 'rejected', includeCase: false, encrypted: true },
  { result: 'rejected', includeCase: true, encrypted: false },
];

if (!directory || !['create', 'check'].includes(mode)) throw new Error('请指定 create 与新目录，或 check、样例目录和独立的发行来源摘要。');
if (mode === 'check' && !validHash(anchor)) throw new Error('测试命令必须从生成作业另取发行来源摘要。');
if (mode === 'create') fs.mkdirSync(directory);
const current = mode === 'create' ? await nodeSnapshotHost(new LocalFsSource(path.join(root, 'public'))) : undefined;
const noSource = {
  name: 'offline',
  async readJson() { throw new Error('跨端回放试图读取宿主数据。'); },
  async readBytes() { throw new Error('跨端回放试图读取宿主资源。'); },
};
// The replay branch has no resource directory, model inventory or current runtime.
const offline = {
  source: noSource, create: nodeProofHost(noSource).create, hash: sha256HexBytes,
  build: { trusted: [current?.build.trusted[0] ?? anchor] },
};
for (const item of cases) {
  const { result, includeCase, encrypted } = item;
  const name = result + (includeCase ? '-full' : '-environment') + '.sizhi.zip' + (encrypted ? '.age' : '');
  const dest = path.join(directory, name);
  const example = result === 'pass' ? 'selfcheck.example.json' : 'selfcheck.reject.example.json';
  const input = JSON.parse(fs.readFileSync(path.join(root, 'skills/legal-verifier/examples', example), 'utf8'));
  // Intentionally public test vector. Production never derives passwords from file names or arguments.
  const testKey = encrypted ? digest({ publicExample: example }) : undefined;
  if (current) {
    const snapshot = await capture(current, input, { includeCase });
    for (const [id, data] of snapshot.files) assertPortableBytes(Buffer.from(data), id);
    const data = await protect(packSnapshot(snapshot.files), testKey);
    fs.writeFileSync(dest, data, { flag: 'wx' });
    fs.writeFileSync(dest + '.sha256', sha256HexBytes(data) + '\n', { flag: 'wx' });
  }
  const data = fs.readFileSync(dest);
  const receipt = fs.readFileSync(dest + '.sha256', 'utf8');
  const files = await openSnapshot(data, receipt, testKey, sha256HexBytes);
  assert.equal(files.has('case/input.json'), includeCase);
  const reviewed = await replay(offline, files, includeCase ? {} : { input });
  assert.equal(reviewed.matching, true);
  assert.equal(reviewed.report.overall, result);
  console.log(`[snapshot] ${process.platform}/${process.arch} ${name} ${reviewed.assets} 份依赖，完整报告一致`);
}
assert.equal(fs.readdirSync(directory).length, 2 * cases.length);
if (current) console.log(`origin=${current.build.trusted[0]}`);
