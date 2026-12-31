#!/usr/bin/env node
// Build-data smoke gate: checks submodule pin, quoteVerbatim hash/verbatim consistency, catalog size,
// live native rerun vs precompute consistency, --eval and --logic, and WASM pack artifacts.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalKey } from '../lib/bridge/json-key.ts';
import { normWs } from './build-model-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {Buffer} buf */
function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function verifyBridgeData(root = ROOT) {
  /** @type {{ submodulePath:string, commit:string, sourceAnchors?:{file:string,sha256:string}[] }} */
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/upstream.json'), 'utf8'));
  const subRoot = path.resolve(root, cfg.submodulePath);
  const actualCommit = execFileSync('git', ['-C', subRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (actualCommit !== cfg.commit) throw new Error('submodule commit 与 upstream.json 不一致');

  const dataDir = path.join(root, 'public/model-data');
  const qaDir = path.join(root, 'qa-data');
  /** @type {import('./bridge-types.ts').QaManifest} */
  const manifest = JSON.parse(fs.readFileSync(path.join(qaDir, 'manifest.json'), 'utf8'));
  if (manifest.format !== 'rule-sandbox-manifest') throw new Error('manifest 格式不正确');
  if (!Array.isArray(manifest.models) || manifest.models.length === 0) throw new Error('manifest 模型目录为空');

  const supported = manifest.models.filter((m) => m.supported === true);
  const distinctLawIds = new Set(supported.map((m) => m.lawId).filter(Boolean));
  if (supported.length < 200) throw new Error(`可算模型不足 200 个：当前 ${supported.length}`);
  if (distinctLawIds.size < 8) throw new Error(`可算模型覆盖法律不足 8 部：当前 ${distinctLawIds.size}`);
  if (manifest.supportedCount !== supported.length) throw new Error('manifest.supportedCount 与实际 supported 计数不一致');

  let verbatimChecked = 0;
  for (const m of manifest.models) {
    if (m.quoteVerbatim) {
      if (m.quoteVerified !== true) throw new Error(`quoteVerbatim 为 true 但 quoteVerified 不一致：${m.id}`);
      if (!m.quoteSourceFile || !m.quoteFileSha256) throw new Error(`逐字引文缺少来源文件或哈希：${m.id}`);
      const abs = path.join(subRoot, m.quoteSourceFile);
      if (!fs.existsSync(abs)) throw new Error(`逐字引文来源文件不存在：${m.quoteSourceFile}`);
      const buf = fs.readFileSync(abs);
      if (sha256(buf) !== m.quoteFileSha256) throw new Error(`逐字引文来源文件 SHA-256 不匹配（fail-closed）：${m.quoteSourceFile}`);
      if (!normWs(buf.toString('utf8')).includes(normWs(m.quote))) throw new Error(`标记为逐字但内容未命中语料：${m.id}`);
      verbatimChecked += 1;
    } else if (m.quoteVerified === true) {
      throw new Error(`非逐字模型不应标记 quoteVerified=true：${m.id}`);
    }
  }

  const anchorMap = new Map((cfg.sourceAnchors || []).map((a) => [a.file, a.sha256]));
  for (const [relFile, hash] of anchorMap) {
    const buf = fs.readFileSync(path.join(subRoot, relFile));
    if (sha256(buf) !== hash) throw new Error(`config 锁定锚点哈希不匹配（fail-closed）：${relFile}`);
  }

  const nativeBin = path.join(root, '.cache/bridge/bin/bridge_native');
  if (!fs.existsSync(nativeBin)) throw new Error('原生桥接可执行文件不存在（.cache/bridge/bin/bridge_native），请先运行 npm run build:models');

  /** @type {import('./bridge-types.ts').ModelJob[]} */
  const sampleJobs = [];
  const expected = new Map();
  const supportedSet = new Set(supported.map((m) => m.id));
  outer: for (const lawEntry of manifest.lawFiles) {
    const fileJson = JSON.parse(fs.readFileSync(path.join(qaDir, lawEntry.file), 'utf8'));
    for (const [modelId, payload] of Object.entries(fileJson.models)) {
      if (!supportedSet.has(modelId)) continue;
      const entries = payload.entries;
      if (!entries || entries.length === 0) throw new Error(`可算模型无预计算条目：${modelId}`);
      for (const idx of [0, Math.min(entries.length - 1, Math.floor(entries.length / 2))]) {
        const item = entries[idx];
        const key = `smoke-${sampleJobs.length}`;
        sampleJobs.push({ key, modelId, args: item.args });
        expected.set(key, item.result);
        if (sampleJobs.length >= 3000) break outer;
      }
    }
  }

  const tmpDir = path.join(root, '.cache/bridge');
  const inPath = path.join(tmpDir, 'smoke_in.json');
  const outPath = path.join(tmpDir, 'smoke_out.json');
  fs.writeFileSync(inPath, JSON.stringify({ jobs: sampleJobs }), 'utf8');
  execFileSync(nativeBin, ['--batch', inPath, outPath], { stdio: 'pipe', timeout: 600_000 });
  const outJson = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  for (const r of outJson.results || []) {
    if (!r.ok) throw new Error(`原生模型冒烟执行失败：${r.key} -> ${r.error}`);
    if (canonicalKey(r.result) !== canonicalKey(expected.get(r.key))) {
      throw new Error(`原生执行结果与预计算表不一致：${r.key}`);
    }
  }

  const first = sampleJobs[0];
  const evalOut = execFileSync(nativeBin, ['--eval', first.modelId, JSON.stringify(first.args)], { encoding: 'utf8' }).trim();
  const evalObj = JSON.parse(evalOut);
  if (!evalObj.ok || canonicalKey(evalObj.result) !== canonicalKey(expected.get(first.key))) {
    throw new Error('--eval 原生执行结果与预计算不一致');
  }

  const logicOut = JSON.parse(execFileSync(nativeBin, ['--logic', JSON.stringify({ op: 'and', args: [{ op: 'lit', value: 'established' }, { op: 'not', arg: { op: 'lit', value: 'negated' } }] }), '{}'], { encoding: 'utf8' }).trim());
  if (!logicOut.ok || logicOut.result !== 'established') throw new Error('原生 --logic 求值器冒烟失败');

  const wasmDir = path.join(root, 'public/wasm');
  for (const f of ['bridge_models.wasm', 'bridge_models.mjs', 'wasm-packs.json']) {
    const p = path.join(wasmDir, f);
    if (!fs.existsSync(p) || fs.statSync(p).size < 16) throw new Error(`缺少有效 WASM 产物：public/wasm/${f}`);
  }

  for (const f of ['corpus-bundle.json', 'corpus-registry.json', 'models-index.json']) {
    const p = path.join(dataDir, f);
    if (!fs.existsSync(p) || fs.statSync(p).size < 16) throw new Error(`缺少运行时模型/语料数据文件：public/model-data/${f}`);
  }
  const qaCatalog = path.join(qaDir, 'catalog.json');
  if (!fs.existsSync(qaCatalog) || fs.statSync(qaCatalog).size < 16) throw new Error('缺少开发者验收目录 qa-data/catalog.json（请运行 npm run fetch:artifacts -- --include-qa 或 npm run build:models）');

  console.log(`[smoke-bridge] 通过：目录模型 ${manifest.models.length} 个，可算 ${supported.length} 个（覆盖法律 ID ${distinctLawIds.size} 个），逐字引文哈希与内容核验 ${verbatimChecked} 条全部通过；${sampleJobs.length} 组原生重算与预计算一致；--eval 与 --logic 正常；WASM 分包产物就绪。`);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyBridgeData();
}
