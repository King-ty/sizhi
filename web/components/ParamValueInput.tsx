import { CLOCK_FORMAT, clockMinutes, displayClock } from '../../lib/bridge/filing-clock.ts';
import { isFilingClock } from '../../lib/bridge/quantity.ts';
import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ParamFieldSpec } from '../../lib/bridge/types.ts';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';
import { unitToZh } from '../../lib/ir/print.ts';
import { draftJson, isFilled, type DraftValue } from '../trial-draft.ts';
import type { UnitTag } from '../../lib/ir/types.ts';

interface Props {
  spec: ParamFieldSpec;
  trial?: boolean;
  value: DraftValue;
  onChange: (next: DraftValue) => void;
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
  if (spec.unitStatus) return '（单位待核定）';
  const u = spec.unit && spec.unit !== 'none' ? unitToZh(spec.unit as UnitTag) : '';
  return u ? `（单位：${u}）` : '';
}

function innerOptionIntSpec(p: ParamFieldSpec): ParamFieldSpec {
  return { ...p, kind: 'int', optionInner: undefined, leanType: p.leanType || 'Nat' };
}

// A valid edit in one sibling must not clear the invalid draft in another.
// Removing an editor (e.g. a list item) also discards its pending JSON.
function useDraftError(field: string, notify: Props['onDraftError']) {
  const errors = useRef({ field, invalid: false });
  const previous = useRef(notify);
  useEffect(() => {
    if (errors.current.field !== field && errors.current.invalid) {
      previous.current?.(false, errors.current.field);
      notify?.(true, field);
    }
    errors.current.field = field;
    previous.current = notify;
  }, [field, notify]);
  useEffect(() => () => {
    if (errors.current.invalid) previous.current?.(false, errors.current.field);
  }, []);
  return (invalid: boolean) => {
    errors.current.invalid = invalid;
    notify?.(invalid, field);
  };
}

function JsonParamEditor({ spec, value, onChange, baseTestId, disabled, onDraftError: notify }: Props) {
  const onDraftError = useDraftError(baseTestId, notify);
  const [text, setText] = useState(() => draftJson(value, 2));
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

function FnExprControl({ spec, value, onChange, baseTestId, disabled, trial, onDraftError: notify }: Props) {
  const onDraftError = useDraftError(baseTestId, notify);
  const retKind = spec.ret?.kind || 'tri';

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
    if (spec.args?.[0]?.kind === 'int' && (retKind === 'tri' || retKind === 'bool')) {
      list.push({ key: 'arg0-ge', label: '条件预设：第 1 个入参 ≥ 阈值（可填阈值）' });
    }
    list.push({ key: 'custom', label: '自定义 JSON 公式（高级）' });
    return list;
  }, [retKind, spec.args]);

  const detectPreset = (v: DraftValue): string => {
    if (v === undefined) return '';
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, DraftValue>;
      if (o.op === 'lit') {
        for (const pr of presets) {
          if (pr.make) {
            const sample = pr.make();
            if (JSON.stringify(sample) === JSON.stringify(o)) return pr.key;
          }
        }
        if ((retKind === 'int' || retKind === 'option-int') && typeof o.value === 'number') return 'const-int';
      }
      if (presets.some(p => p.key === 'arg0-ge') && o.op === 'cmp' && o.cmpOp === '>=' &&
          Array.isArray(o.args) && o.args.length === 2) {
        const [a, b] = o.args;
        if (a && typeof a === 'object' && !Array.isArray(a) && a.op === 'arg' && a.index === 0 &&
            b && typeof b === 'object' && !Array.isArray(b) && b.op === 'lit' && typeof b.value === 'number') return 'arg0-ge';
      }
    }
    return 'custom';
  };

  const [preset, setPreset] = useState<string>(() => detectPreset(value));
  const [threshold, setThreshold] = useState<number | ''>(() => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const args = (value as Record<string, unknown>).args;
      if (Array.isArray(args) && args[1] && typeof args[1] === 'object') {
        const v = (args[1] as Record<string, unknown>).value;
        if (typeof v === 'number') return v;
      }
    }
    return trial ? '' : 0;
  });
  const [litInt, setLitInt] = useState<number | ''>(() => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const v = (value as Record<string, unknown>).value;
      if (typeof v === 'number') return v;
    }
    return trial ? '' : 10;
  });
  const [jsonText, setJsonText] = useState(() => draftJson(value, 2));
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
          setJsonErr('');
          onDraftError(false);
          if (trial && (!k || (k === 'const-int' && litInt === '') || (k === 'arg0-ge' && threshold === ''))) {
            onChange(undefined);
            setJsonText('');
          } else if (trial && k === 'const-int') {
            const next = { op: 'lit', value: litInt };
            onChange(next);
            setJsonText(JSON.stringify(next, null, 2));
          } else if (found?.make) {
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
            setJsonText(draftJson(value, 2));
          }
        }}
      >
        {trial && <option value="">请选择公式</option>}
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
              if (trial && !e.target.value) {
                setThreshold('');
                onChange(undefined);
                setJsonText('');
                return;
              }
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
              if (trial && !e.target.value) {
                setLitInt('');
                onChange(undefined);
                setJsonText('');
                return;
              }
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

