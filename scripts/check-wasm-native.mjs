#!/usr/bin/env node
// Parity gate: execute the cross-compiled browser WASM model module in Node and compare every
// precomputed entry, every verification vector, and fresh unseen numeric inputs against the
// natively compiled upstream Lean binary. Zero mismatches required.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'public/model-data');
const WASM_MJS = path.join(ROOT, 'public/wasm/bridge_models.mjs');
const NATIVE_BIN = path.join(ROOT, '.cache/bridge/lakeproj/.lake/build/bin/bridge_native');

for (const p of [WASM_MJS, NATIVE_BIN, path.join(DATA_DIR, 'manifest.json')]) {
  if (!fs.existsSync(p)) throw new Error(`WASM/原生对拍缺少前置产物：${path.relative(ROOT, p)}`);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (typeof a === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return deepEqual(ka, kb) && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

async function main() {
  const createFactory = (await import(pathToFileURL(WASM_MJS).href)).default;
  const mod = await createFactory({ locateFile: (file) => path.join(path.dirname(WASM_MJS), file) });
  if (mod._bridge_init_c() !== 1) throw new Error('WASM bridge_init_c 返回失败');

  function wasmEval(modelId, args) {
    const ptr = Number(mod.ccall('bridge_call_c', 'number', ['string', 'string'], [modelId, JSON.stringify(args)]));
    try {
      return JSON.parse(mod.UTF8ToString(ptr));
    } finally {
      mod._bridge_free_c(ptr);
    }
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
  if (manifest.models.length < 20) throw new Error(`接入模型数不足 20：${manifest.models.length}`);

  const cases = [];
  for (const lf of manifest.lawFiles) {
    const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, lf.file), 'utf8'));
    for (const [modelId, payload] of Object.entries(bundle.models)) {
      for (const entry of payload.entries) {
        cases.push({ modelId, args: entry.args, expected: entry.result });
      }
    }
  }
  const vectors = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'verification-vectors.json'), 'utf8'));
  for (const v of vectors) cases.push({ modelId: v.modelId, args: v.args, expected: v.result });

  let mismatch = 0;
  for (const c of cases) {
    const out = wasmEval(c.modelId, c.args);
    if (!out.ok || !deepEqual(out.result, c.expected)) {
      mismatch += 1;
      if (mismatch <= 5) console.error('[parity] 不一致：', c, out);
    }
  }
  if (mismatch > 0) throw new Error(`预计算/验证向量对拍失败：${mismatch}/${cases.length} 不一致`);

  // Fresh numeric values never appearing in the precomputed ladder, run via native --batch vs WASM.
  const freshValues = [111111, 222223, 333337, 456789, 543210, 987654];
  const freshCases = [];
  for (const spec of manifest.models) {
    spec.params.forEach((p, pi) => {
      if (p.kind !== 'option-int' && p.kind !== 'int') return;
      for (const val of freshValues) {
        const args = spec.params.map((q, qi) => {
          if (qi === pi) return val;
          if (q.kind === 'tri') return 'negated';
          if (q.kind === 'option-int' || q.kind === 'int') return 5;
          return null;
        });
        if (args.some((a) => a === null)) continue;
        if (cases.some((c) => c.modelId === spec.id && deepEqual(c.args, args))) continue;
        freshCases.push({ modelId: spec.id, args });
      }
    });
  }

  if (freshCases.length > 0) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-parity-'));
    try {
      const inPath = path.join(tmpDir, 'in.json');
      const outPath = path.join(tmpDir, 'out.json');
      const jobs = freshCases.map((c, i) => ({ key: String(i), modelId: c.modelId, args: c.args }));
      fs.writeFileSync(inPath, JSON.stringify({ jobs }));
      execFileSync(NATIVE_BIN, ['--batch', inPath, outPath], { maxBuffer: 128 * 1024 * 1024 });
      const nativeResults = JSON.parse(fs.readFileSync(outPath, 'utf8')).results;
      let freshBad = 0;
      nativeResults.forEach((r, i) => {
        const w = wasmEval(freshCases[i].modelId, freshCases[i].args);
        if (!r.ok || !w.ok || !deepEqual(w.result, r.result)) {
          freshBad += 1;
          if (freshBad <= 5) console.error('[parity] 新数值不一致：', freshCases[i], 'native=', r, 'wasm=', w);
        }
      });
      if (freshBad > 0) throw new Error(`表外新数值对拍失败：${freshBad}/${freshCases.length} 不一致`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log(`[parity] 通过：模型 ${manifest.models.length} 个，预计算/向量对拍 ${cases.length} 组 0 不一致，表外新数值对拍 ${freshCases.length} 组 0 不一致。`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
