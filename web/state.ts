import type { DraftRule } from '../lib/ir/types.ts';
import { isTri } from '../lib/ir/eval.ts';
import type { ModelInputMapping } from '../lib/collide/mapping.ts';

export interface WorkspaceSnapshot {
  format: 'rule-sandbox-backup';
  version: 1;
  selectedModelId: string;
  engine: 'precompute' | 'wasm';
  rule: DraftRule;
  mapping: ModelInputMapping | null;
  savedAt?: string;
}

export const STORAGE_KEY = 'rule-sandbox-workspace-v1';

export function validateSnapshot(obj: unknown): WorkspaceSnapshot {
  if (typeof obj !== 'object' || obj === null) throw new Error('备份内容必须是 JSON 对象');
  const o = obj as Record<string, unknown>;
  if (o.format !== 'rule-sandbox-backup') throw new Error('不是 rule-sandbox 备份文件（缺少 format 标识）');
  if (o.version !== 1) throw new Error('备份文件版本不受支持（需要 version = 1）');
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
  if (typeof o.selectedModelId !== 'string') throw new Error('备份缺少 selectedModelId');
  const engine = o.engine === 'wasm' ? 'wasm' : 'precompute';
  return {
    format: 'rule-sandbox-backup',
    version: 1,
    selectedModelId: o.selectedModelId,
    engine,
    rule: r as unknown as DraftRule,
    mapping: (o.mapping as ModelInputMapping | null | undefined) ?? null,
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
    format: 'rule-sandbox-backup',
    version: 1,
    ...snapshot,
    savedAt: new Date().toISOString(),
  };
}

export function loadLocalSnapshot(): WorkspaceSnapshot | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return validateSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveLocalSnapshot(snapshot: WorkspaceSnapshot): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage quota or disabled storage: non-fatal, user can still export JSON backup.
  }
}
