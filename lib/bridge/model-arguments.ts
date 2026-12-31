import { unknownField } from './field-names.ts';
import { ModelInputError } from './schema-validate.ts';
import type { JsonValue, ParamSpec } from './types.ts';

export type ModelArguments = JsonValue[] | Record<string, JsonValue>;

export function namingIssue(params: readonly ParamSpec[]): string | null {
  if (!params.length) return '该模型无参数，请使用空数组 []。';
  const seen = new Set<string>();
  for (const p of params) {
    if (p.nameStatus === 'duplicate' || (p.originalName && seen.has(p.originalName))) {
      return '上游参数同名，无法唯一对应，请使用位置数组。';
    }
    if (p.nameStatus === 'anonymous') return '上游含匿名或内部参数，请使用位置数组。';
    if (p.nameStatus !== 'original' || !p.originalName) return '当前模型缺少可靠的原始参数名，请使用位置数组。';
    seen.add(p.originalName);
  }
  return null;
}

/** Resolve names once, before validation, model execution, evidence indexing or hashing. */
export function positionalArgs(params: readonly ParamSpec[], args: unknown): JsonValue[] {
  if (Array.isArray(args)) {
    if (args.length !== params.length) throw new ModelInputError(`需要恰好 ${params.length} 个参数组成的数组`);
    return args as JsonValue[];
  }
  if (args === null || typeof args !== 'object') throw new ModelInputError('args 必须是位置数组或具名对象。');
  const problem = namingIssue(params);
  if (problem) throw new ModelInputError(problem);
  const names = params.map(p => p.originalName!);
  const provided = args as Record<string, JsonValue>;
  const allowed = new Set(names);
  for (const key of Object.keys(provided)) {
    if (allowed.has(key)) continue;
    if (/^\d+$|^p\d+$/.test(key)) throw new ModelInputError(`不能混用位置 ${key} 和原名，或给同一参数重复赋值。`);
    throw new ModelInputError(unknownField(key, names));
  }
  return names.map(name => {
    if (!Object.hasOwn(provided, name)) throw new ModelInputError(`缺少具名参数 ${name}。可选参数也须明确传入 null 或具体值。`);
    return provided[name];
  });
}

type Frame = { keys: Set<string>; key: string } | { index: number };

function fieldPath(stack: Frame[]): string {
  return '$' + stack.map(frame => {
    if ('index' in frame) return '[' + frame.index + ']';
    return /^[a-zA-Z_]\w*$/.test(frame.key) ? '.' + frame.key : '[' + JSON.stringify(frame.key) + ']';
  }).join('');
}

/** JSON.parse validates syntax but retains only the last value. Check decoded keys on the original text. */
export function parseExactJson(raw: string, invalidMessage?: string): unknown {
  let data: unknown;
  try { data = JSON.parse(raw); }
  catch (e) {
    if (invalidMessage) throw new Error(invalidMessage);
    throw e;
  }
  const stack: Frame[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') stack.push({ keys: new Set(), key: '' });
    else if (ch === '[') stack.push({ index: 0 });
    else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === ',') {
      const frame = stack[stack.length - 1];
      if ('index' in frame) frame.index++;
    } else if (ch === '"') {
      const start = i++;
      while (i < raw.length && raw[i] !== '"') i += raw[i] === '\\' ? 2 : 1;
      let after = i + 1;
      while (/\s/.test(raw[after] || '')) after++;
      if (raw[after] !== ':') continue;
      const frame = stack[stack.length - 1];
      if (!('keys' in frame)) continue; // Valid object keys can only occur inside an object.
      frame.key = JSON.parse(raw.slice(start, i + 1));
      if (frame.keys.has(frame.key)) {
        throw new ModelInputError(`JSON 字段 ${fieldPath(stack)} 重复赋值，请只保留一个值。`);
      }
      frame.keys.add(frame.key);
    }
  }
  return data;
}
