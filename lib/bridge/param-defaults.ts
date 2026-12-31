import { parseExactJson } from './model-arguments.ts';
import type { JsonValue, ParamFieldSpec, ParamSpec, ResultSpec } from './types.ts';

export function defaultArgForParam(p: ParamSpec | Omit<ParamSpec, 'index'> | ParamFieldSpec): JsonValue {
  switch (p.kind) {
    case 'tri':
      return 'established';
    case 'bool':
      return true;
    case 'int':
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
    case 'enum':
      return (p.values && p.values[0]) || '';
    case 'fin':
      return 0;
    case 'adt': {
      const c = (p.cases || [])[0];
      if (!c) return { tag: '', fields: {} };
      const obj: { [k: string]: JsonValue } = {};
      for (const f of c.fields || []) obj[f.name] = defaultArgForParam(f);
      return { tag: c.tag, fields: obj };
    }
    case 'sum':
      return { tag: 'inl', value: p.left ? defaultArgForParam(p.left) : null };
    case 'fn-expr': {
      const retVal = p.ret ? defaultArgForParam(p.ret) : 'established';
      return { op: 'lit', value: retVal };
    }
    case 'fun-table': {
      const obj: { [k: string]: JsonValue } = {};
      for (const k of p.domainKeys || []) obj[k] = p.ret ? defaultArgForParam(p.ret) : 'established';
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
    if (p.kind === 'enum' && p.values && p.values.length > 0) return p.values[(variant + i) % p.values.length];
    return base;
  });
}

export function parseRawParamInput(raw: string, p: ParamSpec): JsonValue {
  const t = raw.trim();
  if (p.kind === 'tri') {
    if (t === 'established' || t === 'negated' || t === 'undetermined') return t;
  }
  if (p.kind === 'enum') {
    if (t.startsWith('"')) {
      const parsed = parseExactJson(t) as JsonValue;
      if (typeof parsed === 'string') return parsed;
      throw new Error(`参数 ${p.index + 1} 枚举值必须是字符串`);
    }
    if (t !== '') return t;
  }
  if (p.kind === 'bool' && (t === 'true' || t === 'false')) return t === 'true';
  if ((p.kind === 'int' || p.kind === 'option-int' || p.kind === 'fin') && t !== '') {
    if (p.kind === 'option-int' && t === 'null') return null;
    const n = Number(t);
    if (Number.isFinite(n) && Number.isInteger(n)) return n;
  }
  try {
    return parseExactJson(raw) as JsonValue;
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    if (p.kind === 'string') return raw;
    throw new Error(`参数 ${p.index + 1}（${p.typeLabel}）输入不是合法 JSON：${raw.slice(0, 40)}`);
  }
}

export function defaultResultPreview(spec: ResultSpec): string {
  return `${spec.typeLabel} (${spec.kind})`;
}
