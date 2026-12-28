import type { ResultSpec } from '../../lib/bridge/types.ts';
import {
  describeConversion, displayPath, operators, resultChoices, resultPath, unitChoices, validateConversion,
  type ResultExtract, type ResultPath,
} from '../../lib/collide/result-conversion.ts';
import type { CompareOp, UnitTag, VarDecl } from '../../lib/ir/types.ts';
import { unitToZh } from '../../lib/ir/print.ts';

export function UnitSelect({ value, onChange, label }: {
  value: UnitTag; onChange: (value: UnitTag) => void; label: string;
}) {
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value as UnitTag)}>
    {unitChoices.map(u => <option key={u} value={u}>{unitToZh(u) || '无量纲'}</option>)}
  </select>;
}

type Props = { result: ResultSpec; vars: VarDecl[]; value: ResultExtract; onChange: (e: ResultExtract) => void };

function Edit({ choices, vars, value, onChange, depth = 0 }: Omit<Props, 'result'> & {
  choices: ReturnType<typeof resultChoices>; depth?: number;
}) {
  if (!value || depth > 24) return <button type="button" onClick={() => onChange({ kind: 'unset' })}>重置无效条件</button>;
  if ((value.kind === 'and' || value.kind === 'or') && Array.isArray(value.args)) {
    return <fieldset>
      <legend>组合条件</legend>
      <div className="toolbar">
        <select aria-label="组合方式" value={value.kind} onChange={e => onChange({ ...value, kind: e.target.value as 'and' | 'or' })}>
          <option value="and">全部成立</option><option value="or">任一成立</option>
        </select>
        <button type="button" className="btn-small" onClick={() => onChange({ ...value, args: [...value.args, { kind: 'unset' }] })}>添加条件</button>
      </div>
      {value.args.map((child, i) => <div key={i} className="mapping-row">
        <Edit choices={choices} vars={vars} value={child} depth={depth + 1}
          onChange={next => onChange({ ...value, args: value.args.map((x, j) => i === j ? next : x) })} />
        <button type="button" className="btn-small" onClick={() => {
          const args = value.args.filter((_, j) => i !== j);
          onChange(args.length > 1 ? { ...value, args } : (args[0] ?? { kind: 'unset' }));
        }}>删除条件</button>
      </div>)}
    </fieldset>;
  }
  if (value.kind === 'not') return <fieldset>
    <legend>反转判断</legend>
    <Edit choices={choices} vars={vars} value={value.arg} depth={depth + 1} onChange={arg => onChange({ kind: 'not', arg })} />
    <button type="button" className="btn-small" onClick={() => onChange(value.arg)}>取消反转</button>
  </fieldset>;

  const path = resultPath(value);
  const selected = value.kind === 'unset' || !Array.isArray(path) ? -1 : choices.findIndex(c =>
    c.path.length === path.length && c.numeric === (value.kind === 'compare')
      && c.path.every((k, i) => c.listPositions.includes(i) || k === path[i]));
  const fields = vars.filter(v => v.type === 'int');
  const updatePath = (next: ResultPath) => onChange(value.kind === 'compare'
    ? { ...value, path: next } : { kind: 'path', path: next });
  return <>
    <div className="mapping-controls">
      <label>判断对象
        <select aria-label="判断对象" data-testid="result-extract" value={selected} onChange={e => {
          const choice = choices[Number(e.target.value)];
          if (!choice) return onChange({ kind: 'unset' });
          onChange(choice.numeric
            ? { kind: 'compare', path: choice.path, varId: fields[0]?.id ?? '', op: '<=', unit: choice.spec.unit ?? fields[0]?.unit ?? 'none' }
            : choice.path.length ? { kind: 'path', path: choice.path } : { kind: 'direct' });
        }}>
          <option value="-1">选择要判断的返回项</option>
          {choices.map((choice, i) => <option key={i} value={i}>
            {displayPath(choice.path.map((k, j) => choice.listPositions.includes(j) ? '列表项' : k))} · {choice.spec.typeLabel}
          </option>)}
        </select>
      </label>
      {choices[selected]?.listPositions.map(i => <label key={i}>列表下标（从 0 开始）
        <input type="number" min={0} step={1} data-testid="result-list-index" value={path[i] === -1 ? '' : path[i]}
          onChange={e => updatePath(path.map((k, j) => i === j ? (e.target.value === '' ? -1 : Number(e.target.value)) : k))} />
      </label>)}
    </div>
    {value.kind === 'compare' && <div className="mapping-controls">
      <select aria-label="比较变量" data-testid="result-compare-var" value={value.varId} onChange={e => {
        const field = fields.find(v => v.id === e.target.value);
        onChange({ ...value, varId: e.target.value, unit: choices[selected]?.spec.unit ?? field?.unit ?? 'none' });
      }}>
        <option value="">选择数值变量</option>
        {fields.map(v => <option key={v.id} value={v.id}>{v.label}（{unitToZh(v.unit) || '无量纲'}）</option>)}
      </select>
      <select aria-label="比较方向" data-testid="result-compare-op" value={value.op}
        onChange={e => onChange({ ...value, op: e.target.value as CompareOp })}>
        {operators.map(op => <option key={op}>{op}</option>)}
      </select>
      <span>模型返回项</span>
      <UnitSelect label="返回项单位" value={value.unit} onChange={unit => onChange({ ...value, unit })} />
    </div>}
    {choices[selected]?.spec.kind === 'bool' && <p className="muted small">true 为成立，false 为不成立。需要相反方向时可反转判断。</p>}
    {selected >= 0 && depth < 23 && <div className="toolbar">
      <button type="button" className="btn-small" onClick={() => onChange({ kind: 'not', arg: value })}>反转判断</button>
      <button type="button" className="btn-small" onClick={() => onChange({ kind: 'and', args: [value, { kind: 'unset' }] })}>组合条件</button>
    </div>}
  </>;
}

export function ResultConversionEditor({ result, vars, value, onChange }: Props) {
  const choices = resultChoices(result);
  return <div className="mapping-row" data-testid="result-conversion">
    <strong>将模型返回值转成三值判断</strong>
    {!choices.length ? <p>该返回结构没有可用的三值、布尔值或数值。可在模型库查表或单独试算。</p> : <>
      <Edit choices={choices} vars={vars} value={value} onChange={onChange} />
      {!validateConversion(result, value, vars) && <p className="small" data-testid="result-expression">
        判断条件为 {describeConversion(value, vars)}
      </p>}
    </>}
  </div>;
}
