import type { CompareOp, Expr, VarDecl } from '../../lib/ir/types.ts';

interface Props {
  expr: Expr;
  vars: VarDecl[];
  index: number;
  prefix: 'when' | 'unless';
  onChange: (next: Expr) => void;
  onRemove: () => void;
}

const OPS: CompareOp[] = ['>=', '>', '<=', '<', '=='];

export function ConditionRow({ expr, vars, index, prefix, onChange, onRemove }: Props) {
  const intVars = vars.filter((v) => v.type === 'int');
  const triVars = vars.filter((v) => v.type === 'tri');
  const kind = expr.kind === 'cmp' ? 'cmp' : expr.kind === 'not' && expr.arg.kind === 'var' ? 'not' : 'tri';

  const switchKind = (nextKind: string) => {
    if (nextKind === 'cmp' && intVars[0]) {
      onChange({ kind: 'cmp', op: '>=', left: { kind: 'var', name: intVars[0].id }, right: { kind: 'int', value: 20 } });
    } else if (nextKind === 'not' && triVars[0]) {
      onChange({ kind: 'not', arg: { kind: 'var', name: triVars[0].id } });
    } else if (triVars[0]) {
      onChange({ kind: 'var', name: triVars[0].id });
    }
  };

  return (
    <div className="cond-row" data-testid={`${prefix}-row`}>
      <select
        data-testid={`${prefix}-kind-${index}`}
        value={kind}
        onChange={(e) => switchKind(e.target.value)}
      >
        <option value="cmp" disabled={!intVars.length}>数值比较</option>
        <option value="tri" disabled={!triVars.length}>三值条件成立</option>
        <option value="not" disabled={!triVars.length}>三值条件不成立</option>
      </select>

      {kind === 'cmp' && expr.kind === 'cmp' ? (
        <>
          <select
            data-testid={`${prefix}-var-${index}`}
            value={expr.left.kind === 'var' ? expr.left.name : intVars[0]?.id}
            onChange={(e) => onChange({ ...expr, left: { kind: 'var', name: e.target.value } })}
          >
            {intVars.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <select
            data-testid={`${prefix}-op-${index}`}
            value={expr.op}
            onChange={(e) => onChange({ ...expr, op: e.target.value as CompareOp })}
          >
            {OPS.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          <input
            type="number"
            className="num-input"
            data-testid={`${prefix}-val-${index}`}
            value={expr.right.kind === 'int' ? expr.right.value : 0}
            onChange={(e) => onChange({ ...expr, right: { kind: 'int', value: Number(e.target.value) } })}
          />
        </>
      ) : kind === 'not' && expr.kind === 'not' && expr.arg.kind === 'var' ? (
        <select
          data-testid={`${prefix}-trivar-${index}`}
          value={expr.arg.name}
          onChange={(e) => onChange({ kind: 'not', arg: { kind: 'var', name: e.target.value } })}
        >
          {triVars.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
      ) : (
        <select
          data-testid={`${prefix}-trivar-${index}`}
          value={expr.kind === 'var' ? expr.name : triVars[0]?.id}
          onChange={(e) => onChange({ kind: 'var', name: e.target.value })}
        >
          {triVars.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
      )}

      <button type="button" className="btn-small btn-ghost" data-testid={`${prefix}-del-${index}`} onClick={onRemove}>删除</button>
    </div>
  );
}
