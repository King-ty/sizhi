import type { JsonValue, ParamFieldSpec } from './types.ts';

export type ArgumentPath = (string | number)[];
export type ArgumentField = {
  spec: ParamFieldSpec;
  value: JsonValue;
  path: ArgumentPath;
  // The same JSON location can represent both an option and its payload.
  optionalPayload?: boolean;
};

export function pathSuffix(path?: ArgumentPath): string {
  return (path ?? []).map(key => typeof key === 'number' ? '[' + key + ']'
    : /^[A-Za-z_]\w*$/.test(key) ? '.' + key : '[' + JSON.stringify(key) + ']').join('');
}

function object(value: JsonValue): value is Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Walk only the JSON fields exposed by the signature. Never treat an operator
 * index, branch label, or other implementation detail as a submitted fact. */
export function* argumentFields(
  spec: ParamFieldSpec, value: JsonValue, path: ArgumentPath = [], optionalPayload = false,
): Generator<ArgumentField> {
  const current = { spec, value, path, optionalPayload };
  if (value === null) { yield current; return; }
  if (spec.kind === 'option' && spec.item) {
    yield current;
    yield* argumentFields(spec.item, value, path, true);
  } else if ((spec.kind === 'tuple' || spec.kind === 'list') && Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const field = spec.kind === 'list' ? spec.element : spec.items?.[i];
      if (field) yield* argumentFields(field, item, [...path, i]);
    }
  } else if (spec.kind === 'struct' && object(value)) {
    for (const f of spec.fields ?? []) {
      if (Object.hasOwn(value, f.name)) yield* argumentFields(f, value[f.name], [...path, f.name]);
    }
  } else if (spec.kind === 'adt' && object(value) && object(value.fields)) {
    const variant = spec.cases?.find(c => c.tag === value.tag);
    for (const f of variant?.fields ?? []) {
      if (Object.hasOwn(value.fields, f.name)) yield* argumentFields(f, value.fields[f.name], [...path, 'fields', f.name]);
    }
  } else if (spec.kind === 'sum' && object(value)) {
    const child = value.tag === 'inl' ? spec.left : value.tag === 'inr' ? spec.right : undefined;
    if (child) yield* argumentFields(child, value.value, [...path, 'value']);
  } else if (spec.kind === 'fun-table' && spec.ret && object(value)) {
    for (const key of spec.domainKeys ?? []) {
      if (Object.hasOwn(value, key)) yield* argumentFields(spec.returnsByKey?.[key] ?? spec.ret, value[key], [...path, key]);
    }
  } else if (spec.kind === 'fn-expr' && spec.ret && object(value)) {
    yield* returnFields(spec.ret, value, path, new Map());
  } else {
    yield current;
  }
}

// Only literals used as the result of a function have its declared return
// type. Follow both branches and let aliases once. Conditions, coefficients
// and argument indices do not inherit the unit of the returned quantity.
function* returnFields(
  ret: ParamFieldSpec, node: JsonValue, path: ArgumentPath, bindings: Map<string, { used: boolean }>,
): Generator<ArgumentField> {
  if (!object(node)) return;
  switch (node.op) {
    case 'lit':
      if (Object.hasOwn(node, 'value')) yield* argumentFields(ret, node.value, [...path, 'value']);
      break;
    case 'if':
      yield* returnFields(ret, node.then, [...path, 'then'], bindings);
      yield* returnFields(ret, node.else, [...path, 'else'], bindings);
      break;
    case 'let': {
      if (typeof node.name !== 'string') return;
      const previous = bindings.get(node.name);
      const binding = { used: false };
      bindings.set(node.name, binding);
      yield* returnFields(ret, node.body, [...path, 'body'], bindings);
      if (previous) bindings.set(node.name, previous);
      else bindings.delete(node.name);
      if (binding.used) yield* returnFields(ret, node.value, [...path, 'value'], bindings);
      break;
    }
    case 'var': {
      const binding = typeof node.name === 'string' && bindings.get(node.name);
      if (binding) binding.used = true;
      break;
    }
  }
}
