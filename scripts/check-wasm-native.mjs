#!/usr/bin/env node
// Strict parity gate for criterion B & Lean formula evaluator consistency:
// - >=200 supported models across >=8 distinct laws
// - >=5 schema-generated vectors per supported model, schema-validated
// - Live native `--batch` vs live WASM `bridge_call_c` vs stored results: 0 errors, 100% match, no skipped samples
// - Lean `evalLogic` parity between native `--logic-batch` and WASM `logic_eval_c`

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkDslParity } from './check-dsl.mjs';
import { callModelOnModule } from '../adapters/wasm-model-bridge.ts';
import { getNodeWasmBridge, getNodeLogicEval } from '../cli/node-runtime.mjs';
import { validateArgsAgainstSchema } from './schema-samples.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {import('../lib/bridge/types.ts').JsonValue} v
 * @returns {string}
 */
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

async function main() {
  const qaDir = path.join(ROOT, 'qa-data');
  const nativeBin = path.join(ROOT, '.cache/bridge/bin/bridge_native');
  for (const p of [nativeBin, path.join(qaDir, 'manifest.json'), path.join(qaDir, 'verification-vectors.json'), path.join(ROOT, 'public/wasm/wasm-packs.json')]) {
    if (!fs.existsSync(p)) throw new Error(`对拍缺少前置产物：${path.relative(ROOT, p)}`);
  }

  /** @type {import('./bridge-types.ts').QaManifest} */
  const manifest = JSON.parse(fs.readFileSync(path.join(qaDir, 'manifest.json'), 'utf8'));
  const supported = manifest.models.filter((m) => m.supported === true);
  const distinctLaws = new Set(supported.map((m) => m.lawId).filter(Boolean));
  if (supported.length < 200) throw new Error(`可算模型数不足 200：${supported.length}`);
  if (distinctLaws.size < 8) throw new Error(`可算模型覆盖法律不足 8 部：${distinctLaws.size}`);

  /** @type {import('./bridge-types.ts').TestVector[]} */
  const vectors = JSON.parse(fs.readFileSync(path.join(qaDir, 'verification-vectors.json'), 'utf8'));
  const byModel = new Map();
  for (const v of vectors) {
    if (!byModel.has(v.modelId)) byModel.set(v.modelId, []);
    byModel.get(v.modelId).push(v);
  }
  const supportedIds = new Set(supported.map((m) => m.id));
  for (const m of supported) {
    const list = byModel.get(m.id) || [];
    if (list.length < 5) throw new Error(`模型 ${m.id} 的 schema 测试向量不足 5 组：${list.length}`);
    for (const v of list) {
      const err = validateArgsAgainstSchema(m.params || [], v.args);
      if (err) throw new Error(`模型 ${m.id} 测试向量不符合自身参数 schema：${err}`);
    }
  }
  for (const vid of byModel.keys()) {
    if (!supportedIds.has(vid)) throw new Error(`verification-vectors 含非 supported 模型（疑似混入失败样本）：${vid}`);
  }

  // 1. Fresh live native batch over ALL verification vectors (no reliance on stored results alone).
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-parity-'));
  const nativeByKey = new Map();
  try {
    const CHUNK = 15000;
    /** @type {Array<Array<import('./bridge-types.ts').ModelJob & {vecIdx:number}>>} */
    const chunks = [];
    vectors.forEach((v, i) => {
      if (i % CHUNK === 0) chunks.push([]);
      chunks[chunks.length - 1].push({ key: `v${i}`, modelId: v.modelId, args: v.args, vecIdx: i });
    });
    chunks.forEach((jobs, ci) => {
      const inP = path.join(tmpDir, `in_${ci}.json`);
      const outP = path.join(tmpDir, `out_${ci}.json`);
      fs.writeFileSync(inP, JSON.stringify({ jobs }));
      execFileSync(nativeBin, ['--batch', inP, outP], { stdio: 'pipe', timeout: 1_800_000, maxBuffer: 64 * 1024 * 1024 });
      const out = JSON.parse(fs.readFileSync(outP, 'utf8')).results || [];
      for (const r of out) nativeByKey.set(r.key, r);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const wasmBridge = await getNodeWasmBridge(ROOT);
  // A parsed object would already have lost duplicate keys. Exercise both raw bridge entry points.
  const first = vectors[0].modelId;
  const pack = await wasmBridge.resolvePackIndex(first);
  if (pack === null) throw new Error('首个对拍模型缺少 WASM 分包');
  const mod = await wasmBridge.getPackModule(pack);
  for (const raw of [
    '[{"value":1,"value":2}]', '[{"value":2,"value":1}]', '[{"value":1,"value":1}]',
    '[{"value":1,"\\u0076alue":1}]', '[{"nested":[{"🚀":1,"\\ud83d\\ude80":2}]}]',
  ]) {
    const native = JSON.parse(execFileSync(nativeBin, ['--eval', first, raw], { encoding: 'utf8' }));
    const wasm = JSON.parse(callModelOnModule(mod, first, raw));
    const field = raw.includes('nested') ? '$[0].nested[0]["🚀"]' : '$[0].value';
    if (native.ok !== false || wasm.ok !== false || native.error !== wasm.error
      || !native.error?.includes(field + ' 重复赋值')) throw new Error('JSON 重复字段诊断对拍失败：' + field);
  }
  console.log('[parity] 原生与 WASM 直接拒绝同名、同值和转义重复键，路径一致。');
  await checkDslParity();
  const packIdxJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/wasm/wasm-packs.json'), 'utf8'));
  const modelToPack = packIdxJson.modelToPack || {};
  const order = vectors.map((_, i) => i).sort((a, b) => {
    const pa = modelToPack[vectors[a].modelId] ?? -1;
    const pb = modelToPack[vectors[b].modelId] ?? -1;
    return pa !== pb ? pa - pb : a - b;
  });
  let modelErrors = 0;
  let mismatches = 0;
  for (const i of order) {
    const v = vectors[i];
    const n = nativeByKey.get(`v${i}`);
    const w = await wasmBridge.run(v.modelId, v.args);
    if (!n || !n.ok || w.status !== 'ok' || w.result === undefined || n.result === undefined) {
      modelErrors += 1;
      if (modelErrors <= 5) console.error('[parity] 调用错误：', v.modelId, 'native=', n, 'wasm=', w);
      continue;
    }
    const ckN = canonical(n.result);
    const ckW = canonical(w.result);
    const ckStored = canonical(v.result);
    if (ckN !== ckW || ckN !== ckStored) {
      mismatches += 1;
      if (mismatches <= 5) console.error('[parity] 三方结果不一致：', v.modelId, { stored: v.result, native: n.result, wasm: w.result });
    }
  }
  if (modelErrors > 0 || mismatches > 0) {
    throw new Error(`模型原生/WASM 对拍未达标：调用错误 ${modelErrors} 个，结果不一致 ${mismatches} 个（共 ${vectors.length} 组，未跳过任何样本）`);
  }

  // 2. Sample precompute entries against WASM (StaticRunner tables must match live WASM too).
  let precompChecked = 0;
  const preTasks = [];
  for (const lf of manifest.lawFiles) {
    const bundle = JSON.parse(fs.readFileSync(path.join(qaDir, lf.file), 'utf8'));
    for (const [modelId, payload] of Object.entries(bundle.models)) {
      if (!supportedIds.has(modelId)) continue;
      for (const entry of payload.entries.slice(0, 2)) preTasks.push({ modelId, entry });
    }
  }
  preTasks.sort((a, b) => {
    const pa = modelToPack[a.modelId] ?? -1;
    const pb = modelToPack[b.modelId] ?? -1;
    return pa - pb;
  });
  for (const t of preTasks) {
    const w = await wasmBridge.run(t.modelId, t.entry.args);
    if (w.status !== 'ok' || w.result === undefined || canonical(w.result) !== canonical(t.entry.result)) {
      throw new Error(`预计算表与 WASM 不一致：${t.modelId} -> native=${JSON.stringify(t.entry.result)} wasm=${JSON.stringify(w.result)}`);
    }
    precompChecked += 1;
  }

  // 3. Lean formula evaluator parity: native --logic-batch vs WASM logic_eval_c.
  const logicJobs = [];
  const triVals = ['established', 'undetermined', 'negated'];
  for (const a of triVals) {
    for (const b of triVals) {
      logicJobs.push(
        { logic: { op: 'and', args: [{ op: 'var', id: 'x' }, { op: 'var', id: 'y' }] }, results: { x: a, y: b } },
        { logic: { op: 'or', args: [{ op: 'var', id: 'x' }, { op: 'var', id: 'y' }] }, results: { x: a, y: b } },
        { logic: { op: 'implies', a: { op: 'var', id: 'x' }, b: { op: 'var', id: 'y' } }, results: { x: a, y: b } },
        { logic: { op: 'not', arg: { op: 'and', args: [{ op: 'var', id: 'x' }, { op: 'lit', value: b }] } }, results: { x: a } },
        { logic: { op: 'cmp', cmpOp: '<=', a: { op: 'var', id: 'x' }, b: { op: 'var', id: 'y' } }, results: { x: a, y: b } },
      );
    }
  }
  // Struct extraction via field/index + nested Option-like field values.
  logicJobs.push(
    { logic: { op: 'and', args: [{ op: 'var', id: 's', extract: { field: 'violated' } }, { op: 'var', id: 'b' }] }, results: { s: { dutyApplies: 'established', violated: 'negated' }, b: true } },
    { logic: { op: 'var', id: 't', extract: { index: 1 } }, results: { t: ['negated', 'established'] } },
  );

  const tmpL = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-logic-parity-'));
  let nativeLogicResults;
  try {
    const inP = path.join(tmpL, 'in.json');
    const outP = path.join(tmpL, 'out.json');
    fs.writeFileSync(inP, JSON.stringify({ jobs: logicJobs.map((j, i) => ({ key: `l${i}`, logic: j.logic, results: j.results })) }));
    execFileSync(nativeBin, ['--logic-batch', inP, outP], { stdio: 'pipe', timeout: 300_000 });
    nativeLogicResults = JSON.parse(fs.readFileSync(outP, 'utf8')).results;
  } finally {
    fs.rmSync(tmpL, { recursive: true, force: true });
  }
  const wasmLogic = getNodeLogicEval('wasm', ROOT);
  let logicMismatch = 0;
  for (let i = 0; i < logicJobs.length; i += 1) {
    const nr = nativeLogicResults[i];
    const wOut = await wasmLogic(logicJobs[i].logic, logicJobs[i].results);
    if (!nr.ok || wOut !== nr.result) {
      logicMismatch += 1;
      console.error('[logic-parity] 不一致：', logicJobs[i], 'native=', nr, 'wasm=', wOut);
    }
  }
  if (logicMismatch > 0) throw new Error(`Lean 公式求值器原生与 WASM 不一致：${logicMismatch} 组`);

  const summary = {
    supportedModels: supported.length,
    distinctLaws: distinctLaws.size,
    minVectorsPerModel: Math.min(...supported.map((m) => (byModel.get(m.id) || []).length)),
    totalVectorsComparedLive: vectors.length,
    modelCallErrors: modelErrors,
    modelMismatches: mismatches,
    precomputeEntriesChecked: precompChecked,
    logicParityJobs: logicJobs.length,
    logicMismatches: logicMismatch,
  };
  fs.writeFileSync(path.join(ROOT, '.cache/bridge/parity-report.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[parity] 全部通过：可算模型 ${summary.supportedModels} 个（覆盖法律 ${summary.distinctLaws} 部），每模型 schema 向量 ≥${summary.minVectorsPerModel} 组，共 ${vectors.length} 组现场原生 vs 现场 WASM 100% 一致、0 调用错误；预计算抽查 ${precompChecked} 条一致；Lean 公式求值对拍 ${logicJobs.length} 组 100% 一致。`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack || e.message : String(e));
  process.exit(1);
});
