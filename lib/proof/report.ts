import { conflictLabels } from '../collide/engine.ts';
import { renderMultiReport } from '../collide/multi-report.ts';
import { ruleToZhLines, unitToZh } from '../ir/print.ts';
import { describeConversion } from '../collide/result-conversion.ts';
import type { ProofReport } from './run.ts';

export function proofHeadline(r: ProofReport): string {
  if (r.cancelled) return '已取消，检查未完成';
  if (r.kernel.status === 'proved') {
    const result = r.request.mode === 'strict-equivalence' ? '三值严格等价' : '所选方向没有冲突';
    return `Lean 已证明 · ${result}`;
  }
  return r.search?.conflictCount ? '存在实算反例 · 未证明' : '未证明';
}

export function scopeLines(r: ProofReport) {
  const { request: { mode, targets }, effectiveRule: rule } = r;
  const names = new Map(r.variables.map(v => [v.id, v.name]));
  return [
    `证明报告格式 v${r.version}`,
    ...(r.recomputedFrom ? ['新版重算 · 来源为 v1 报告。原报告内容摘要 ' + r.recomputedFrom.reportSha256] : []),
    `${targets.mode === 'combined' ? '整体组合' : targets.mode === 'separate' ? '逐模型' : '单模型'} · ${conflictLabels[mode]}`,
    ...rule.vars.map((v, i) => `${r.variables[i].name} · ${v.label}${v.id === r.variables[i].name ? '' : '（原 ID ' + v.id + '）'} · ${v.type === 'tri' ? '全部三种状态' : '已知的任意自然数（含 0），单位为' + (unitToZh(v.unit) || '无')}`),
    ...targets.models.flatMap(({ id, target, mapping }) => [
      `${id} · ${target.lawTitle || target.lawId} 第 ${target.article} 条 · ${target.edition} · ${target.modelId}.expected`,
      ...mapping.bindings.map(b => {
        const p = target.params[b.argIndex];
        const val = b.source === 'var' ? names.get(b.varId ?? '') ?? '未绑定' : JSON.stringify(b.constValue);
        return `${id} 的参数 #${b.argIndex + 1}（${p?.originalName || p?.name || '未命名'}，${p?.typeLabel}）${b.source === 'var' ? '取变量' : '固定为'} ${val}${(b.factor ?? 1) !== 1 ? ' × ' + b.factor : ''}`;
      }),
      `结果转换 · ${describeConversion(mapping.resultExtract, rule.vars)}`,
      ...[target.scopeNote, target.externalFacts, ...target.assumptions ?? []].filter(Boolean).map(s => `模型说明 · ${s}`),
    ]),
  ];
}

export function renderProof(r: ProofReport): string {
  const { kernel: k } = r;
  const lines = [`# ${r.effectiveRule.title} · 草案自动证明`, '', proofHeadline(r), k.message ?? '',
    '结论仅覆盖下列形式化条件、变量域和模型版本。请另行核对事实、自然语言和法律适用。',
    '', '## 命题范围', ...scopeLines(r).map(s => '- ' + s),
    '', '## 实际草案', r.request.lean === undefined ? '结构化规则' : '以提交的 Lean 纯函数为准',
    ...ruleToZhLines(r.effectiveRule), '', '## 内核检查',
    `- 上游 ${r.upstreamCommit}`, `- 任务 SHA-256 ${r.taskSha256}`,
    `- 内核 ${k.version ?? '未载入'} · ${k.revision} · ${k.elapsedMs} 毫秒`,
    `- 允许的公理 ${k.allowedAxioms.join('、')}`, `- 环境 SHA-256 ${k.environmentSha256 ?? '未载入'}`,
    ...(k.models ?? []).map(m => `- ${m.name} 为 ${m.id}.expected`)];
  for (const c of k.obligations) {
    lines.push('', `### ${c.id} · ${c.strategy ? '通过内核检查，策略 ' + c.strategy : '未证明'}`, '', '```lean', c.proposition, '```');
    if (c.witness) lines.push(`已核实具体反例 ${JSON.stringify(c.witness.input)}。此处只证明该组输入发生冲突。`);
  }
  lines.push('', '## 辅助搜索',
    `每个组件限时 ${r.limits.timeoutMs} 毫秒，最多实算 ${r.limits.limit} 组。`,
    { 'not-needed': '未调用 Z3。', disabled: '未选用 Z3。', unavailable: 'Z3 超时或不可用，使用确定性候选。',
      sampled: 'Z3 只为草案生成候选，数值在 0 至 1000。unsat 表示该轮没有更多满足约束的候选。' }[r.solver.status],
    ...(r.solver.samples ?? []).map(s => `- ${s.target} · ${s.count} 组 · ${s.status}`),
    r.search ? renderMultiReport(r.search) : '未执行候选实算。', '',
    '保存 JSON 后可运行 `sizhi prove --replay report.json` 重新检查原始输入。');
  return lines.join('\n') + '\n';
}
