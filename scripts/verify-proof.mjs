#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { nodeProofHost } from '../adapters/node-proof.ts';
import { resolveNodeResourceSource } from '../cli/node-runtime.mjs';
import { compileGoals } from '../lib/proof/compile.ts';
import { openKernel, budget } from '../lib/proof/client.ts';
import { loadIndex } from '../lib/proof/resources.ts';
import { draftSample, leanTemplate, literal, modes } from '../lib/proof/terms.ts';
import { modelTarget } from '../lib/collide/model-target.ts';
import { isConflict } from '../lib/collide/engine.ts';
import { generateCandidateBindings } from '../lib/collide/candidates.ts';
import { TRI_ORDER, isTri } from '../lib/ir/eval.ts';
import { proofAxioms } from '../lib/proof/version.ts';

const dir = path.resolve('.cache/proof-build');
const upstream = path.resolve('third_party/lean-cn-law/.lake/build/lib/lean');
const env = { ...process.env, LEAN_PATH: [upstream, dir].join(path.delimiter) };
/** @param {string} file */
const lean = file => execFileSync('lean', [file], { encoding: 'utf8', env });
const output = lean('tests/lean/Collision.lean');
const proofs = [...output.matchAll(/'SizhiCollisionProof\.(\w+)' depends on axioms: \[([^\]]*)\]/g)];
assert.deepEqual(proofs.map(p => p[1]), ['missingCondition', 'restoredCondition', 'thresholdConflict', 'exactly21or22',
  'witnessForAnyOtherLimit', 'noConflictAt20', 'allDaysSafeIff']);
for (const p of proofs) assert(p[2].split(', ').every(a => proofAxioms.some(approved => approved === a)));
console.log('[proof] 手写的 7 条定理与公理核对通过。');

const host = nodeProofHost(resolveNodeResourceSource(undefined, { offline: true }));
/** @type {import('./bridge-types.ts').Catalog} */
const catalog = JSON.parse(fs.readFileSync('qa-data/catalog.json', 'utf8'));
const index = await loadIndex(host.source, host.pins, catalog.upstreamCommit);
const selected = new Set(index.models.map(([id]) => id));
const specs = new Map(catalog.models.filter(m => selected.has(m.id)).map(m => [m.id, m]));
assert.equal(specs.size, selected.size);
/** @type {Parameters<typeof compileGoals>[1]} */
const bridge = { getUpstreamCommit: async () => catalog.upstreamCommit, getModelSpec: async id => {
  const spec = specs.get(id);
  assert.ok(spec);
  return spec;
} };
/** @type {string[]} */
const rows = [];
/** @type {boolean[]} */
const expected = [];
/** @type {string[]} */
const labels = [];
/**
 * @param {unknown} goal
 * @param {boolean} ok
 * @param {string} label
 */
function add(goal, ok, label) {
  rows.push(JSON.stringify(goal));
  expected.push(ok);
  labels.push(label);
}
/** @type {import('../lib/ir/types.ts').DraftRule} */
const fixed = { format: 'rule-sandbox-rule', id: 'fixture', title: '合成输入', effectKind: 'permission',
  vars: [], when: [], unless: [], then: 'established' };
/** @type {import('./bridge-types.ts').TestVector[]} */
const vectors = JSON.parse(fs.readFileSync('qa-data/verification-vectors.json', 'utf8'));
const covered = new Set();
for (const v of vectors) {
  if (!selected.has(v.modelId)) continue;
  covered.add(v.modelId);
  const m = specs.get(v.modelId);
  assert.ok(m);
  /** @type {import('../lib/collide/mapping.ts').ModelInputMapping} */
  const mapping = { modelId: m.id, resultExtract: { kind: 'direct' },
    bindings: v.args.map((constValue, argIndex) => ({ source: 'const', constValue, argIndex })) };
  const target = modelTarget(m, catalog.upstreamCommit);
  const value = typeof v.result === 'boolean' ? (v.result ? 'established' : 'negated') : v.result;
  /** @type {import('../lib/collide/target-set.ts').TargetSet} */
  const targets = { version: 1, mode: 'single', models: [{ id: 'model', target, mapping }] };
  assert.ok(isTri(value));
  const [cert] = await compileGoals({ rule: { ...fixed, then: value }, targets, mode: 'strict-equivalence' }, bridge, index);
  add(cert.goal, true, m.id + '/' + v.sampleIndex);
}
assert.equal(covered.size, selected.size);
console.log(`[proof] ${covered.size} 个模型，${rows.length} 个原版向量。`);

