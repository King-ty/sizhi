#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { nodeProofHost } from '../adapters/node-proof.ts';
import { resolveNodeResourceSource } from '../cli/node-runtime.mjs';
import { compileGoals } from '../lib/proof/compile.ts';
import { checkSamples } from './proof-samples.mjs';
import { catalogDifferences, proofCoverage } from './proof-coverage.ts';
import { proofCatalog } from './proof-catalog.ts';
import { replayChecks, replayCombination } from './proof-replay.mjs';
import { loadIndex } from '../lib/proof/resources.ts';
import { draftSample, leanTemplate, literal, modes } from '../lib/proof/terms.ts';
import { modelTarget } from '../lib/collide/model-target.ts';
import { isConflict } from '../lib/collide/engine.ts';
import { generateCandidateBindings } from '../lib/collide/candidates.ts';
import { TRI_ORDER, isTri } from '../lib/ir/eval.ts';
import { proofAxioms } from '../lib/proof/version.ts';

const dir = path.resolve('.cache/proof-build');
const upstream = path.resolve('third_party/lean-cn-law/.lake/build/lib/lean');
const env = { ...process.env, LEAN_PATH: [upstream, dir, path.resolve('.cache/bridge/gen-olean')].join(path.delimiter) };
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
/** @type {import('../lib/proof/packs.ts').Manifest} */
const manifest = JSON.parse(fs.readFileSync('public/proof/index.json', 'utf8'));
assert.equal(index.version, 2);
const typed = catalog.models.map(model => {
  if (!('module' in model) || typeof model.module !== 'string') throw new Error('模型缺少上游模块');
  return { ...model, module: model.module };
});
const complete = proofCatalog(typed, catalog.upstreamCommit);
const issues = catalogDifferences(complete.index, manifest.models);
fs.writeFileSync(path.join(dir, 'proof-differences.json'), JSON.stringify(issues, null, 2) + '\n');
assert.deepEqual(issues, [], '模型、签名或编号异常，详见 proof-differences.json');
assert.deepEqual(index.models, complete.index.map(([id, sig]) => [id, sig]));
const byName = new Map(manifest.models.map(([id,, pack]) => [id, pack]));
// Keep the previous collision vectors in addition to the full-catalog checks.
const simple = ['FactStatus', 'Bool', 'Option Nat', 'Nat', 'Int'];
const selected = new Set(typed.filter(m => ['FactStatus', 'Bool'].includes(m.result.typeLabel)
  && m.params.every(p => simple.includes(p.typeLabel))).map(m => m.id));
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
/** @type {number[]} */
const parts = [];
/**
 * @param {unknown} goal
 * @param {boolean} ok
 * @param {string} label
 */
function add(goal, ok, label, pack = 0) {
  parts.push(pack);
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
/** @type {Parameters<typeof replayCombination>[2]} */
const probes = new Map();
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
  const pack = byName.get(m.id);
  if (pack === undefined) throw new Error('缺少模型分包');
  if (!probes.has(pack)) probes.set(pack, { id: m.id, goal: cert.goal });
  add(cert.goal, true, m.id + '/' + v.sampleIndex, pack);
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
add(q, true, 'restored', manifest.models[find('art41NationalEffect')][2]);
add({ ...q, draft: x }, false, 'missing', manifest.models[find('art41NationalEffect')][2]);
add({ ...q, draft: ['unknown'], mode: 0 }, true, 'unresolved vs opposite', manifest.models[find('art41NationalEffect')][2]);
add({ ...q, draft: ['unknown'] }, false, 'unresolved vs strict', manifest.models[find('art41NationalEffect')][2]);
const days = ['model', find('art42GeneralTimeLimit'), ['known', x], no];
for (const [op, k, ok] of /** @type {const} */ ([['above', 20, true], ['atLeast', 21, true], ['above', 22, false]])) {
  const draft = ['branches', [op, x, ['nat', k]], no, yes, no, no];
  add({ ...q, domains: ['nat'], target: days, draft }, ok, 'days/' + k, manifest.models[find('art42GeneralTimeLimit')][2]);
}
// Have Lean itself check generated aliases, including a collision with a later ID.
const names = ['条件一', 'sizhiVar1', 'by', '3%'];
const customTemplate = leanTemplate({
  ...template, vars: names.map(id => ({ id, label: id, type: 'tri' })),
  when: names.map(name => ({ kind: 'var', name })), unless: [],
});
const generated = path.join(dir, 'Generated.lean');
fs.writeFileSync(generated, [
  'import SizhiProof', 'open CnLaw.Organization',
  'namespace AliasCheck', customTemplate, 'end AliasCheck',
  leanTemplate(template), 'def joined (p q : FactStatus) : FactStatus := FactStatus.and p q',
  'example (p q : FactStatus) : joined p q = p.and q := by rfl',
  'example (p q : FactStatus) : draft p q = SizhiProof.legacy p q .established := by rfl',
].join('\n') + '\n');
lean(generated);

await replayChecks(host, manifest, dir, rows, expected, labels, parts);
await replayCombination(host, manifest.upstreamCommit, probes);
checkSamples(manifest, vectors, dir, path.resolve('.cache/bridge'), upstream);
console.log('[proof] 全库每个声明的原模型别名及实参预期值核验通过，共 ' + manifest.models.length);

const coverage = fs.openSync(path.join(dir, 'proof-coverage.jsonl'), 'w');
try {
  for (const row of proofCoverage(typed, manifest, vectors)) fs.writeSync(coverage, JSON.stringify(row) + '\n');
} finally { fs.closeSync(coverage); }
