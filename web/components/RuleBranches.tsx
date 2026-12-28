import { hasBranches, notTri, TRI_ORDER } from '../../lib/ir/eval.ts';
import { triToZh } from '../../lib/ir/print.ts';
import type { DraftRule, Tri } from '../../lib/ir/types.ts';

interface Props {
  rule: DraftRule;
  change: (next: DraftRule) => void;
  fork: (next: DraftRule) => void;
}

const labels = {
  then: '条件满足',
  else: '条件明确不满足',
  exception: '例外命中（优先）',
};

export function RuleBranches({ rule, change, fork }: Props) {
  const explicit = hasBranches(rule);
  function control(key: keyof typeof labels) {
    return <label key={key} className="inline-label">{labels[key]}
      <select data-testid={'branch-' + key} value={rule[key] ?? 'negated'}
        disabled={!explicit && key !== 'then'} onChange={e => change({ ...rule, [key]: e.target.value as Tri })}>
        {TRI_ORDER.map(value => <option key={value} value={value}>{triToZh(value)}</option>)}
      </select>
    </label>;
  }
  return <section className="branch-results">
    <h4>分支结论</h4>
    <div className="toolbar">{control('then')}{control('else')}{control('exception')}</div>
    <div className="toolbar">
      <button type="button" className="btn-small" data-testid="toggle-then-btn"
        disabled={rule.then === 'undetermined'} onClick={() => change({ ...rule, then: notTri(rule.then) })}>
        仅反转条件满足时的成立与不成立
      </button>
      {!explicit && <button type="button" className="btn" data-testid="upgrade-branches" onClick={() => fork({
        ...rule, title: rule.title + ' · 三分支副本', else: 'negated', exception: 'negated',
      })}>另建三分支副本</button>}
    </div>
    <p className="small muted" data-testid="branch-policy">{explicit
      ? '优先判断例外。条件或例外未确定时，可能分支的结果相同就采用共同结果，否则保留未确定。'
      : '旧版草案仍按原语义计算。另建副本后可分别设置三个结果，并在结果一致时消去未确定条件。'}</p>
  </section>;
}
