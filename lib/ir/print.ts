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
  lines.push(`变量：${rule.vars.map((v) => `${v.label}（${unitToZh(v.unit) || '三值事实'}）`).join('、') || '无'}`);
  const whenText = rule.when.length ? rule.when.map((e) => exprToZh(e, rule.vars)).join(' 且 ') : '无条件（恒成立）';
  lines.push(`适用条件（when）：${whenText}`);
  const unlessText = rule.unless.length ? rule.unless.map((e) => exprToZh(e, rule.vars)).join(' 或 ') : '无例外';
  lines.push(`例外条件（unless，优先于一般规则）：${unlessText}`);
  lines.push(`满足条件且不触发例外时，结论为：${triToZh(rule.then)}`);
  if (rule.sourceNote) lines.push(`备注：${rule.sourceNote}`);
  return lines;
}
