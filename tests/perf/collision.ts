import assert from 'node:assert/strict';
import type { DraftRule, VarDecl } from '../../lib/ir/types.ts';
import type { CollisionNode, TargetSet } from '../../lib/collide/target-set.ts';
import { load, peak, reading } from './target.ts';

const flag = (id: string): VarDecl => ({ id, type: 'tri', label: id });
const days: VarDecl = { id: 'days', type: 'int', label: '工作日', unit: 'workday' };

function draft(vars: VarDecl[]): DraftRule {
  return {
    format: 'rule-sandbox-rule', id: 'sample', title: '虚构对照样本', effectKind: 'permission',
    vars, when: vars.filter(v => v.type === 'tri').map(v => ({ kind: 'var', name: v.id })), unless: [],
    then: 'established', else: 'negated', exception: 'undetermined',
  };
}

export async function collision() {
  const { getNodeWasmBridge } = await load('cli/node-runtime.mjs');
  const { runTargetSet } = await load('lib/collide/multi.ts');
  const { planRuleBindings } = await load('lib/collide/candidates.ts');
  const { joinTargets } = await load('lib/collide/target-set.ts');
  const { modelTarget } = await load('lib/collide/model-target.ts');
  const wasm = await getNodeWasmBridge();
  const evaluate = wasm.logicEval();
  const commit = await wasm.getUpstreamCommit();
  const { metrics, facts } = reading();
  async function node(id: string, modelId: string, variables: string[]): Promise<CollisionNode> {
    const spec = await wasm.getModelSpec(modelId);
    return { id, target: modelTarget(spec, commit), mapping: {
      modelId, resultExtract: { kind: 'direct' },
      bindings: variables.map((varId, argIndex) => ({ argIndex, source: 'var', varId })),
    } };
  }
  const mark = await node('mark', 'CnLaw.Semantics.AdministrativePenalty.InvestigationAndNotice.officerMark', ['a', 'b']);
  const term = await node('term', 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit', ['days', 'c']);
  async function run(key: string, rule: DraftRule, models: CollisionNode[], stopAt = 0) {
    const set: TargetSet = models.length === 1 ? { version: 1, mode: 'single', models }
      : { version: 1, mode: 'combined', models, formula: joinTargets(models, 'and') };
    const work = planRuleBindings(rule);
    let cancelledAt = 0;
    const start = performance.now();
    const result = await runTargetSet(rule, set, wasm, evaluate, work, 'both-opposite', {
      isExhaustive: work.exhaustive,
      shouldCancel: () => cancelledAt > 0,
      onProgress(done) { if (done === stopAt) cancelledAt = performance.now(); },
      yieldControl: () => new Promise(resolve => setImmediate(resolve)),
    });
    const end = performance.now();
    const total = result.root ?? result.nodes[0].summary;
    const distinct = new Set(result.scenes.map(s => JSON.stringify(rule.vars.map(v => s.input[v.id]))));
    const errors = result.nodes.reduce((n, { summary }) =>
      n + summary.executionFailureCount + summary.extractionFailureCount + summary.uncoveredCount, 0);
    assert.equal(result.cancelled, stopAt > 0);
    if (stopAt) {
      assert.ok(cancelledAt && result.completedCount < result.plannedCount && !total.exhaustive);
      metrics.cancelMs = end - cancelledAt;
    }
    assert.equal(result.completedCount, stopAt || result.plannedCount);
    assert.equal(result.completedCount, distinct.size);
    assert.equal(total.validCount, distinct.size);
    assert.equal(errors, 0);
    metrics[key + '.valid'] = total.validCount;
    metrics[key + '.duplicates'] = result.scenes.length - distinct.size;
    metrics[key + '.errors'] = errors;
    metrics[key + '.ms'] = end - start;
    metrics[key + '.perSecond'] = total.validCount * 1000 / (end - start);
    facts[key] = result.evidenceLevel + '/' + result.conflictCount;
  }
  const combo = draft([flag('a'), flag('b'), flag('c'), days]);
  await run('tri', draft([flag('a'), flag('b')]), [mark]);
  await run('mixed', draft([flag('c'), days]), [term]);
  await run('combined', combo, [mark, term]);
  await run('cancelled', combo, [mark, term], 64);
  metrics.peakBytes = peak();
  return { metrics, facts };
}
