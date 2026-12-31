import { useState } from 'react';
import type { DraftRule } from '../../lib/ir/types.ts';
import { unitToZh } from '../../lib/ir/print.ts';
import { leanTemplate } from '../../lib/proof/terms.ts';
import type { Limits } from '../../lib/proof/run.ts';

export interface ProofSettings extends Limits {
  knownNat: boolean;
  lean?: string;
  replay?: File;
  recompute?: boolean;
}

interface Props {
  rule: DraftRule;
  disabled: boolean;
  running: boolean;
  run: (settings: ProofSettings) => void;
  invalidate: () => void;
}

export function ProofControls({ rule, disabled, running, run, invalidate }: Props) {
  const [z3, setZ3] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(45000);
  const [limit, setLimit] = useState(256);
  const [source, setSource] = useState<string>();
  const [signature, setSignature] = useState('');
  const [confirmed, setConfirmed] = useState('');
  const [error, setError] = useState('');
  const vars = JSON.stringify(rule.vars);
  const numeric = rule.vars.filter(v => v.type === 'int');
  const knownNat = confirmed === vars;
  const outdated = source !== undefined && signature !== vars;
  const options = { z3, timeoutMs, limit, knownNat };
  const [file, setFile] = useState<File>();
  function loadTemplate() {
    try {
      setSource(leanTemplate(rule));
      setSignature(vars);
      setError('');
    } catch (e) { setError(String(e)); }
    invalidate();
  }
  function replay(recompute = false) {
    if (!file || file.size > 64 << 20) { setError('请选择 64 MiB 以内的证明报告。'); return; }
    setError('');
    run({ ...options, replay: file, recompute });
  }

  return <div className="proof-controls">
    <h3>自动证明</h3>
    <p className="small">先用 Lean 检查所有声明的输入。未证明时，再用边界和其他候选寻找反例。
      首次按需加载证明组件，草案留在本机。</p>
    {numeric.length > 0 && <label className="inline-label">
      <input type="checkbox" checked={knownNat} disabled={running} data-testid="proof-known"
        onChange={e => { setConfirmed(e.target.checked ? vars : ''); invalidate(); }} />
      本次只检查已知的非负整数，包括 0。{numeric.map(v => v.label + (unitToZh(v.unit) || '')).join('、')}
    </label>}
    <details>
      <summary>高级选项、Lean 纯函数与报告重放</summary>
      <div className="toolbar">
        <label>候选上限 <input data-testid="proof-limit" type="number" min={1} max={20000} value={limit} disabled={running}
          onChange={e => { setLimit(Number(e.target.value)); invalidate(); }} /></label>
        <label>组件限时（毫秒） <input data-testid="proof-timeout" type="number" min={1} max={180000} value={timeoutMs}
          disabled={running} onChange={e => { setTimeoutMs(Number(e.target.value)); invalidate(); }} /></label>
      </div>
      <label><input type="checkbox" checked={z3} disabled={running} data-testid="proof-z3"
        onChange={e => { setZ3(e.target.checked); invalidate(); }} />同时用 Z3 为草案生成候选（可选下载）</label>
      <div className="toolbar">
        <button type="button" className="btn-small" data-testid="proof-template" disabled={running} onClick={loadTemplate}>
          {source === undefined ? '使用 Lean 模板' : '从表单重新生成并覆盖模板'}
        </button>
        {source !== undefined && <button type="button" className="btn-small" disabled={running}
          onClick={() => { setSource(undefined); invalidate(); }}>清除模板，改用表单</button>}
      </div>
      {source !== undefined && <>
        <p className="small">保留 draft 和所有参数。可在入口前定义辅助函数，用 FactStatus.and、FactStatus.or、FactStatus.not 和模板中的三值与自然数运算。只解析纯函数子集，不执行任意代码。</p>
        <textarea className="code-area" rows={7} value={source} data-testid="proof-code" aria-label="Lean 草案" disabled={running}
          onChange={e => { setSource(e.target.value); invalidate(); }} />
      </>}
      <p className="small">重放文件会单独核对报告内的草案、假设、比较口径和模型。当前表单保持原样。新版重算会读取旧版输入，另出 v2 报告，保留原文件。</p>
      <div className="toolbar">
        <input type="file" accept=".json" aria-label="选择证明报告" data-testid="proof-file" disabled={running}
          onChange={e => setFile(e.target.files?.[0])} />
        <button type="button" className="btn-small" disabled={running || !file} data-testid="proof-replay" onClick={() => replay()}>重放报告</button>
        <button type="button" className="btn-small" disabled={running || !file} data-testid="proof-recompute"
          onClick={() => replay(true)}>用新版重算 v1 报告</button>
      </div>
    </details>
    {outdated && <p className="warn-text">变量或单位已更改，请核对并重新生成模板。</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <button type="button" className="btn-primary" data-testid="proof-run"
      disabled={running || disabled || outdated || (numeric.length > 0 && !knownNat)}
      onClick={() => run({ ...options, lean: source })}>
      {source === undefined ? '证明当前草案' : '证明本次 Lean 模板'}
    </button>
    {source !== undefined && <p className="small warn-text">模板仅在当前页面生效，证明采用模板内容。普通对撞仍使用表单。</p>}
  </div>;
}
