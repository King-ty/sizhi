#!/usr/bin/env node
// Independent verification of generated model data against locked corpus and real native execution.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalKey } from '../lib/bridge/json-key.ts';
import { normWs, findCorpusFile } from './build-model-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = {
  ...process.env,
  PATH: `${process.env.PATH || ''}${path.delimiter}${path.join(os.homedir(), '.elan', 'bin')}`,
  PYTHONDONTWRITEBYTECODE: '1',
};

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function verifyBridgeData(root = ROOT) {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/upstream.json'), 'utf8'));
  const subRoot = path.resolve(root, cfg.submodulePath);
  const actualCommit = execFileSync('git', ['-C', subRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (actualCommit !== cfg.commit) throw new Error('submodule commit 与 upstream.json 不一致');

  const dataDir = path.join(root, 'public/model-data');
  const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'));
  if (manifest.format !== 'rule-sandbox-manifest') throw new Error('manifest 格式不正确');
  if (!Array.isArray(manifest.models) || manifest.models.length < 20) {
    throw new Error(`模型数量不足 20：当前 ${manifest.models?.length ?? 0}`);
  }
  const anchorMap = new Map((cfg.sourceAnchors || []).map((a) => [a.file, a.sha256]));
  const anchorChecked = new Set();
  let numericModels = 0;

  for (const m of manifest.models) {
    if (!m.quoteVerified) throw new Error(`模型未标记引文核验通过：${m.id}`);
    if (m.params.some((p) => p.kind === 'int' || p.kind === 'option-int')) numericModels += 1;
    const cf = findCorpusFile(subRoot, m.lawId, m.article);
    if (!cf) throw new Error(`找不到模型对应语料文件：${m.id}`);
    const relFile = path.relative(subRoot, cf).split(path.sep).join('/');
    const buf = fs.readFileSync(cf);
    if (!anchorMap.has(relFile)) throw new Error(`语料文件未在 upstream.json 锁定哈希：${relFile}`);
    if (anchorMap.get(relFile) !== sha256(buf)) throw new Error(`语料哈希不匹配（fail-closed）：${relFile}`);
    anchorChecked.add(relFile);
    if (!normWs(buf.toString('utf8')).includes(normWs(m.quote))) {
      throw new Error(`模型引文未逐字命中语料：${m.id}`);
    }
  }
  if (numericModels < 1) throw new Error('缺少含数值参数（Nat/Int/Option Nat）的模型，无法验证任意数值现场直调');

  // Compare sampled precomputed entries against live native binary batch run.
  const nativeBin = path.join(root, '.cache/bridge/lakeproj/.lake/build/bin/bridge_native');
  if (!fs.existsSync(nativeBin)) throw new Error('原生桥接可执行文件不存在，请先运行 npm run build:models');
  const sampleJobs = [];
  const expected = new Map();
  for (const lawEntry of manifest.lawFiles) {
    const fileJson = JSON.parse(fs.readFileSync(path.join(dataDir, lawEntry.file), 'utf8'));
    for (const [modelId, payload] of Object.entries(fileJson.models)) {
      const entries = payload.entries;
      if (!entries.length) throw new Error(`模型无预计算条目：${modelId}`);
      for (const idx of [0, Math.floor(entries.length / 2)]) {
        const item = entries[idx];
        const key = `smoke-${sampleJobs.length}`;
        sampleJobs.push({ key, modelId, args: item.args });
        expected.set(key, item.result);
      }
    }
  }
  const inPath = path.join(root, '.cache/bridge/smoke_in.json');
  const outPath = path.join(root, '.cache/bridge/smoke_out.json');
  fs.mkdirSync(path.dirname(inPath), { recursive: true });
  fs.writeFileSync(inPath, JSON.stringify({ jobs: sampleJobs }), 'utf8');
  execFileSync(nativeBin, ['--batch', inPath, outPath], { env: ENV, stdio: 'pipe' });
  const outJson = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  for (const r of outJson.results) {
    if (!r.ok) throw new Error(`原生模型冒烟执行失败：${r.key}`);
    if (canonicalKey(r.result) !== canonicalKey(expected.get(r.key))) {
      throw new Error(`原生执行结果与预计算表不一致：${r.key}`);
    }
  }

  // Also test --eval CLI path on first job.
  const first = sampleJobs[0];
  const evalOut = execFileSync(nativeBin, ['--eval', first.modelId, JSON.stringify(first.args)], { env: ENV, encoding: 'utf8' }).trim();
  const evalObj = JSON.parse(evalOut);
  if (!evalObj.ok || canonicalKey(evalObj.result) !== canonicalKey(expected.get(first.key))) {
    throw new Error('--eval 原生执行结果与预计算不一致');
  }

  // Verify WASM module artifact exists and has nonzero size (browser parity tested in Playwright).
  const wasmCandidates = [
    path.join(root, 'public/wasm/bridge_models.wasm'),
  ];
  const wasmPath = wasmCandidates.find((p) => fs.existsSync(p));
  if (!wasmPath || fs.statSync(wasmPath).size < 1024) {
    throw new Error('缺少有效的 WASM 模型模块 public/wasm/bridge_models.wasm，请先运行 npm run build:wasm');
  }

  console.log(`[smoke-bridge] 通过：${manifest.models.length} 个模型引文与哈希全部核对；${sampleJobs.length} 组原生重算与预计算一致；--eval 一致；WASM 文件就绪。`);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyBridgeData();
}
