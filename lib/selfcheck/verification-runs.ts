import { FormulaInputError, ModelInputError } from '../bridge/schema-validate.ts';
import type { JsonValue } from '../bridge/types.ts';
import type { SelfCheckDeps, SelfCheckItem } from './types.ts';
import { checkedStep } from './failure.ts';

type Stage = 'logic' | 'elimination';
export type TriResult = 'established' | 'negated' | 'undetermined';

/** Scope all reuse to one verification. Failures exit through checkedStep and are never cached. */
export function verificationRuns(deps: SelfCheckDeps, checks: SelfCheckItem[]) {
  const models = new Map<string, JsonValue>();
  const formulas = new Map<string, TriResult>();
  const stats = { modelRuns: 0, logicEvals: 0 };
  return {
    stats,
    async model(modelId: string, args: JsonValue[], target: string, stage: 'model' | 'elimination') {
      const key = JSON.stringify([modelId, args]);
      if (models.has(key)) return models.get(key)!;
      const result = await checkedStep(stage, target, checks, async () => {
        stats.modelRuns++;
        const run = await deps.bridge.run(modelId, args);
        if (run.status === 'error' && run.inputError === 'formula') throw new FormulaInputError(run.message || '函数公式无法构造');
        if (run.status === 'error' && run.inputError === 'constraint') throw new ModelInputError(run.message || '参数不满足模型约束');
        if (run.status !== 'ok' || run.result === undefined) throw new Error(run.message || run.status);
        return run.result;
      });
      models.set(key, result);
      return result;
    },
    async logic(ast: JsonValue, results: JsonValue, stage: Stage): Promise<TriResult> {
      const key = JSON.stringify([ast, results]);
      const saved = formulas.get(key);
      if (saved !== undefined) return saved;
      const value = await checkedStep<TriResult>(stage, 'logic_eval', checks, async () => {
        stats.logicEvals++;
        const v = await deps.logicEval(ast, results);
        if (v !== 'established' && v !== 'negated' && v !== 'undetermined') throw new Error('Lean 公式未返回三值');
        return v;
      });
      formulas.set(key, value);
      return value;
    },
  };
}

export type VerificationRuns = ReturnType<typeof verificationRuns>;
