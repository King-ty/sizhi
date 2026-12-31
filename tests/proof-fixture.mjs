import { modelTarget } from '../lib/collide/model-target.ts';
import { makeBackup } from '../lib/collide/workspace.ts';
import { joinTargets } from '../lib/collide/target-set.ts';

/**
 * @param {import('../lib/bridge/types.ts').ModelBridge & {getUpstreamCommit(): Promise<string>}} bridge
 * @param {string} kind
 */
export async function proofFixture(bridge, kind, threshold = 20) {
  const days = kind === 'days';
  const prefix = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.';
  const modelId = prefix + (days ? 'art42GeneralTimeLimit' : 'art41NationalEffect');
  const spec = await bridge.getModelSpec(modelId);
  const target = modelTarget(spec, await bridge.getUpstreamCommit());
  /** @type {import('../lib/ir/types.ts').VarDecl[]} */
  const vars = days ? [{ id: 'days', label: '计期天数', type: 'int', unit: 'workday' }]
    : ['a', 'b'].map(id => ({ id, type: 'tri', label: id }));
  /** @type {import('../lib/ir/types.ts').Expr[]} */
  const args = vars.map(v => ({ kind: 'var', name: v.id }));
  /** @type {import('../lib/ir/types.ts').DraftRule} */
  const rule = {
    format: 'rule-sandbox-rule', id: 'sample', title: '合成规则', effectKind: 'permission', vars,
    when: days ? [{ kind: 'cmp', op: '>', left: args[0], right: { kind: 'int', value: threshold } }]
      : kind === 'missing' ? args.slice(0, 1) : args,
    unless: [], then: 'established', else: 'negated', exception: 'negated',
  };
  /** @type {import('../lib/collide/mapping.ts').MappingBinding[]} */
  const bindings = vars.map((v, argIndex) => ({ argIndex, source: 'var', varId: v.id }));
  if (days) bindings.push({ argIndex: 1, source: 'const', constValue: 'negated' });
  /** @type {import('../lib/collide/mapping.ts').ModelInputMapping} */
  const mapping = { modelId, bindings, resultExtract: { kind: 'direct' } };
  /** @type {import('../lib/collide/target-set.ts').TargetSet} */
  const targets = { version: 1, mode: 'single', models: [{ id: 'm1', target, mapping }] };
  if (kind === 'combined' || kind === 'separate') {
    targets.mode = kind;
    const second = structuredClone(targets.models[0]);
    second.id = 'm2';
    second.mapping.bindings[1] = { argIndex: 1, source: 'const', constValue: 'negated' };
    targets.models.push(second);
    if (kind === 'combined') targets.formula = joinTargets(targets.models, 'or');
  }
  const snapshot = makeBackup({ engine: 'wasm', rule, mapping, target, selectedModelId: modelId, targets });
  return { snapshot, rule, targets, mode: /** @type {const} */ ('strict-equivalence'), knownNat: days };
}
