import type { JsonValue } from './types.ts';

export function canonicalize(value: JsonValue): JsonValue {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out: { [key: string]: JsonValue } = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    out[key] = canonicalize(value[key]);
  }
  return out;
}

export function canonicalKey(value: JsonValue): string {
  return JSON.stringify(canonicalize(value));
}
