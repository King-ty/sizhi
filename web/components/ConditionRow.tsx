import type { CompareOp, Expr, Tri, VarDecl } from '../../lib/ir/types.ts';
import { TRI_ORDER } from '../../lib/ir/eval.ts';
import { triToZh, unitToZh } from '../../lib/ir/print.ts';
import type { Leaf } from '../../lib/ir/condition-graph.ts';

interface Props {
  expr: Leaf;
  vars: VarDecl[];
  index: string;
  prefix: string;
  onChange: (next: Leaf) => void;
  warn: (message: string) => void;
}

const ops: CompareOp[] = ['>=', '>', '<=', '<', '=='];

export function firstLeaf(vars: VarDecl[], preferTri = true): Leaf {
  const tri = vars.find(v => v.type === 'tri');
  const num = vars.find(v => v.type === 'int');
  if (num && (!preferTri || !tri)) return { kind: 'cmp', op: '>=', left: { kind: 'var', name: num.id }, right: { kind: 'int', value: 20 } };
  return tri ? { kind: 'var', name: tri.id } : { kind: 'const', value: 'undetermined' };
}

export function ConditionRow({ expr, vars, index, prefix, onChange, warn }: Props) {
  const intVars = vars.filter(v => v.type === 'int');
  const triVars = vars.filter(v => v.type === 'tri');
  const test = (name: string) => `${prefix}-${name}-${index}`;
  function operand(side: 'left' | 'right', value: Expr) {
    if (expr.kind !== 'cmp') return null;
    const label = side === 'left' ? '左侧' : '右侧';
    const set = (next: Expr) => onChange({ ...expr, [side]: next });
    const other = side === 'left' ? expr.right : expr.left;
    const otherUnit = other.kind === 'var' ? intVars.find(v => v.id === other.name)?.unit ?? 'none' : undefined;
    return <>
      <select aria-label={label + '数值来源'} data-testid={test(side === 'left' ? 'var' : 'right')}
        value={value.kind === 'var' ? value.name : ''}
        onChange={e => set(e.target.value ? { kind: 'var', name: e.target.value } : { kind: 'int', value: 0 })}>
        <option value="">整数常量</option>
        {intVars.map(v => <option key={v.id} value={v.id} disabled={!!otherUnit && (v.unit ?? 'none') !== otherUnit}>
          {v.label}（{unitToZh(v.unit) || '整数'}） · {v.id}
        </option>)}
      </select>
      {value.kind === 'int' && <input type="number" step="1" className="num-input" aria-label={label + '整数'}
        data-testid={test(side === 'left' ? 'left-val' : 'val')} value={value.value} onChange={e => {
          const number = e.target.valueAsNumber;
          if (Number.isSafeInteger(number)) set({ kind: 'int', value: number });
          else warn('请输入完整安全整数，当前仍使用原数值。');
        }} />}
    </>;
  }

  return <div className="cond-row">
    <select aria-label="条件类型" data-testid={test('kind')} value={expr.kind} onChange={e =>
      onChange(e.target.value === 'const' ? { kind: 'const', value: 'undetermined' }
        : e.target.value === 'cmp' ? { kind: 'cmp', op: '>=',
          left: intVars[0] ? { kind: 'var', name: intVars[0].id } : { kind: 'int', value: 0 },
          right: { kind: 'int', value: 20 } }
          : { kind: 'var', name: triVars[0].id })}>
      <option value="var" disabled={!triVars.length}>三值变量</option>
      <option value="const">三值常量</option>
      <option value="cmp">数值比较</option>
    </select>
    {expr.kind === 'cmp' ? <>
      {operand('left', expr.left)}
      <select aria-label="比较方向" data-testid={test('op')} value={expr.op}
        onChange={e => onChange({ ...expr, op: e.target.value as CompareOp })}>
        {ops.map(op => <option key={op} value={op}>{op}</option>)}
      </select>
      {operand('right', expr.right)}
    </> : expr.kind === 'const' ?
      <select aria-label="常量值" data-testid={test('const')} value={expr.value}
        onChange={e => onChange({ kind: 'const', value: e.target.value as Tri })}>
        {TRI_ORDER.map(t => <option key={t} value={t}>{triToZh(t)}</option>)}
      </select> :
      <select aria-label="三值变量" data-testid={test('trivar')} value={expr.name}
        onChange={e => onChange({ kind: 'var', name: e.target.value })}>
        {triVars.map(v => <option key={v.id} value={v.id}>{v.label} · {v.id}</option>)}
      </select>}
  </div>;
}
