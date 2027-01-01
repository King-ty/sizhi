import { bindingRatio, conversionLine, fixedUnit, previewAmount } from '../../lib/collide/input-conversion.ts';
import { conversionText } from '../../lib/ir/unit-scale.ts';
import type { CollisionSummary } from '../../lib/collide/engine.ts';
import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { useEffect, useState } from 'react';
import type { ParamSpec } from '../../lib/bridge/types.ts';
import type { JsonValue } from '../../lib/bridge/types.ts';
import type { Binding, VarDecl } from '../../lib/ir/types.ts';
import type { MappingBinding } from '../../lib/collide/mapping.ts';
import { unitToZh } from '../../lib/ir/print.ts';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';

interface Props {
  param: ParamSpec;
  pending?: boolean;
  binding: MappingBinding;
  draftVars: VarDecl[];
  preview?: Binding;
  bindings?: MappingBinding[];
  onChange: (next: MappingBinding) => void;
}

function compatibleVars(p: ParamSpec, vars: VarDecl[]): VarDecl[] {
  if (p.kind === 'tri') return vars.filter((v) => v.type === 'tri');
  if (p.kind === 'int' || p.kind === 'option-int') return vars.filter((v) => v.type === 'int');
  return [];
}

function isJsonTextParam(kind: ParamSpec['kind']): boolean {
  return kind === 'struct' || kind === 'list' || kind === 'tuple' || kind === 'option'
    || kind === 'adt' || kind === 'sum' || kind === 'fun-table' || kind === 'fn-expr';
}

