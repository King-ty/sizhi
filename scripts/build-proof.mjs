#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { exportProofPacks } from './proof-environment.mjs';
import { compileProofLibraries } from './proof-libraries.mjs';
import { linkProof } from './proof-link.mjs';
import { resolveEmscriptenEnv } from './wasm-env.mjs';
import { writeResourceHashes } from './runtime-hashes.mjs';
import { inspectDelivery } from './release-privacy.mjs';
import { proofKernel } from '../lib/proof/version.ts';

const dir = path.resolve('.cache/proof-build');
const out = path.join(dir, 'out');
const prefix = execFileSync('lean', ['--print-prefix'], { encoding: 'utf8' }).trim();
const kernel = execFileSync('lean', ['--githash'], { encoding: 'utf8' }).trim();
if (kernel !== proofKernel) throw new Error('Lean 内核版本不同。请使用锁定工具链，或审核适配后更新版本。');
const options = { dir, out, prefix, kernel, env: resolveEmscriptenEnv() };

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const index = exportProofPacks(options);
const libs = await compileProofLibraries(options);
await linkProof(options, libs);
const files = ['kernel.mjs', 'kernel.wasm'].map(file => {
  const data = fs.readFileSync(path.join(out, file));
  return { file, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
});
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ ...index, files }) + '\n');
inspectDelivery(out);
const publicProof = path.resolve('public/proof');
fs.rmSync(publicProof, { recursive: true, force: true });
fs.cpSync(out, publicProof, { recursive: true });
writeResourceHashes(path.resolve('public'));
console.log(`[proof] 内核和声明已登记，共 ${[...files, index.shared, ...index.shards].reduce((n, file) => n + file.bytes, 0)} 字节（另加索引）。`);
