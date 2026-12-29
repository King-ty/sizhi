import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { useEffect, useState } from 'react';
import type { ParamSpec } from '../../lib/bridge/types.ts';
import type { JsonValue } from '../../lib/bridge/types.ts';
import type { VarDecl, VarValue } from '../../lib/ir/types.ts';
import type { MappingBinding } from '../../lib/collide/mapping.ts';
import { unitToZh } from '../../lib/ir/print.ts';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';

interface Props {
  param: ParamSpec;
  pending?: boolean;
  binding: MappingBinding;
  draftVars: VarDecl[];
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

export function ParamMappingRow({ param, pending, binding, draftVars, onChange }: Props) {
  const canBindVar = param.kind === 'tri' || param.kind === 'int' || param.kind === 'option-int';
  const compat = compatibleVars(param, draftVars);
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
        {param.unit && param.unit !== 'none' && <span className="tag">单位：{unitToZh(param.unit)}</span>}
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
              onChange({ ...binding, source: 'var', varId: binding.varId || firstVar?.id, constValue: undefined, factor: binding.factor ?? 1 });
            } else {
              onChange({ ...binding, source: 'const', constValue: defaultArgForParam(param), varId: undefined });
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
              onChange={(e) => onChange({ ...binding, varId: e.target.value })}
            >
              {compat.map((v) => (
                <option key={v.id} value={v.id}>{v.label}（{v.id}）</option>
              ))}
            </select>
            {(param.kind === 'int' || param.kind === 'option-int') && (
              <label className="inline-label">
                ×系数
                <input
                  type="number"
                  step="any"
                  style={{ width: 90 }}
                  data-testid={`map-factor-${param.index}`}
                  value={binding.factor === 0 ? '' : binding.factor ?? 1}
                  onChange={(e) => onChange({ ...binding, factor: Number(e.target.value) })}
                />
              </label>
            )}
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
      <div className="muted small">参数索引 {param.index} · 当前取值预览：<ValuePreview b={binding} /></div>
    </div>
  );
}

function ValuePreview({ b }: { b: MappingBinding }) {
  if (b.source === 'const') return <code>{JSON.stringify(b.constValue as JsonValue ?? null)}</code>;
  const v: VarValue | string = b.varId || '';
  return <code>草案变量 {v}{b.factor && b.factor !== 1 ? ` ×${b.factor}` : ''}</code>;
}