export function ParamMappingRow({ param, pending, binding, draftVars, preview, bindings, onChange }: Props) {
  const canBindVar = param.kind === 'tri' || param.kind === 'int' || param.kind === 'option-int';
  const compat = compatibleVars(param, draftVars);
  const selected = compat.find(v => v.id === binding.varId);
  const currentUnit = fixedUnit(param, bindings);
  const ratio = binding.source === 'var' && selected?.type === 'int' && !pending
    ? bindingRatio(param, selected, binding.factor, bindings) : undefined;
  const sample = selected && preview?.[selected.id];
  // A rebind is explicit. Keep an imported factor intact until the user
  // chooses another source or confirms the current unit relationship.
  const { factor: legacy, ...fresh } = binding;
  const [rawConst, setRawConst] = useState<string>(() =>
    isJsonTextParam(param.kind) ? JSON.stringify(binding.constValue ?? defaultArgForParam(param), null, 0) : String(binding.constValue ?? ''),
  );
  const [constError, setConstError] = useState<string>('');

  useEffect(() => {
    if (binding.source !== 'const' || binding.constValue === undefined) return;
    setConstError('');
    setRawConst(isJsonTextParam(param.kind) ? JSON.stringify(binding.constValue) : String(binding.constValue));
  }, [binding.source, binding.constValue, param]);

  const handleConstText = (text: string) => {
    setRawConst(text);
    setConstError('');
    try {
      if (param.kind === 'enum') {
        const t = text.trim();
        onChange({ ...binding, constValue: t.startsWith('"') ? parseExactJson(t) as string : t });
        return;
      }
      if (param.kind === 'tri') {
        const v = text.trim();
        if (v !== 'established' && v !== 'negated' && v !== 'undetermined') throw new Error('须为 established/undetermined/negated');
        onChange({ ...binding, constValue: v });
        return;
      }
      if (param.kind === 'bool') {
        if (text.trim() === 'true') onChange({ ...binding, constValue: true });
        else if (text.trim() === 'false') onChange({ ...binding, constValue: false });
        else throw new Error('须为 true 或 false');
        return;
      }
      if (param.kind === 'int' || param.kind === 'option-int' || param.kind === 'fin') {
        if (param.kind === 'option-int' && text.trim() === 'null') {
          onChange({ ...binding, constValue: null });
          return;
        }
        if (!text.trim()) throw new Error('请填写整数');
        const n = Number(text);
        if (!Number.isFinite(n)) throw new Error('请输入有效数字');
        onChange({ ...binding, constValue: n });
        return;
      }
      const parsed = parseExactJson(text) as JsonValue;
      onChange({ ...binding, constValue: parsed });
    } catch (e) {
      onChange({ ...binding, constValue: undefined });
      setConstError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="mapping-row" data-testid="mapping-row" data-arg-index={param.index}>
      <div className="mapping-head">
        <strong>参数 {param.index + 1}{param.originalName && <> · <code>{param.originalName}</code></>}</strong>
        <span className="tag">{param.typeLabel}</span>
        {currentUnit && currentUnit !== 'none' && <span className="tag">单位：{unitToZh(currentUnit)}</span>}
      </div>
      <div className="mapping-controls">
        <select
          data-testid={`map-source-${param.index}`}
          value={pending ? '' : canBindVar ? binding.source : 'const'}
          onChange={(e) => {
            setConstError('');
            const src = e.target.value as 'var' | 'const';
            if (src === 'var') {
              const firstVar = compat[0];
              onChange({ ...fresh, source: 'var', varId: binding.varId || firstVar?.id, constValue: undefined });
            } else {
              onChange({ ...fresh, source: 'const', constValue: defaultArgForParam(param), varId: undefined });
            }
          }}
        >
          {pending && <option disabled value="">请重新指定映射</option>}
          {canBindVar && <option value="var">绑定草案变量</option>}
          <option value="const">固定值</option>
        </select>

        {pending ? null : binding.source === 'var' && canBindVar ? (
          <>
            <select
              data-testid={`map-var-${param.index}`}
              value={binding.varId ?? ''}
              onChange={(e) => onChange({ ...fresh, varId: e.target.value })}
            >
              {compat.map((v) => (
                <option key={v.id} value={v.id}>{v.label}（{v.id}）</option>
              ))}
            </select>
          </>
        ) : param.kind === 'tri' || param.kind === 'bool' ? (
          <select
            data-testid={`map-const-${param.index}`}
            value={String(binding.constValue)}
            onChange={(e) => {
              const raw = e.target.value;
              onChange({ ...binding, source: 'const', constValue: param.kind === 'bool' ? raw === 'true' : raw });
            }}
          >
            {param.kind === 'tri' ? (
              <>
                <option value="established">成立 (established)</option>
                <option value="undetermined">未定 (undetermined)</option>
                <option value="negated">不成立 (negated)</option>
              </>
            ) : (
              <>
                <option value="true">true</option>
                <option value="false">false</option>
              </>
            )}
          </select>
        ) : (
          <input
            type="text"
            className="const-input"
            data-testid={`map-const-${param.index}`}
            value={rawConst}
            onChange={(e) => handleConstText(e.target.value)}
          />
        )}
      </div>
      {constError && <div className="error-text" data-testid={`map-error-${param.index}`}>{constError}</div>}
      {!pending && (typeof ratio === 'string'
        ? <p role="alert" className="error-text" data-testid={`map-scale-error-${param.index}`}>{ratio}</p>
        : ratio
          ? <div className="small loc-line" data-testid={`map-scale-${param.index}`}>
            <strong>自动换算</strong> · {conversionText(ratio)}
            {typeof sample === 'number' && <div className="muted">边界样本预览 · {previewAmount(sample, ratio)}</div>}
          </div>
          : <div className="muted small">当前映射 · {binding.source === 'const'
            ? <code>{JSON.stringify(binding.constValue ?? null)}</code> : <code>草案变量 {binding.varId}</code>}</div>)}
      {legacy !== undefined && (typeof ratio === 'string' || (!ratio && legacy !== 1)) && (
        <button className="btn-small" type="button" data-testid={`map-rebind-${param.index}`}
          onClick={() => onChange(fresh)}>去掉旧系数，按当前单位重新绑定</button>
      )}
    </div>
  );
}

export function ConversionExample({ summary }: { summary: CollisionSummary }) {
  const row = summary.firstConversion;
  if (!row) return null;
  return <div className="small loc-line" data-testid="applied-conversion">
    <strong>首个有效数值输入 #{row.index} · 模型实参</strong>
    {row.values.map((value, i) => <div key={i}>{conversionLine(value)}</div>)}
  </div>;
}
