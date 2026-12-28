import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex, canonicalJson } from '../../lib/selfcheck/sha256.ts';
import { runSelfCheck, validateSelfCheckRequest } from '../../lib/selfcheck/engine.ts';
import { getNodeBridge, getNodeLogicEval, loadCorpusBundle, loadNodeCorpusResolver } from '../../cli/node-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('纯 TS SHA-256 与 canonicalJson：与 node:crypto 字节级一致（含边界长度与多字节中文）', () => {
  const lengths = [0, 1, 3, 31, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 65536];
  for (const n of lengths) {
    const bytes = Buffer.alloc(n);
    for (let i = 0; i < n; i += 1) bytes[i] = (i * 131 + 17) & 0xff;
    assert.equal(sha256Hex(bytes), crypto.createHash('sha256').update(bytes).digest('hex'), `byte len=${n}`);
  }
  for (let i = 0; i < 500; i += 1) {
    const s = `法条原文测试《行政许可法》第42条-${i}-` + '界'.repeat(i % 73) + '\u0000🚀' + String.fromCodePoint(0x4e00 + (i % 500));
    assert.equal(sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
  }
  assert.equal(canonicalJson({ b: 1, a: [3, { z: 1, y: 2 }], u: undefined }), '{"a":[3,{"y":2,"z":1}],"b":1}');
  assert.equal(canonicalJson({ a: 1, b: [true, null, '字'] }), canonicalJson({ b: [true, null, '字'], a: 1 }));
});

let cachedDeps = null;
async function getDeps() {
  if (!cachedDeps) {
    const bridge = await getNodeBridge('wasm', ROOT);
    const logicEval = getNodeLogicEval('wasm', ROOT);
    const corpus = loadCorpusBundle(ROOT);
    const corpusResolver = loadNodeCorpusResolver(ROOT);
    cachedDeps = { bridge, logicEval, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit };
  }
  return cachedDeps;
}

test('B4 复现信息：同输入同版本两次 runSelfCheck 的 reportHash/reproducibility 完全一致，改参或改预期哈希改变', async () => {
  const deps = await getDeps();
  const passReq = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.example.json'), 'utf8'));
  const r1 = await runSelfCheck(passReq, deps);
  const r2 = await runSelfCheck(JSON.parse(JSON.stringify(passReq)), deps);
  assert.equal(r1.overall, 'pass', r1.textDiagnostic.slice(0, 400));
  assert.equal(r1.reportHash, r2.reportHash);
  assert.deepEqual(r1.reproducibility, r2.reproducibility);
  assert.equal('evidenceType' in r1.checks[0], false);
  assert.equal('executionStatus' in r1, false);

  const rBad = await runSelfCheck(JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.reject.example.json'), 'utf8')), deps);
  assert.notEqual(r1.reportHash, rBad.reportHash);

  // 只改变与请求参数顺序无关的对象键书写顺序，规范化哈希应保持一致
  const reordered = { caseMaterials: passReq.caseMaterials, quotes: passReq.quotes, logic: passReq.logic, claims: passReq.claims, conclusion: passReq.conclusion };
  const r3 = await runSelfCheck(reordered, deps);
  assert.equal(r3.reportHash, r1.reportHash, '顶层字段书写顺序不同不应改变规范化 reportHash');

  // 核验模型实算输出哈希与 node:crypto 独立计算一致
  const normReq = validateSelfCheckRequest(passReq);
  const manualPayload = {
    upstreamCommit: r1.upstreamCommit,
    corpusContentHash: r1.reproducibility.corpusContentHash,
    input: {
      conclusion: normReq.conclusion,
      claims: normReq.claims,
      logic: normReq.logic,
      quotes: normReq.quotes,
      caseMaterials: normReq.caseMaterials,
    },
    sourceChecks: r1.checks.filter(c => c.origin).map(({ origin, quoteIndex, modelIds, actual }) => ({
      origin, quoteIndex, modelIds, actual,
    })),
    jointElimination: r1.keyFacts.joint,
    modelOutputs: r1.reproducibility.modelOutputs,
    overall: r1.overall,
    computedConclusion: r1.computedConclusion,
  };
  assert.equal(r1.reportHash, crypto.createHash('sha256').update(canonicalJson(manualPayload), 'utf8').digest('hex'));
});
