import type { DraftRule, VarDecl, VarValue } from '../lib/ir/types.ts';
import type { JsonValue, ParamSpec, ModelSpec } from '../lib/bridge/types.ts';
import type { MappingBinding, ModelInputMapping } from '../lib/collide/mapping.ts';
import { defaultExtractForSpec } from '../lib/collide/mapping.ts';
import { defaultArgForParam } from '../lib/bridge/param-defaults.ts';

function defaultJsonForParam(p: ParamSpec): JsonValue {
  switch (p.kind) {
    case 'tri':
      return 'negated';
    case 'bool':
      return false;
    case 'int':
      return 0;
    case 'option-int':
      return null;
    case 'struct': {
      const obj: { [k: string]: JsonValue } = {};
      for (const f of p.fields || []) {
        obj[f.name] = defaultJsonForParam(f as ParamSpec);
      }
      return obj;
    }
    default:
      return defaultArgForParam(p);
  }
}

export function buildStarterForModel(spec: ModelSpec): { rule: DraftRule; mapping: ModelInputMapping } {
  const vars: VarDecl[] = [];
  const bindings: MappingBinding[] = [];
  spec.params.forEach((p) => {
    if (p.kind === 'tri') {
      const id = `x${p.index + 1}`;
      vars.push({ id, label: `条件 ${p.index + 1}`, type: 'tri' });
      bindings.push({ argIndex: p.index, source: 'var', varId: id });
    } else if (p.kind === 'int' || p.kind === 'option-int') {
      const id = `n${p.index + 1}`;
      vars.push({ id, label: `数值参数 ${p.index + 1}`, type: 'int', unit: p.unit && p.unit !== 'none' ? p.unit : undefined });
      bindings.push({ argIndex: p.index, source: 'var', varId: id, factor: 1 });
    } else {
      bindings.push({ argIndex: p.index, source: 'const', constValue: defaultJsonForParam(p) });
    }
  });

  // Provide an initial when condition from first int variable if present to make rule interactive.
  const firstInt = vars.find((v) => v.type === 'int');
  const when = firstInt
    ? [{ kind: 'cmp', op: '>=', left: { kind: 'var', name: firstInt.id }, right: { kind: 'int', value: 20 } } as const]
    : [];

  const rule: DraftRule = {
    format: 'rule-sandbox-rule',
    id: 'draft-starter',
    title: `示例草案：对照《${spec.lawTitle || spec.lawId}》第 ${spec.article} 条`,
    vars,
    when: [...when],
    unless: [],
    then: 'established',
    else: 'negated',
    exception: 'negated',
    effectKind: 'permission',
    sourceNote: '由工作台根据上游模型参数自动生成的虚构示例草案，可自由修改条件或结论。',
  };
  return {
    rule,
    mapping: {
      modelId: spec.id,
      bindings,
      resultExtract: defaultExtractForSpec(spec),
    },
  };
}

export function defaultValueForDraftVar(type: 'tri' | 'int'): VarValue {
  return type === 'tri' ? 'negated' : 0;
}