type InputProps = Omit<Props, 'value' | 'onChange' | 'trial'> & (
  | { trial: true; value: DraftValue; onChange: (next: DraftValue) => void }
  | { trial?: false; value: JsonValue; onChange: (next: JsonValue) => void }
);

// Saved graphs contain JSON values only. Trial forms can keep an incomplete
// draft, including holes inside tuples, until the user finishes editing.
export function ParamValueInput(props: InputProps) {
  if (props.trial) return <DraftEditor {...props} />;
  return <DraftEditor {...props} onChange={v => { if (isFilled(v)) props.onChange(v); }} />;
}

function FilingClockEditor({ value, baseTestId, onChange, disabled }: Props) {
  const old = Array.isArray(value);
  const get = (index: number, key: string) => {
    if (Array.isArray(value)) {
      const n = value[index];
      return typeof n === 'number' ? displayClock(n) : undefined;
    }
    const text = value && typeof value === 'object' ? value[key] : undefined;
    return typeof text === 'string' ? text : undefined;
  };
  const submittedAt = get(0, 'submittedAt'), deadlineAt = get(1, 'deadlineAt');
  const minutes = [clockMinutes(submittedAt), clockMinutes(deadlineAt)];
  const field = (label: string, name: string, text?: string) => (
    <label className="filing-clock-field">
      {label}时刻
      <input type="text" placeholder="HH:MM" autoComplete="off" disabled={disabled} value={text ?? ''}
        aria-invalid={!!text && clockMinutes(text) === undefined}
        data-testid={baseTestId + '-' + name} onChange={e => onChange({
          format: CLOCK_FORMAT, submittedAt, deadlineAt, [name]: e.target.value || undefined,
        })} />
    </label>
  );
  return <div className="pvi-group" data-testid={baseTestId}>
    <div className="filing-clock-fields">
      {field('提交', 'submittedAt', submittedAt)}
      {field('截止', 'deadlineAt', deadlineAt)}
    </div>
    <div className="muted small">同一天的 00:00 是日初，24:00 是日末。截止更早不会自动顺延。</div>
    <div data-testid={baseTestId + '-minutes'} className="small">
      {minutes.every(n => n !== undefined)
        ? <span>传入分钟数 <code>{JSON.stringify(minutes)}</code>（提交、截止）</span>
        : old ? <span className="error-text">原数组 {JSON.stringify(value)} 含无效钟点，保留原值试算。</span>
          : '请填齐两个时刻，或明确选择空值。'}
    </div>
  </div>;
}

