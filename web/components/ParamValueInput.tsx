import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ParamFieldSpec } from '../../lib/bridge/types.ts';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';
import { unitToZh } from '../../lib/ir/print.ts';
import type { UnitTag } from '../../lib/ir/types.ts';

interface Props {
  spec: ParamFieldSpec;
  value: JsonValue;
  onChange: (next: JsonValue) => void;
  baseTestId: string;
  disabled?: boolean;
  onDraftError?: (hasError: boolean, field: string) => void;
}

const TRI_OPTIONS: { value: string; label: string }[] = [
  { value: 'established', label: '成立（established）' },
  { value: 'negated', label: '不成立（negated）' },
  { value: 'undetermined', label: '未知 / 未核实（undetermined）' },
];

function unitSuffix(spec: ParamFieldSpec): string {
  const u = spec.unit && spec.unit !== 'none' ? unitToZh(spec.unit as UnitTag) : '';
  return u ? `（单位：${u}）` : '';
}

function innerOptionIntSpec(p: ParamFieldSpec): ParamFieldSpec {
  return { ...p, kind: 'int', optionInner: undefined, leanType: p.leanType || 'Nat' };
}

// A valid edit in one sibling must not clear the invalid draft in another.
// Removing an editor (e.g. a list item) also discards its pending JSON.
function useDraftError(field: string, notify: Props['onDraftError']) {
  const discard = useRef<(() => void) | null>(null);
  useEffect(() => () => { discard.current?.(); }, []);
  return (invalid: boolean) => {
    discard.current = invalid ? () => notify?.(false, field) : null;
    notify?.(invalid, field);
  };
}

function JsonParamEditor({ spec, value, onChange, baseTestId, disabled, onDraftError: notify }: Props) {
  const onDraftError = useDraftError(baseTestId, notify);
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [errMsg, setErrMsg] = useState('');

  return (
    <div className="pvi-json-editor">
      <textarea
        className="code-area"
        rows={Math.min(10, Math.max(2, text.split('\n').length))}
        data-testid={`${baseTestId}-raw-json`}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          try {
            const parsed = parseExactJson(t) as JsonValue;
            setErrMsg('');
            onDraftError(false);
            onChange(parsed);
          } catch (err) {
            const m = `JSON 格式错误：${err instanceof Error ? err.message : String(err)}`;
            setErrMsg(m);
            onDraftError(true);
          }
        }}
      />
      {errMsg && <div className="error-text small" data-testid={`${baseTestId}-raw-error`}>{errMsg}</div>}
      <div className="muted small">类型：{spec.typeLabel}</div>
    </div>
  );
}

