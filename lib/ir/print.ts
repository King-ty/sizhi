import { hasBranches } from './eval.ts';
import type { DraftRule, Expr, Tri, UnitTag, VarDecl } from './types.ts';

const TRI_ZH: Record<Tri, string> = {
  established: '成立',
  negated: '不成立',
  undetermined: '待核（信息不足）',
};

const UNIT_ZH: Record<UnitTag, string> = {
  none: '',
  yuan: '元',
  fen: '分',
  day: '天',
  hour: '小时',
  workday: '个工作日',
  year: '年',
  month: '个月',
};

export function triToZh(t: Tri): string {
  return TRI_ZH[t] ?? String(t);
}

export function unitToZh(u: UnitTag | undefined): string {
  return u ? UNIT_ZH[u] ?? '' : '';
}

export function exprToZh(expr: Expr, vars: readonly VarDecl[] = []): string {
  const labelOf = (name: string): string => {
    const found = vars.find((v) => v.id === name);
    if (!found) return name;
    const unit = unitToZh(found.unit);
    return unit ? `${found.label}（${unit}）` : found.label;
  };
  switch (expr.kind) {
    case 'const':
      return triToZh(expr.value);
    case 'int':
      return String(expr.value);
    case 'var':
      return labelOf(expr.name);
    case 'not':
      return `非（${exprToZh(expr.arg, vars)}）`;
    case 'and':
      return expr.args.length === 0 ? '恒真' : expr.args.map((e) => `（${exprToZh(e, vars)}）`).join(' 且 ');
    case 'or':
      return expr.args.length === 0 ? '恒假' : expr.args.map((e) => `（${exprToZh(e, vars)}）`).join(' 或 ');
    case 'implies':
      return `若（${exprToZh(expr.left, vars)}）则（${exprToZh(expr.right, vars)}）`;
    case 'cmp':
      return `${exprToZh(expr.left, vars)} ${expr.op} ${exprToZh(expr.right, vars)}`;
  }
}

export const EFFECT_ZH: Record<DraftRule['effectKind'], string> = {
  duty: '义务要求',
  prohibition: '禁止性规定',
  permission: '许可性规定',
  penalty: '处罚后果',
};

export function ruleToZhLines(rule: DraftRule): string[] {
  const lines: string[] = [];
  lines.push(`草案《${rule.title}》（${EFFECT_ZH[rule.effectKind]}）`);
  lines.push(`变量：${rule.vars.map((v) => `${v.label}（${v.type === 'tri' ? '三值事实' : unitToZh(v.unit) || '整数'}）`).join('、') || '无'}`);
  const joined = (items: Expr[], separator: string) => items.map(e => {
    const text = exprToZh(e, rule.vars);
    return items.length > 1 && ['and', 'or', 'implies'].includes(e.kind) ? `（${text}）` : text;
  }).join(separator);
  const whenText = rule.when.length ? joined(rule.when, ' 且 ') : '无条件（恒成立）';
  lines.push(`适用条件（when）：${whenText}`);
  const unlessText = rule.unless.length ? joined(rule.unless, ' 或 ') : '无例外';
  lines.push(`例外条件（unless，优先于一般规则）：${unlessText}`);
  lines.push(`满足条件且不触发例外时，结论为：${triToZh(rule.then)}`);
  if (hasBranches(rule)) {
    lines.push(`明确不满足且不触发例外（else）时，结论为 ${triToZh(rule.else)}`);
    lines.push(`命中例外（exception）时，优先给出 ${triToZh(rule.exception)}`);
    lines.push('判断未确定时，只有可能分支的结果一致才能给出该结果，否则保留未确定。');
  } else {
    lines.push('旧版规则。明确不满足或命中例外时不成立，仍不能判断是否适用时保留未确定。');
  }
  if (rule.sourceNote) lines.push(`备注：${rule.sourceNote}`);
  return lines;
}