for (const a of TRI_ORDER) for (const b of TRI_ORDER) for (const mode of /** @type {(keyof typeof modes)[]} */ (Object.keys(modes))) {
  const n = modes[mode];
  const goal = { kind: 'all', mode: n, domains: [], draft: literal(a), target: literal(b) };
  add(goal, !isConflict(a, b, mode), mode);
  add({ ...goal, kind: 'example' }, isConflict(a, b, mode), mode);
}
/** @type {import('../lib/ir/types.ts').VarDecl[]} */
const vars = ['a', 'b'].map(id => ({ id, type: 'tri', label: id }));
/** @type {import('../lib/ir/types.ts').Expr[]} */
const [a, b] = vars.map(v => ({ kind: 'var', name: v.id }));
/** @type {import('../lib/ir/types.ts').DraftRule} */
const template = { ...fixed, vars, when: [a], unless: [b] };
for (const { bindings } of [generateCandidateBindings(vars)]) {
  for (const then of TRI_ORDER) for (const input of bindings) {
    add(draftSample({ ...template, then }, input), true, 'legacy');
    for (const other of TRI_ORDER) for (const exception of TRI_ORDER) {
      add(draftSample({ ...template, then, else: other, exception }, input), true, 'branches');
    }
  }
}
/** @param {string} suffix */
const find = suffix => index.models.findIndex(([id]) => id.endsWith('.' + suffix));
const x = ['x', 0], y = ['x', 1], yes = ['yes'], no = ['no'];
const q = { kind: 'all', mode: 3, domains: ['tri', 'tri'], draft: ['both', x, y],
  target: ['model', find('art41NationalEffect'), x, y] };
add(q, true, 'restored');
add({ ...q, draft: x }, false, 'missing');
add({ ...q, draft: ['unknown'], mode: 0 }, true, 'unresolved vs opposite');
add({ ...q, draft: ['unknown'] }, false, 'unresolved vs strict');
const days = ['model', find('art42GeneralTimeLimit'), ['known', x], no];
for (const [op, k, ok] of /** @type {const} */ ([['above', 20, true], ['atLeast', 21, true], ['above', 22, false]])) {
  const draft = ['branches', [op, x, ['nat', k]], no, yes, no, no];
  add({ ...q, domains: ['nat'], target: days, draft }, ok, 'days/' + k);
}
const generated = path.join(dir, 'Generated.lean');
fs.writeFileSync(generated, [
  'import SizhiProof', 'open CnLaw.Organization',
  leanTemplate(template), 'def joined (p q : FactStatus) : FactStatus := FactStatus.and p q',
  'example (p q : FactStatus) : joined p q = p.and q := by rfl',
  'example (p q : FactStatus) : draft p q = SizhiProof.legacy p q .established := by rfl',
].join('\n') + '\n');
lean(generated);

const queries = path.join(dir, 'check.ndjson');
const envPath = path.join(dir, 'declarations.ndjson');
const runtime = path.join(dir, 'KernelHarness');
fs.writeFileSync(queries, rows.join('\n') + '\n');
const native = execFileSync(runtime, [envPath, queries], { maxBuffer: 8 << 20, encoding: 'utf8', timeout: 180000 });
const lines = native.trim().split('\n');
assert.equal(lines.length, rows.length);
for (const [i, status] of lines.entries()) {
  assert.notEqual(status, 'invalid', labels[i]);
  assert.equal(status !== 'unsolved', expected[i], labels[i]);
}
console.log(`[proof] 原生内核接受和拒绝的 ${rows.length} 条判定全部符合预期。`);

await budget(180000, new AbortController().signal, async signal => {
  const client = await openKernel(host, index, signal);
  try {
    for (const [i, row] of rows.entries()) {
      const result = await client.check(JSON.parse(row), signal);
      assert.equal(result ?? 'unsolved', lines[i], labels[i]);
    }
    console.log(`[proof] 隔离 WASM 逐项一致，堆大小 ${client.heap} 字节。`);
  } finally { client.close(); }
});

// Bypass the file hash on purpose here, so the negative tests actually reach the native kernel.
const ndjson = fs.readFileSync(envPath, 'utf8');
const forged = path.join(dir, 'reject.ndjson');
const invalid = [
  ndjson.replace('"str":"propext"', '"str":"Injected"'),
  ndjson.replace(/^\{"thm":.*$/m, line => {
    const item = JSON.parse(line);
    item.thm.value = item.thm.type;
    return JSON.stringify(item);
  }),
];
for (const bad of invalid) {
  assert.notEqual(bad, ndjson);
  fs.writeFileSync(forged, bad);
  const rejected = spawnSync(runtime, [forged, queries], { encoding: 'utf8', timeout: 60000 });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr + rejected.stdout, /unapproved axiom|kernel rejected declaration/);
}
fs.rmSync(forged);
console.log('[proof] 已拒绝额外公理和伪造的证明项。');