function FnExprControl({ spec, value, onChange, baseTestId, disabled, onDraftError: notify }: Props) {
  const onDraftError = useDraftError(baseTestId, notify);
  const retKind = spec.ret?.kind || 'tri';
  const numArgs = (spec.args || []).length;

  const presets = useMemo(() => {
    const list: { key: string; label: string; make?: () => JsonValue }[] = [];
    if (retKind === 'tri') {
      list.push(
        { key: 'const-established', label: '公式预设：恒定成立（established）', make: () => ({ op: 'lit', value: 'established' }) },
        { key: 'const-negated', label: '公式预设：恒定不成立（negated）', make: () => ({ op: 'lit', value: 'negated' }) },
        { key: 'const-undetermined', label: '公式预设：恒定未知（undetermined）', make: () => ({ op: 'lit', value: 'undetermined' }) },
      );
    } else if (retKind === 'bool') {
      list.push(
        { key: 'const-true', label: '公式预设：恒为真（true）', make: () => ({ op: 'lit', value: true }) },
        { key: 'const-false', label: '公式预设：恒为假（false）', make: () => ({ op: 'lit', value: false }) },
      );
    } else if (retKind === 'int' || retKind === 'option-int') {
      list.push({ key: 'const-int', label: '公式预设：恒定数值（可填下方数值）', make: () => ({ op: 'lit', value: 10 }) });
    }
    if (numArgs >= 1) {
      list.push({ key: 'arg0-ge', label: '条件预设：第 1 个入参 ≥ 阈值（可填阈值）' });
    }
    list.push({ key: 'custom', label: '自定义 JSON 公式（高级）' });
    return list;
  }, [retKind, numArgs]);

  const detectPreset = (v: JsonValue): string => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, JsonValue>;
      if (o.op === 'lit') {
        for (const pr of presets) {
          if (pr.make) {
            const sample = pr.make();
            if (JSON.stringify(sample) === JSON.stringify(o)) return pr.key;
          }
        }
        if (retKind === 'int' || retKind === 'option-int') return 'const-int';
      }
      if (o.op === 'cmp' && o.cmpOp === '>=') return 'arg0-ge';
    }
    return 'custom';
  };

  const [preset, setPreset] = useState<string>(() => detectPreset(value));
  const [threshold, setThreshold] = useState<number>(() => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const args = (value as Record<string, unknown>).args;
      if (Array.isArray(args) && args[1] && typeof args[1] === 'object') {
        const v = (args[1] as Record<string, unknown>).value;
        if (typeof v === 'number') return v;
      }
    }
    return 0;
  });
  const [litInt, setLitInt] = useState<number>(() => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const v = (value as Record<string, unknown>).value;
      if (typeof v === 'number') return v;
    }
    return 10;
  });
  const [jsonText, setJsonText] = useState(() => JSON.stringify(value, null, 2));
  const [jsonErr, setJsonErr] = useState('');

  return (
    <div className="pvi-funexpr" data-testid={`${baseTestId}-wrap`}>
      <select
        data-testid={`${baseTestId}-preset`}
        value={preset}
        disabled={disabled}
        onChange={(e) => {
          const k = e.target.value;
          setPreset(k);
          const found = presets.find((p) => p.key === k);
          if (found?.make) {
            const next = found.make();
            onChange(next);
            setJsonText(JSON.stringify(next, null, 2));
            setJsonErr('');
            onDraftError(false);
          } else if (k === 'arg0-ge') {
            const next: JsonValue = { op: 'cmp', cmpOp: '>=', args: [{ op: 'arg', index: 0 }, { op: 'lit', value: threshold }] };
            onChange(next);
            setJsonText(JSON.stringify(next, null, 2));
            setJsonErr('');
            onDraftError(false);
          } else {
            setJsonText(JSON.stringify(value, null, 2));
          }
        }}
      >
        {presets.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>

      {preset === 'arg0-ge' && (
        <label className="pvi-inline-field small">
          阈值数值：
          <input
            type="number"
            data-testid={`${baseTestId}-threshold`}
            value={threshold}
            disabled={disabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              setThreshold(n);
              const next: JsonValue = { op: 'cmp', cmpOp: '>=', args: [{ op: 'arg', index: 0 }, { op: 'lit', value: n }] };
              onChange(next);
              setJsonText(JSON.stringify(next, null, 2));
            }}
          />
        </label>
      )}

      {preset === 'const-int' && (
        <label className="pvi-inline-field small">
          常量数值：
          <input
            type="number"
            data-testid={`${baseTestId}-lit-int`}
            value={litInt}
            disabled={disabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              setLitInt(n);
              const next: JsonValue = { op: 'lit', value: n };
              onChange(next);
              setJsonText(JSON.stringify(next, null, 2));
            }}
          />
        </label>
      )}

      {preset === 'custom' && (
        <div>
          <textarea
            className="code-area"
            rows={3}
            data-testid={`${baseTestId}-json`}
            value={jsonText}
            disabled={disabled}
            onChange={(e) => {
              const t = e.target.value;
              setJsonText(t);
              try {
                const parsed = parseExactJson(t) as JsonValue;
                setJsonErr('');
                onDraftError(false);
                onChange(parsed);
              } catch (err) {
                const m = `JSON 公式语法错误：${err instanceof Error ? err.message : String(err)}`;
                setJsonErr(m);
                onDraftError(true);
              }
            }}
          />
          {jsonErr && <div className="error-text small" data-testid={`${baseTestId}-json-error`}>{jsonErr}</div>}
        </div>
      )}
    </div>
  );
}

