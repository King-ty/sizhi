import type { JsonValue } from '../lib/bridge/types.ts';
import type { ModelJob } from './bridge-types.ts';

export type NativeResult = { ok: true; result: JsonValue } | { ok: false; error: string };

function isValue(x: unknown): x is JsonValue {
  if (typeof x === 'number') return Number.isFinite(x);
  if (typeof x === 'object') return x === null || Object.values(x).every(isValue);
  return typeof x === 'boolean' || typeof x === 'string';
}

// An explicit model error is data. An incomplete or ambiguous batch is a build failure.
export function collectResults(jobs: Pick<ModelJob, 'key'>[], envelope: unknown, target: Map<string, NativeResult>) {
  const pending = new Set(jobs.map(job => job.key));
  if (pending.size !== jobs.length) throw new Error('原生批处理任务键重复');
  if (!envelope || typeof envelope !== 'object' || !('results' in envelope) || !Array.isArray(envelope.results)) {
    throw new Error('原生批处理缺少结果数组');
  }
  const batch = new Map<string, NativeResult>();
  for (const row of envelope.results as unknown[]) {
    if (!row || typeof row !== 'object' || !('key' in row) || !('ok' in row) || typeof row.key !== 'string'
      || !pending.delete(row.key) || target.has(row.key)) throw new Error('原生批处理返回了重复或未请求的任务键');
    if (row.ok === true && 'result' in row && isValue(row.result)) {
      batch.set(row.key, { ok: true, result: row.result });
    } else if (row.ok === false && 'error' in row && typeof row.error === 'string') {
      batch.set(row.key, { ok: false, error: row.error });
    } else throw new Error('原生批处理结果格式错误');
  }
  if (pending.size) throw new Error(`原生批处理缺少 ${pending.size} 条结果`);
  for (const [key, value] of batch) target.set(key, value);
}

export function requireEntry<T>(entries: ReadonlyMap<string, T>, key: string): T {
  const entry = entries.get(key);
  if (entry === undefined) throw new Error('构建阶段缺少对应的输入或结果');
  return entry;
}

export function requireSuccess(results: ReadonlyMap<string, NativeResult>, key: string): JsonValue {
  const entry = requireEntry(results, key);
  if (!entry.ok) throw new Error('构建阶段不得将执行失败的任务导出为成功向量');
  return entry.result;
}
