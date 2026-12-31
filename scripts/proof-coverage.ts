import type { ModelSpec, ParamFieldSpec } from '../lib/bridge/types.ts';
import type { Manifest } from '../lib/proof/packs.ts';
import { inputTreatment } from '../lib/proof/parameters.ts';
import { extractClaimTriValue } from '../lib/selfcheck/claim-value.ts';
import type { TestVector } from './bridge-types.ts';

type Path = (string | number)[];
type Position = {
  argument: number; path: Path; type: string; kind: string; treatment: string;
};

/** Describe the signature, including branches absent from sample zero. The
 * report is QA data only and deliberately never ships in the proof index. */
function* fields(p: ParamFieldSpec, argument: number, path: Path = [], fixed = false): Generator<Position> {
  const treatment = fixed ? 'fixed' : inputTreatment(p);
  yield { argument, path, kind: p.kind, type: p.typeLabel, treatment };
  const child = (field: ParamFieldSpec, ...steps: Path) => fields(field, argument, [...path, ...steps], fixed);
  if (p.kind === 'struct') for (const f of p.fields ?? []) yield* child(f, 'field', f.name);
  if (p.kind === 'tuple') for (const [i, f] of (p.items ?? []).entries()) yield* child(f, 'index', i);
  if (p.kind === 'list' && p.element) yield* child(p.element, 'element');
  if (p.kind === 'adt') for (const c of p.cases ?? []) {
    for (const f of c.fields) yield* child(f, 'case', c.tag, f.name);
  }
  if (p.kind === 'sum') {
    if (p.left) yield* child(p.left, 'inl');
    if (p.right) yield* child(p.right, 'inr');
  }
  if (p.kind === 'option' && p.item) {
    // The scalar payload shares its JSON position with the option itself.
    yield* fields(p.item, argument, [...path, 'some'], fixed || inputTreatment(p.item) !== 'children');
  }
  if (p.kind === 'fun-table' && p.ret) for (const k of p.domainKeys ?? []) {
    yield* child(p.returnsByKey?.[k] ?? p.ret, 'key', k);
  }
  if (p.kind === 'fn-expr') {
    for (const [i, f] of (p.args ?? []).entries()) yield* fields(f, argument, [...path, 'argument', i], true);
    if (p.ret) yield* child(p.ret, 'return-literal');
  }
}

function sampleOutputs(value: TestVector['result']) {
  const selectors = [
    undefined,
    ...Array.isArray(value) ? value.map((_, index) => ({ index }))
      : value && typeof value === 'object' ? Object.keys(value).map(field => ({ field })) : [],
  ];
  return selectors.flatMap(extract => {
    const tri = extractClaimTriValue(value, extract);
    return tri === null ? [] : [{ select: extract ?? 'direct', value: tri }];
  });
}

export function catalogDifferences(expected: Manifest['models'], actual: Manifest['models']) {
  const remaining = new Map(expected.map(([id, signature, pack], slot) => [id, { signature, pack, slot }]));
  const issues: { id: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const [slot, [id, signature, pack]] of actual.entries()) {
    const row = remaining.get(id);
    if (seen.has(id)) issues.push({ id, reason: 'duplicate' });
    else if (!row) issues.push({ id, reason: 'extra' });
    else if (row.signature !== signature) issues.push({ id, reason: 'signature' });
    else if (row.slot !== slot || row.pack !== pack) issues.push({ id, reason: 'position' });
    remaining.delete(id);
    seen.add(id);
  }
  for (const id of remaining.keys()) issues.push({ id, reason: 'missing' });
  return issues;
}

/** Record candidate inputs separately from actual conclusions. Discovering
 * a selector in one fixture never certifies its presence in every branch. */
export function* proofCoverage(models: ModelSpec[], index: Manifest, vectors: TestVector[]) {
  const samples = new Map<string, Map<number, TestVector>>();
  for (const v of vectors) {
    const cases = samples.get(v.modelId) ?? new Map<number, TestVector>();
    if (cases.has(v.sampleIndex)) throw new Error('重复的证明样本 ' + v.modelId);
    cases.set(v.sampleIndex, v);
    samples.set(v.modelId, cases);
  }
  for (const [slot, model] of models.entries()) {
    const cases = samples.get(model.id);
    if (!cases?.has(0)) throw new Error('证明样本缺失 ' + model.id);
    const options = new Map<string, ReturnType<typeof sampleOutputs>[number] & { sampleIndex: number }>();
    for (const v of cases.values()) {
      if (v.args.length !== model.params.length) throw new Error('样本参数数量不同 ' + model.id);
      for (const output of sampleOutputs(v.result)) {
        const key = JSON.stringify(output.select);
        if (!options.has(key)) options.set(key, { ...output, sampleIndex: v.sampleIndex });
      }
    }
    const [id, signature, pack] = index.models[slot];
    if (id !== model.id) throw new Error('证明编号不符 ' + model.id);
    const inputs = model.params.flatMap((p, i) => [...fields(p, i)]);
    const outputs = [...options.values()];
    const dependence = !model.params.length ? 'no-arguments' : !outputs.length ? 'no-tri-in-samples'
      : inputs.some(p => !['fixed', 'unsupported', 'children', 'omit'].includes(p.treatment))
        ? 'quantifier-candidate' : inputs.some(p => p.treatment === 'omit') ? 'omission-only' : 'no-varying-leaf';
    yield { id, signature, slot, pack, inputs, result: model.result, checkedSample: 0, inspectedSamples: cases.size, outputs, dependence };
    samples.delete(id);
  }
  if (samples.size) throw new Error('目录外的证明样本 ' + samples.keys().next().value);
}