export function ParamValueInput(props: Props) {
  const { spec, value, onChange, baseTestId, disabled = false } = props;
  const [rawMode, setRawMode] = useState(false);

  const toggleBtn = (
    <button
      type="button"
      className="btn-link small"
      data-testid={`${baseTestId}-toggle-json`}
      onClick={() => setRawMode((m) => !m)}
    >
      {rawMode ? '返回中文控件' : 'JSON 编辑'}
    </button>
  );

  if (rawMode) {
    return (
      <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
        <div className="pvi-topline">{toggleBtn}</div>
        <JsonParamEditor {...props} />
      </div>
    );
  }

  switch (spec.kind) {
    case 'tri':
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <select
            data-testid={baseTestId}
            value={typeof value === 'string' ? value : 'undetermined'}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          >
            {TRI_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {toggleBtn}
        </div>
      );

    case 'bool':
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <select
            data-testid={baseTestId}
            value={value === true ? 'true' : value === false ? 'false' : 'true'}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value === 'true')}
          >
            <option value="true">是（true）</option>
            <option value="false">否（false）</option>
          </select>
          {toggleBtn}
        </div>
      );

    case 'int': {
      const allowed = spec.allowedNumbers;
      const curStr = value === null || value === undefined ? '' : (typeof value === 'string' ? value : String(value));
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          {Array.isArray(allowed) && allowed.length > 0 ? (
            <select data-testid={baseTestId} value={curStr} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
              {allowed.map((n) => <option key={n} value={String(n)}>{n}{unitSuffix(spec)}</option>)}
            </select>
          ) : (
            <input
              type="text"
              inputMode="numeric"
              data-testid={baseTestId}
              value={curStr}
              placeholder={`输入整数${spec.leanType === 'Int' ? '' : '（非负）'}${unitSuffix(spec)}`}
              disabled={disabled}
              onChange={(e) => {
                const t = e.target.value.trim();
                if (t === '') { onChange(null); return; }
                const n = Number(t);
                onChange(Number.isInteger(n) ? n : (e.target.value as unknown as JsonValue));
              }}
            />
          )}
          <span className="muted small">{unitSuffix(spec)}</span>
          {toggleBtn}
        </div>
      );
    }

    case 'option-int': {
      const isNull = value === null || value === undefined;
      const inner = innerOptionIntSpec(spec);
      return (
        <div className="pvi-wrap pvi-group" data-testid={`${baseTestId}-group`}>
          <label className="inline-label small">
            <input type="checkbox" data-testid={`${baseTestId}-none`} checked={isNull} disabled={disabled} onChange={(e) => onChange(e.target.checked ? null : defaultArgForParam(inner))} />
            空值（未核实 / null）
          </label>
          {!isNull && (
            <ParamValueInput spec={inner} value={value} onChange={onChange} baseTestId={baseTestId} disabled={disabled} onDraftError={props.onDraftError} />
          )}
        </div>
      );
    }

    case 'option': {
      const isNull = value === null || value === undefined;
      const inner: ParamFieldSpec = spec.item || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' };
      return (
        <div className="pvi-wrap pvi-group" data-testid={`${baseTestId}-group`}>
          <label className="inline-label small">
            <input type="checkbox" data-testid={`${baseTestId}-none`} checked={isNull} disabled={disabled} onChange={(e) => onChange(e.target.checked ? null : defaultArgForParam(inner))} />
            空值（无 / null）
          </label>
          {!isNull && (
            <ParamValueInput spec={inner} value={value} onChange={onChange} baseTestId={baseTestId} disabled={disabled} onDraftError={props.onDraftError} />
          )}
        </div>
      );
    }

    case 'string':
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <input type="text" data-testid={baseTestId} value={typeof value === 'string' ? value : ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
          {toggleBtn}
        </div>
      );

    case 'enum':
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <select data-testid={baseTestId} value={typeof value === 'string' ? value : ''} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
            {(spec.values || []).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          {toggleBtn}
        </div>
      );

    case 'fin': {
      const size = Number.isInteger(spec.size) && Number(spec.size) > 0 ? Number(spec.size) : 1;
      const cur = typeof value === 'number' ? value : 0;
      if (size <= 20) {
        return (
          <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
            <select data-testid={baseTestId} value={String(cur)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
              {Array.from({ length: size }, (_, k) => <option key={k} value={String(k)}>{k}</option>)}
            </select>
          </div>
        );
      }
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <input type="text" inputMode="numeric" data-testid={baseTestId} value={String(cur)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
          <span className="muted small">范围 0..{size - 1}</span>
        </div>
      );
    }

    case 'list': {
      const arr = Array.isArray(value) ? value : [];
      const elemSpec: ParamFieldSpec = spec.element || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' };
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          {arr.map((item, idx) => (
            <div key={idx} className="pvi-list-item">
              <ParamValueInput
                spec={{ ...elemSpec, name: `${spec.name}[${idx}]` }}
                value={item}
                onChange={(next) => { const copy = arr.slice(); copy[idx] = next; onChange(copy); }}
                baseTestId={`${baseTestId}-item-${idx}`}
                disabled={disabled}
                onDraftError={props.onDraftError}
              />
              <button type="button" className="btn-small" data-testid={`${baseTestId}-remove-${idx}`} disabled={disabled} onClick={() => onChange(arr.filter((_, j) => j !== idx))}>删除</button>
            </div>
          ))}
          <button type="button" className="btn-small" data-testid={`${baseTestId}-add`} disabled={disabled} onClick={() => onChange([...arr, defaultArgForParam(elemSpec)])}>+ 添加列表项</button>
          {toggleBtn}
        </div>
      );
    }

    case 'tuple': {
      const items = spec.items || [];
      const arr = Array.isArray(value) ? value : [];
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          {items.map((it, idx) => (
            <div key={idx} className="pvi-subfield">
              <div className="muted small">子项 {idx + 1}（{it.typeLabel}）</div>
              <ParamValueInput
                spec={it}
                value={arr[idx] !== undefined ? arr[idx] : defaultArgForParam(it)}
                onChange={(next) => { const copy = items.map((s, j) => (j === idx ? next : (arr[j] !== undefined ? arr[j] : defaultArgForParam(s)))); onChange(copy); }}
                baseTestId={`${baseTestId}-item-${idx}`}
                disabled={disabled}
                onDraftError={props.onDraftError}
              />
            </div>
          ))}
          {toggleBtn}
        </div>
      );
    }

    case 'struct': {
      const fields = spec.fields || [];
      const obj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, JsonValue>) : {};
      return (
        <div className="pvi-group pvi-struct" data-testid={baseTestId}>
          {fields.map((f) => (
            <div key={f.name} className="pvi-subfield">
              <div className="small"><code>{f.name}</code> <span className="muted">（{f.typeLabel}{unitSuffix(f)}）</span></div>
              <ParamValueInput
                spec={f}
                value={f.name in obj ? obj[f.name] : defaultArgForParam(f)}
                onChange={(next) => onChange({ ...obj, [f.name]: next })}
                baseTestId={`${baseTestId}-field-${f.name}`}
                disabled={disabled}
                onDraftError={props.onDraftError}
              />
            </div>
          ))}
          {toggleBtn}
        </div>
      );
    }

    case 'adt': {
      const cases = spec.cases || [];
      const cur = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, JsonValue>) : {};
      const tag = typeof cur.tag === 'string' ? cur.tag : (cases[0]?.tag || '');
      const active = cases.find((c) => c.tag === tag) || cases[0];
      const fieldsObj = cur.fields && typeof cur.fields === 'object' && !Array.isArray(cur.fields) ? (cur.fields as Record<string, JsonValue>) : {};
      return (
        <div className="pvi-group pvi-adt" data-testid={baseTestId}>
          <label className="small">分支类型（tag）：</label>
          <select
            data-testid={`${baseTestId}-tag`}
            value={tag}
            disabled={disabled}
            onChange={(e) => {
              const nextTag = e.target.value;
              const c = cases.find((cs) => cs.tag === nextTag);
              const nextFields: Record<string, JsonValue> = {};
              for (const f of c?.fields || []) nextFields[f.name] = defaultArgForParam(f);
              onChange({ tag: nextTag, fields: nextFields });
            }}
          >
            {cases.map((c) => <option key={c.tag} value={c.tag}>{c.tag}</option>)}
          </select>
          {active && (active.fields || []).map((f) => (
            <div key={f.name} className="pvi-subfield">
              <div className="small"><code>{f.name}</code> <span className="muted">（{f.typeLabel}）</span></div>
              <ParamValueInput
                spec={f}
                value={f.name in fieldsObj ? fieldsObj[f.name] : defaultArgForParam(f)}
                onChange={(next) => onChange({ tag, fields: { ...fieldsObj, [f.name]: next } })}
                baseTestId={`${baseTestId}-field-${f.name}`}
                disabled={disabled}
                onDraftError={props.onDraftError}
              />
            </div>
          ))}
          {toggleBtn}
        </div>
      );
    }

    case 'sum': {
      const cur = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, JsonValue>) : { tag: 'inl', value: null };
      const tag = cur.tag === 'inr' ? 'inr' : 'inl';
      const innerSpec = tag === 'inl' ? (spec.left || { name: 'value', kind: 'tri', typeLabel: 'FactStatus' }) : (spec.right || { name: 'value', kind: 'tri', typeLabel: 'FactStatus' });
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          <select
            data-testid={`${baseTestId}-tag`}
            value={tag}
            disabled={disabled}
            onChange={(e) => {
              const nt = e.target.value === 'inr' ? 'inr' : 'inl';
              const ns = nt === 'inl' ? (spec.left || innerSpec) : (spec.right || innerSpec);
              onChange({ tag: nt, value: defaultArgForParam(ns) });
            }}
          >
            <option value="inl">inl（左分支）</option>
            <option value="inr">inr（右分支）</option>
          </select>
          <ParamValueInput
            spec={innerSpec}
            value={cur.value !== undefined ? cur.value : defaultArgForParam(innerSpec)}
            onChange={(next) => onChange({ tag, value: next })}
            baseTestId={`${baseTestId}-value`}
            disabled={disabled}
            onDraftError={props.onDraftError}
          />
          {toggleBtn}
        </div>
      );
    }

    case 'fun-table': {
      const keys = spec.domainKeys || [];
      const obj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, JsonValue>) : {};
      const retSpec = spec.ret || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' };
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          {keys.map((k, idx) => (
            <div key={k} className="pvi-subfield">
              <div className="small mono">键 {k}</div>
              <ParamValueInput
                spec={retSpec}
                value={k in obj ? obj[k] : defaultArgForParam(retSpec)}
                onChange={(next) => {
                  const nextObj: Record<string, JsonValue> = {};
                  for (const dk of keys) nextObj[dk] = dk === k ? next : (dk in obj ? obj[dk] : defaultArgForParam(retSpec));
                  onChange(nextObj);
                }}
                baseTestId={`${baseTestId}-row-${idx}`}
                disabled={disabled}
                onDraftError={props.onDraftError}
              />
            </div>
          ))}
          {toggleBtn}
        </div>
      );
    }

    case 'fn-expr':
      return (
        <div className="pvi-wrap">
          <FnExprControl {...props} />
          {toggleBtn}
        </div>
      );

    default:
      return (
        <div className="pvi-wrap" data-testid={baseTestId}>
          <JsonParamEditor {...props} />
        </div>
      );
  }
}
