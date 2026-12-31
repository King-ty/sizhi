import { parseExactJson } from '../bridge/model-arguments.ts';
import { validTarget, type ModelTarget } from './model-target.ts';
import type { DraftRule } from '../ir/types.ts';
import { hasBranches, isTri } from '../ir/eval.ts';
import { draftIssue } from '../ir/validate.ts';
import { parseTargetSet, readableMapping, type TargetSet } from './target-set.ts';
import type { ModelInputMapping } from './mapping.ts';

export interface WorkspaceSnapshot {
  format: 'rule-sandbox';
  version: 1 | 2;
  selectedModelId: string;
  target?: ModelTarget;
  targets?: TargetSet;
  engine: 'precompute' | 'wasm';
  rule: DraftRule;
  mapping: ModelInputMapping | null;
  savedAt?: string;
}

export function validateSnapshot(obj: unknown): WorkspaceSnapshot {
  if (typeof obj !== 'object' || obj === null) throw new Error('备份内容必须是 JSON 对象');
  const o = obj as Record<string, unknown>;
  if (o.format !== 'rule-sandbox') throw new Error('不是 rule-sandbox 备份文件（缺少 format: "rule-sandbox" 标识）');
  if (o.version !== 1 && o.version !== 2) throw new Error('备份文件版本不受支持（需要 version 1 或 2）');
  const r = o.rule as Record<string, unknown> | undefined;
  if (typeof r !== 'object' || r === null) throw new Error('备份缺少 rule 字段');
  if (r.format !== 'rule-sandbox-rule') throw new Error('rule 字段格式不正确');
  if (typeof r.title !== 'string' || !Array.isArray(r.vars) || !Array.isArray(r.when) || !Array.isArray(r.unless)) {
    throw new Error('rule 缺少 title/vars/when/unless 必要字段');
  }
  for (const v of r.vars as unknown[]) {
    const vo = v as Record<string, unknown>;
    if (!vo || typeof vo.id !== 'string' || typeof vo.label !== 'string' || (vo.type !== 'int' && vo.type !== 'tri')) {
      throw new Error('rule.vars 中存在非法变量声明');
    }
  }
  if (!isTri(r.then)) throw new Error('rule.then 必须是合法三值（established/negated/undetermined）');
  const invalid = draftIssue(r as unknown as DraftRule);
  if (invalid) throw new Error(invalid);
  if ((o.version === 2) !== hasBranches(r as unknown as DraftRule)) throw new Error('备份版本与草案分支不一致。');
  const mapping = (o.mapping as ModelInputMapping | null | undefined) ?? null;
  if (mapping !== null && !readableMapping(mapping)) throw new Error('备份中的映射或结果转换格式不正确。');
  if (typeof o.selectedModelId !== 'string' || !o.selectedModelId.trim()) throw new Error('备份缺少 selectedModelId');
  const engine = o.engine === 'wasm' ? 'wasm' : 'precompute';
  return {
    format: 'rule-sandbox',
    version: o.version,
    selectedModelId: o.selectedModelId,
    ...(o.targets === undefined ? {} : { targets: parseTargetSet(o.targets) }),
    target: validTarget(o.target) ? o.target : undefined,
    engine,
    rule: r as unknown as DraftRule,
    mapping,
    savedAt: typeof o.savedAt === 'string' ? o.savedAt : undefined,
  };
}

export function parseBackupJson(text: string): WorkspaceSnapshot {
  const parsed = parseExactJson(text, '输入不是合法 JSON');
  // Import inputs only. Never promote the report's claimed results to a live conclusion.
  if (parsed && typeof parsed === 'object' && 'format' in parsed && parsed.format === 'rule-sandbox-multi-report') {
    const report = parsed as Record<string, unknown>;
    if (report.version !== 1) throw new Error('多模型报告版本不受支持。');
    const targets = parseTargetSet(report.targets);
    const first = targets.models[0];
    const rule = report.rule as DraftRule;
    return validateSnapshot({
      format: 'rule-sandbox', version: rule && hasBranches(rule) ? 2 : 1, engine: 'wasm', rule, targets,
      selectedModelId: first.target.modelId, mapping: first.mapping, target: first.target,
    });
  }
  return validateSnapshot(parsed);
}

export function makeBackup(snapshot: Omit<WorkspaceSnapshot, 'format' | 'version' | 'savedAt'>): WorkspaceSnapshot {
  return {
    ...snapshot,
    format: 'rule-sandbox',
    version: hasBranches(snapshot.rule) ? 2 : 1,
    savedAt: new Date().toISOString(),
  };
}

export function workspaceTargets(snapshot: WorkspaceSnapshot): TargetSet {
  const { target, mapping, selectedModelId, targets } = snapshot;
  if (targets && targets.mode !== 'single') return targets;
  if (!target || !mapping || target.modelId !== selectedModelId || mapping.modelId !== selectedModelId) {
    throw new Error('单模型草案缺少完整的目标和映射，请先在工作台核对。');
  }
  return { version: 1, mode: 'single', models: [{ id: 'm1', target, mapping }] };
}