function DraftEditor(props: Props) {
  const initial = (s: ParamFieldSpec) => props.trial ? undefined : defaultArgForParam(s);
  const blankOption = props.trial ? <option value="">请选择</option> : null;
  const { spec, value, onChange, baseTestId, disabled = false } = props;
  const [rawMode, setRawMode] = useState(false);
  const itemKey = useRef(0);
  const [keysByIndex, setKeysByIndex] = useState<number[]>([]);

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
            value={typeof value === 'string' ? value : (props.trial ? '' : 'undetermined')}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value || undefined)}
          >
            {blankOption}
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
            value={value === true ? 'true' : value === false ? 'false' : (props.trial ? '' : 'true')}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
          >
            {blankOption}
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
            <select data-testid={baseTestId} value={curStr} disabled={disabled} onChange={(e) => onChange(e.target.value === '' && props.trial ? undefined : Number(e.target.value))}>
              {blankOption}
              {allowed.map((n) => <option key={n} value={String(n)}>{n}{unitSuffix(spec)}</option>)}
            </select>
          ) : (
            <input
              type="text"
              inputMode="numeric"
              data-testid={baseTestId}
              value={curStr}
              title={spec.unitSource?.condition || spec.unitSource?.basis}
              placeholder={`输入整数${spec.leanType === 'Int' ? '' : '（非负）'}${unitSuffix(spec)}`}
              disabled={disabled}
              onChange={(e) => {
                const t = e.target.value.trim();
                if (t === '') { onChange(props.trial ? undefined : null); return; }
                const n = Number(t);
                onChange(Number.isInteger(n) ? n : (e.target.value as unknown as JsonValue));
              }}
            />
          )}
          <span className="muted small">{unitSuffix(spec)}</span>
          {spec.unitSource?.condition && <span className="muted small">{spec.unitSource.condition}</span>}
          {toggleBtn}
        </div>
      );
    }

    case 'option-int': {
      const isNull = value === null || (!props.trial && value === undefined);
      const inner = innerOptionIntSpec(spec);
      return (
        <div className="pvi-wrap pvi-group" data-testid={`${baseTestId}-group`}>
          <label className="inline-label small">
            <input type="checkbox" data-testid={`${baseTestId}-none`} checked={isNull} disabled={disabled} onChange={(e) => onChange(e.target.checked ? null : initial(inner))} />
            空值（未核实 / null）
          </label>
          {!isNull && (
            <DraftEditor trial={props.trial} spec={inner} value={value} onChange={onChange} baseTestId={baseTestId} disabled={disabled} onDraftError={props.onDraftError} />
          )}
        </div>
      );
    }

    case 'option': {
      const isNull = value === null || (!props.trial && value === undefined);
      const inner: ParamFieldSpec = spec.item || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' };
      return (
        <div className="pvi-wrap pvi-group" data-testid={`${baseTestId}-group`}>
          <label className="inline-label small">
            <input type="checkbox" data-testid={`${baseTestId}-none`} checked={isNull} disabled={disabled} onChange={(e) => onChange(e.target.checked ? null : initial(inner))} />
            空值（无 / null）
          </label>
          {!isNull && (
            <DraftEditor trial={props.trial} spec={inner} value={value} onChange={onChange} baseTestId={baseTestId} disabled={disabled} onDraftError={props.onDraftError} />
          )}
        </div>
      );
    }

    case 'string':
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <input type="text" data-testid={baseTestId} value={typeof value === 'string' ? value : ''} disabled={disabled}
            placeholder={value === '' ? '已选择空字符串' : '请输入文本'} onChange={(e) => onChange(e.target.value || (props.trial ? undefined : ''))} />
          {props.trial && <button type="button" className="btn-small" disabled={disabled}
            data-testid={baseTestId + '-empty'} onClick={() => onChange('')}>使用空字符串</button>}
          {toggleBtn}
        </div>
      );

    case 'enum':
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <select data-testid={baseTestId} value={typeof value === 'string' ? value : ''} disabled={disabled} onChange={(e) => onChange(e.target.value || undefined)}>
            {blankOption}
            {(spec.values || []).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          {toggleBtn}
        </div>
      );

    case 'fin': {
      const size = Number.isInteger(spec.size) && Number(spec.size) > 0 ? Number(spec.size) : 1;
      const cur = typeof value === 'number' ? value : (props.trial ? '' : 0);
      if (size <= 20) {
        return (
          <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
            <select data-testid={baseTestId} value={String(cur)} disabled={disabled} onChange={(e) => onChange(e.target.value === '' && props.trial ? undefined : Number(e.target.value))}>
              {blankOption}
              {Array.from({ length: size }, (_, k) => <option key={k} value={String(k)}>{k}</option>)}
            </select>
          </div>
        );
      }
      return (
        <div className="pvi-wrap" data-testid={`${baseTestId}-box`}>
          <input type="text" inputMode="numeric" data-testid={baseTestId} value={String(cur)} disabled={disabled} onChange={(e) => onChange(e.target.value === '' && props.trial ? undefined : Number(e.target.value))} />
          <span className="muted small">范围 0..{size - 1}</span>
        </div>
      );
    }

    case 'list': {
      const arr = Array.isArray(value) ? value : [];
      const elemSpec: ParamFieldSpec = spec.element || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' };
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          {props.trial && value === undefined && (
            <button type="button" className="btn-small" data-testid={baseTestId + '-empty'}
              disabled={disabled} onClick={() => onChange([])}>使用空列表</button>
          )}
          {arr.map((item, idx) => (
            <div key={keysByIndex[idx] ?? idx} className="pvi-list-item">
              <DraftEditor trial={props.trial}
                spec={{ ...elemSpec, name: `${spec.name}[${idx}]` }}
                value={item}
                onChange={(next) => { const copy = arr.slice(); copy[idx] = next; onChange(copy); }}
                baseTestId={`${baseTestId}-item-${idx}`}
                disabled={disabled}
                onDraftError={props.onDraftError}
              />
              <button type="button" className="btn-small" data-testid={`${baseTestId}-remove-${idx}`} disabled={disabled} onClick={() => {
                setKeysByIndex(arr.map((_, j) => keysByIndex[j] ?? j).filter((_, j) => j !== idx));
                onChange(arr.filter((_, j) => j !== idx));
              }}>删除</button>
            </div>
          ))}
          <button type="button" className="btn-small" data-testid={`${baseTestId}-add`} disabled={disabled} onClick={() => {
            setKeysByIndex([...arr.map((_, i) => keysByIndex[i] ?? i), --itemKey.current]);
            onChange([...arr, initial(elemSpec)]);
          }}>+ 添加列表项</button>
          {toggleBtn}
        </div>
      );
    }

    case 'tuple': {
      if (props.trial && isFilingClock(spec)) return <div className="pvi-wrap">
        <FilingClockEditor {...props} />
        {toggleBtn}
      </div>;
      const items = spec.items || [];
      const arr = Array.isArray(value) ? value : [];
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          {items.map((it, idx) => (
            <div key={idx} className="pvi-subfield">
              <div className="muted small">子项 {idx + 1}（{it.typeLabel}）</div>
              <DraftEditor trial={props.trial}
                spec={it}
                value={arr[idx] !== undefined ? arr[idx] : initial(it)}
                onChange={(next) => { const copy = items.map((s, j) => (j === idx ? next : (arr[j] !== undefined ? arr[j] : initial(s)))); onChange(copy); }}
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
      const obj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, DraftValue>) : {};
      return (
        <div className="pvi-group pvi-struct" data-testid={baseTestId}>
          {fields.map((f) => (
            <div key={f.name} className="pvi-subfield">
              <div className="small"><code>{f.name}</code> <span className="muted">（{f.typeLabel}{unitSuffix(f)}）</span></div>
              <DraftEditor trial={props.trial}
                spec={f}
                value={Object.hasOwn(obj, f.name) ? obj[f.name] : initial(f)}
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
      const cur = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, DraftValue>) : {};
      const tag = typeof cur.tag === 'string' ? cur.tag : (props.trial ? '' : (cases[0]?.tag || ''));
      const active = cases.find((c) => c.tag === tag);
      const fieldsObj = cur.fields && typeof cur.fields === 'object' && !Array.isArray(cur.fields) ? (cur.fields as Record<string, DraftValue>) : {};
      return (
        <div className="pvi-group pvi-adt" data-testid={baseTestId}>
          <label className="small">分支类型（tag）：</label>
          <select
            data-testid={`${baseTestId}-tag`}
            value={tag}
            disabled={disabled}
            onChange={(e) => {
              const nextTag = e.target.value;
              if (!nextTag) { onChange(undefined); return; }
              const c = cases.find((cs) => cs.tag === nextTag);
              const nextFields: Record<string, DraftValue> = {};
              for (const f of c?.fields || []) nextFields[f.name] = initial(f);
              onChange({ tag: nextTag, fields: nextFields });
            }}
          >
            {blankOption}
            {cases.map((c) => <option key={c.tag} value={c.tag}>{c.tag}</option>)}
          </select>
          {active && (active.fields || []).map((f) => (
            <div key={tag + ':' + f.name} className="pvi-subfield">
              <div className="small"><code>{f.name}</code> <span className="muted">（{f.typeLabel}）</span></div>
              <DraftEditor trial={props.trial}
                spec={f}
                value={Object.hasOwn(fieldsObj, f.name) ? fieldsObj[f.name] : initial(f)}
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
      const cur = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, DraftValue>) : {};
      const tag = cur.tag === 'inr' ? 'inr' : (cur.tag === 'inl' || !props.trial ? 'inl' : '');
      const innerSpec = tag === 'inl' ? (spec.left || { name: 'value', kind: 'tri', typeLabel: 'FactStatus' }) : (spec.right || { name: 'value', kind: 'tri', typeLabel: 'FactStatus' });
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          <select
            data-testid={`${baseTestId}-tag`}
            value={tag}
            disabled={disabled}
            onChange={(e) => {
              if (!e.target.value) { onChange(undefined); return; }
              const nt = e.target.value === 'inr' ? 'inr' : 'inl';
              const ns = nt === 'inl' ? (spec.left || innerSpec) : (spec.right || innerSpec);
              onChange({ tag: nt, value: initial(ns) });
            }}
          >
            {blankOption}
            <option value="inl">inl（左分支）</option>
            <option value="inr">inr（右分支）</option>
          </select>
          {tag && <DraftEditor trial={props.trial} key={tag}
            spec={innerSpec}
            value={cur.value !== undefined ? cur.value : initial(innerSpec)}
            onChange={(next) => onChange({ tag, value: next })}
            baseTestId={`${baseTestId}-value`}
            disabled={disabled}
            onDraftError={props.onDraftError}
          />}
          {toggleBtn}
        </div>
      );
    }

    case 'fun-table': {
      const keys = spec.domainKeys || [];
      const obj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, DraftValue>) : {};
      const retSpec = spec.ret || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' };
      return (
        <div className="pvi-group" data-testid={baseTestId}>
          {keys.map((k, idx) => (
            <div key={k} className="pvi-subfield">
              <div className="small mono">键 {k}</div>
              <DraftEditor trial={props.trial}
                spec={spec.returnsByKey?.[k] ?? retSpec}
                value={Object.hasOwn(obj, k) ? obj[k] : initial(retSpec)}
                onChange={(next) => {
                  const nextObj: Record<string, DraftValue> = Object.create(null);
                  for (const dk of keys) nextObj[dk] = dk === k ? next : (Object.hasOwn(obj, dk) ? obj[dk] : initial(retSpec));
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
