import type { JsonValue, ParamSpec, ResultSpec } from './types.ts';

export function defaultArgForParam(p: ParamSpec | Omit<ParamSpec, 'index'>): JsonValue {
  switch (p.kind) {
    case 'tri':
      return 'established';
    case 'bool':
      return true;
    case 'int':
      return 10;
    case 'option-int':
      return 10;
    case 'string':
      return '虚构测试';
    case 'option':
      return p.item ? defaultArgForParam(p.item) : null;
    case 'list':
      return [p.element ? defaultArgForParam(p.element) : 'established'];
    case 'tuple':
      return (p.items || []).map((it) => defaultArgForParam(it));
    case 'struct': {
      const obj: { [k: string]: JsonValue } = {};
      for (const f of p.fields || []) obj[f.name] = defaultArgForParam(f);
      return obj;
    }
    default:
      return null;
  }
}

export function sampleArgsForParams(params: ParamSpec[], variant = 0): JsonValue[] {
  const triCycle = ['established', 'negated', 'undetermined'];
  return params.map((p, i) => {
    const base = defaultArgForParam(p);
    if (p.kind === 'tri') return triCycle[(variant + i) % triCycle.length];
    if (p.kind === 'int' || p.kind === 'option-int') return [0, 1, 10, 20, 35, 60, 100][(variant + i) % 7];
    if (p.kind === 'bool') return (variant + i) % 2 === 0;
    return base;
  });
}

export function parseRawParamInput(raw: string, p: ParamSpec): JsonValue {
  const t = raw.trim();
  if (p.kind === 'tri') {
    if (t === 'established' || t === 'negated' || t === 'undetermined') return t;
  }
  if (p.kind === 'bool' && (t === 'true' || t === 'false')) return t === 'true';
  if ((p.kind === 'int' || p.kind === 'option-int') && t !== '') {
    if (p.kind === 'option-int' && t === 'null') return null;
    const n = Number(t);
    if (Number.isFinite(n) && Number.isInteger(n)) return n;
  }
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    if (p.kind === 'string') return raw;
    throw new Error(`参数 ${p.index + 1}（${p.typeLabel}）输入不是合法 JSON：${raw.slice(0, 40)}`);
  }
}

export function defaultResultPreview(spec: ResultSpec): string {
  return `${spec.typeLabel} (${spec.kind})`;
}
