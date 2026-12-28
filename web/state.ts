import { validTarget, type ModelTarget } from '../lib/collide/model-target.ts';
import type { DraftRule } from '../lib/ir/types.ts';
import { hasBranches, isTri } from '../lib/ir/eval.ts';
import { draftIssue } from '../lib/ir/validate.ts';
import type { ResultExtract } from '../lib/collide/result-conversion.ts';
import type { ModelInputMapping } from '../lib/collide/mapping.ts';

export interface WorkspaceSnapshot {
  format: 'rule-sandbox';
  version: 1 | 2;
  selectedModelId: string;
  target?: ModelTarget;
  engine: 'precompute' | 'wasm';
  rule: DraftRule;
  mapping: ModelInputMapping | null;
  savedAt?: string;
}

export const STORAGE_KEY = 'rule-sandbox-workspace-v1';

function readableConversion(value: ResultExtract, depth = 0): boolean {
  if (!value || depth > 24) return false;
  switch (value.kind) {
    case 'and': case 'or': return Array.isArray(value.args) && value.args.every(x => readableConversion(x, depth + 1));
    case 'not': return readableConversion(value.arg, depth + 1);
    case 'path': case 'compare':
      return Array.isArray(value.path) && value.path.every(k => typeof k === 'string' || Number.isSafeInteger(k))
        && (value.kind !== 'compare' || (typeof value.varId === 'string' && typeof value.op === 'string' && typeof value.unit === 'string'));
    case 'field': return typeof value.field === 'string';
    case 'index': return Number.isSafeInteger(value.index);
    case 'direct': case 'unset': return true;
    default: return false;
  }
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
  if (mapping !== null && (typeof mapping.modelId !== 'string' || !Array.isArray(mapping.bindings)
    || !mapping.bindings.every(b => b && Number.isSafeInteger(b.argIndex) && ['var', 'const'].includes(b.source)
      && (b.varId === undefined || typeof b.varId === 'string')
      && (b.fieldPath === undefined || (Array.isArray(b.fieldPath) && b.fieldPath.every(k => typeof k === 'string'))))
    || !readableConversion(mapping.resultExtract))) throw new Error('备份中的映射或结果转换格式不正确。');
  if (typeof o.selectedModelId !== 'string' || !o.selectedModelId.trim()) throw new Error('备份缺少 selectedModelId');
  const engine = o.engine === 'wasm' ? 'wasm' : 'precompute';
  return {
    format: 'rule-sandbox',
    version: o.version,
    selectedModelId: o.selectedModelId,
    target: validTarget(o.target) ? o.target : undefined,
    engine,
    rule: r as unknown as DraftRule,
    mapping,
    savedAt: typeof o.savedAt === 'string' ? o.savedAt : undefined,
  };
}

export function parseBackupJson(text: string): WorkspaceSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('输入不是合法 JSON');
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
