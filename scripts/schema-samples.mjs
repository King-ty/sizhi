// Schema-driven parameter domains, precompute combinations, and ≥5 legal test vectors per model.

/** @typedef {import('../lib/bridge/types.ts').ParamFieldSpec} Parameter */
/** @typedef {import('../lib/bridge/types.ts').JsonValue} Value */
/** @type {Parameter} */
const fallbackTri = { kind: 'tri', name: '', typeLabel: 'FactStatus' };

/**
 * @template T
 * @param {T[][]} domains
 * @returns {T[][]}
 */
export function cartesian(domains, limit = Number.MAX_SAFE_INTEGER) {
  if (domains.length === 0) return [[]];
  /** @type {T[][]} */
  let combos = [[]];
  for (const d of domains) {
    const next = [];
    for (const prefix of combos) {
      for (const v of d) {
        next.push([...prefix, v]);
        if (next.length >= limit) break;
      }
      if (next.length >= limit) break;
    }
    combos = next;
    if (combos.length === 0) return [];
  }
  return combos;
}

/**
 * @template T
 * @param {T[]} items
 * @returns {T[]}
 */
function dedupeJsonList(items) {
  const seen = new Set();
  const out = [];
  for (const x of items) {
    const k = JSON.stringify(x);
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}

/**
 * @param {Parameter} p
 * @returns {Value[]}
 */
export function domainForParam(p) {
  switch (p.kind) {
    case 'tri':
      return ['negated', 'undetermined', 'established'];
    case 'bool':
      return [false, true];
    case 'option-int':
      return [null, 0, 1, 2, 5, 10, 20, 30, 35, 60, 100];
    case 'int':
      if (Array.isArray(p.allowedNumbers) && p.allowedNumbers.length > 0) return p.allowedNumbers;
      if (p.leanType === 'Int') return [-10, -1, 0, 1, 2, 5, 10, 20, 35, 60, 100];
      return [0, 1, 2, 5, 10, 20, 30, 35, 60, 100];
    case 'string':
      return ['', '甲', '虚构事项', '测试'];
    case 'option': {
      const inner = domainForParam(p.item || fallbackTri);
      return dedupeJsonList([null, ...inner.slice(0, 6)]);
    }
    case 'list': {
      const ed = domainForParam(p.element || fallbackTri);
      const e0 = ed[0];
      const e1 = ed[Math.min(1, ed.length - 1)];
      const e2 = ed[Math.min(2, ed.length - 1)];
      return dedupeJsonList([[], [e0], [e1], [e0, e1], [e0, e1, e2]]);
    }
    case 'tuple': {
      const items = Array.isArray(p.items) ? p.items : [];
      return cartesian(items.map((x) => domainForParam(x)), 24);
    }
    case 'struct': {
      if (Array.isArray(p.sampleDomain) && p.sampleDomain.length > 0) return p.sampleDomain.map((x) => structuredClone(x));
      const fs = Array.isArray(p.fields) ? p.fields : [];
      if (fs.length === 0) return [{}];
      const rows = cartesian(fs.map((f) => domainForParam(f)), 32);
      return dedupeJsonList(rows.map((vals) => {
        /** @type {Record<string, Value>} */
        const o = {};
        fs.forEach((f, i) => { o[f.name] = vals[i]; });
        return o;
      }));
    }
    case 'enum':
      return Array.isArray(p.values) && p.values.length > 0 ? p.values : ['__missing_enum_value'];
    case 'fin': {
      const n = typeof p.size === 'number' && Number.isInteger(p.size) && p.size > 0 ? p.size : 1;
      const vals = [0, 1, 2, 3, 4, 5].filter((x) => x < n);
      return vals.length > 0 ? vals : [0];
    }
    case 'adt': {
      const cs = Array.isArray(p.cases) ? p.cases : [];
      const out = [];
      for (const c of cs) {
        if (Array.isArray(c.sampleFields) && c.sampleFields.length > 0) {
          for (const fObj of c.sampleFields) out.push({ tag: c.tag, fields: structuredClone(fObj) });
          continue;
        }
        const fs = Array.isArray(c.fields) ? c.fields : [];
        const rows = fs.length === 0 ? [[]] : cartesian(fs.map((f) => domainForParam(f)), 4);
        for (const vals of rows) {
          /** @type {Record<string, Value>} */
          const fieldsObj = {};
          fs.forEach((f, i) => { fieldsObj[f.name] = vals[i]; });
          out.push({ tag: c.tag, fields: fieldsObj });
        }
      }
      return out.length > 0 ? dedupeJsonList(out).slice(0, 64) : [{ tag: '__unknown', fields: {} }];
    }
    case 'sum': {
      const ls = domainForParam(p.left || fallbackTri).slice(0, 4);
      const rs = domainForParam(p.right || fallbackTri).slice(0, 4);
      return dedupeJsonList([
        ...ls.map((v) => ({ tag: 'inl', value: v })),
        ...rs.map((v) => ({ tag: 'inr', value: v })),
      ]);
    }
    case 'fun-table': {
      const keys = Array.isArray(p.domainKeys) ? p.domainKeys : [];
      const rDom = domainForParam(p.ret || fallbackTri);
      if (keys.length === 0) return [{}];
      /** @type {Value[]} */
      const variants = [];
      /** @param {(index:number)=>Value} fn */
      const pushObj = (fn) => {
        /** @type {Record<string, Value>} */
        const o = {};
        keys.forEach((k, i) => { o[k] = fn(i); });
        variants.push(o);
      };
      const count = Math.max(3, Math.min(rDom.length, 6));
      for (let v = 0; v < count; v += 1) {
        pushObj(() => rDom[v % rDom.length]);
      }
      for (let shift = 1; shift <= 2; shift += 1) {
        pushObj((i) => rDom[(i + shift) % rDom.length]);
      }
      return dedupeJsonList(variants);
    }
    case 'fn-expr': {
      const retSpec = p.ret || fallbackTri;
      const argSchemas = Array.isArray(p.args) ? p.args : [];
      const rDom = domainForParam(retSpec).filter((v) => v !== null && v !== undefined);
      /** @type {Value[]} */
      const out = [];
      for (const v of rDom.slice(0, 4)) out.push({ op: 'lit', value: v });
      const lit0 = out.length > 0 ? out[0] : { op: 'lit', value: 'established' };
      const lit1 = out.length > 1 ? out[1] : lit0;
      if (retSpec.kind === 'tri') {
        out.push({ op: 'not', arg: { op: 'lit', value: 'established' } });
        out.push({ op: 'and', args: [{ op: 'lit', value: 'established' }, { op: 'lit', value: 'negated' }] });
        out.push({ op: 'or', args: [{ op: 'lit', value: 'negated' }, { op: 'lit', value: 'established' }] });
        out.push({ op: 'if', cond: { op: 'lit', value: 'established' }, then: lit0, else: lit1 });
      } else if (retSpec.kind === 'bool') {
        out.push({ op: 'toBool', arg: { op: 'lit', value: 'established' } });
        out.push({ op: 'toBool', arg: { op: 'lit', value: 'negated' } });
      } else if (retSpec.kind === 'int' || retSpec.kind === 'fin') {
        out.push({ op: 'add', args: [{ op: 'lit', value: 1 }, { op: 'lit', value: 2 }] });
      }
      const a0 = argSchemas[0];
      if (a0 && (a0.kind === 'int' || a0.kind === 'fin' || a0.kind === 'option-int')) {
        /** @type {Value} */
        const cmpCond = { op: 'cmp', cmpOp: '<', args: [{ op: 'arg', index: 0 }, { op: 'lit', value: 10 }] };
        if (retSpec.kind === 'tri') out.push({ op: 'if', cond: cmpCond, then: { op: 'lit', value: 'established' }, else: { op: 'lit', value: 'negated' } });
        else if (retSpec.kind === 'bool') out.push({ op: 'toBool', arg: cmpCond });
      }
      const uniq = dedupeJsonList(out);
      // Bind an existing well-typed value. Double negation is invalid for dates,
      // records, numeric results and other non-truth types.
      if (uniq.length === 0) throw new Error('函数返回类型没有可用的合法样本');
      const literals = uniq.slice();
      for (let i = 0; uniq.length < 8; i++) {
        const name = 'sample' + i;
        uniq.push({ op: 'let', name, value: literals[i % literals.length], body: { op: 'var', name } });
      }
      return uniq;
    }
    default:
      return [0, 1, 2];
  }
}

/**
 * @param {{params:Parameter[]}} spec
 * @returns {{mode:'exhaustive'|'sample',exhaustive:boolean,combos:Value[][]}}
 */
export function generateInputCombinations(spec, maxExhaustive = 20000, maxSample = 512) {
  const pDomains = (spec.params || []).map((p) => domainForParam(p));
  let total = 1;
  for (const d of pDomains) total *= Math.max(1, d.length);
  const allTriBool = (spec.params || []).every((p) => p.kind === 'tri' || p.kind === 'bool');
  if (allTriBool && total <= maxExhaustive) {
    return { mode: 'exhaustive', exhaustive: true, combos: cartesian(pDomains) };
  }
  const all = cartesian(pDomains, 20000);
  const target = Math.max(1, Math.min(maxSample, all.length));
  if (all.length <= target) {
    return { mode: 'sample', exhaustive: false, combos: all.length > 0 ? all : [pDomains.length === 0 ? [] : []] };
  }
  const picked = [];
  const seen = new Set();
  for (let i = 0; i < target; i += 1) {
    const idx = Math.floor((i * (all.length - 1)) / Math.max(1, target - 1));
    const k = JSON.stringify(all[idx]);
    if (!seen.has(k)) { seen.add(k); picked.push(all[idx]); }
  }
  return { mode: 'sample', exhaustive: false, combos: picked.length > 0 ? picked : [all[0]] };
}

/** @param {{id:string,params:Parameter[]}} modelSpec */
export function generateSchemaSamples(modelSpec, minCount = 6) {
  const params = modelSpec.params || [];
  const pDomains = params.map((p) => domainForParam(p));
  const all = cartesian(pDomains, 20000);
  const pool = all.length > 0 ? all : [params.length === 0 ? [] : []];
  const target = Math.max(minCount, Math.min(pool.length, Math.max(minCount, 8)));
  const picked = [];
  const seen = new Set();
  for (let i = 0; i < target && picked.length < target; i += 1) {
    const idx = pool.length === 1 ? 0 : Math.floor((i * (pool.length - 1)) / Math.max(1, target - 1));
    const k = JSON.stringify(pool[idx]);
    if (!seen.has(k)) { seen.add(k); picked.push(pool[idx]); }
  }
  let cursor = 0;
  while (picked.length < target) {
    picked.push(pool[cursor % pool.length]);
    cursor += 1;
  }
  return picked.map((args, sampleIndex) => ({
    modelId: modelSpec.id,
    sampleIndex,
    args: structuredClone(args),
  }));
}

/**
 * @param {Parameter} p
 * @param {Value} v
 * @param {string} path
 * @returns {string|null}
 */
function checkValueAgainstParam(p, v, path) {
  /** @param {string} msg */
  const err = (msg) => `${path}: ${msg}`;
  switch (p.kind) {
    case 'tri':
      return (v === 'established' || v === 'negated' || v === 'undetermined') ? null : err('应为三值字符串');
    case 'bool':
      return typeof v === 'boolean' ? null : err('应为 true/false');
    case 'int': {
      if (typeof v !== 'number' || !Number.isInteger(v)) return err('应为整数');
      if (p.leanType !== 'Int' && v < 0) return err('Nat 不能为负');
      return null;
    }
    case 'option-int':
      if (v === null) return null;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return err('Option Nat 应为 null 或非负整数');
      return null;
    case 'string':
      return typeof v === 'string' ? null : err('应为字符串');
    case 'option':
      if (v === null) return null;
      return checkValueAgainstParam(p.item || fallbackTri, v, `${path}.item`);
    case 'list': {
      if (!Array.isArray(v)) return err('应为数组');
      for (let i = 0; i < v.length; i += 1) {
        const e = checkValueAgainstParam(p.element || fallbackTri, v[i], `${path}[${i}]`);
        if (e) return e;
      }
      return null;
    }
    case 'tuple': {
      const items = p.items || [];
      if (!Array.isArray(v) || v.length !== items.length) return err(`元组长度应为 ${items.length}`);
      for (let i = 0; i < items.length; i += 1) {
        const e = checkValueAgainstParam(items[i], v[i], `${path}[${i}]`);
        if (e) return e;
      }
      return null;
    }
    case 'struct': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err('应为对象');
      for (const f of p.fields || []) {
        if (!(f.name in v)) return err(`缺少字段 ${f.name}`);
        const e = checkValueAgainstParam(f, v[f.name], `${path}.${f.name}`);
        if (e) return e;
      }
      return null;
    }
    case 'enum':
      if (typeof v !== 'string' || !(p.values || []).includes(v)) return err(`应为枚举值之一 [${(p.values || []).join(', ')}]`);
      return null;
    case 'fin': {
      const n = typeof p.size === 'number' && Number.isInteger(p.size) ? p.size : 1;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= n) return err(`应为 0 到 ${n - 1} 之间的整数`);
      return null;
    }
    case 'adt': {
      if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.tag !== 'string') return err('应为含 tag 字符串的对象');
      const cs = (p.cases || []).find((c) => c.tag === v.tag);
      if (!cs) return err(`未知分支 tag: ${v.tag}`);
      const fv = v.fields;
      if (!fv || typeof fv !== 'object' || Array.isArray(fv)) return err('fields 应为对象');
      for (const f of cs.fields || []) {
        if (!(f.name in fv)) return err(`分支 ${cs.tag} 缺少字段 ${f.name}`);
        const e = checkValueAgainstParam(f, fv[f.name], `${path}.${f.name}`);
        if (e) return e;
      }
      return null;
    }
    case 'sum': {
      if (!v || typeof v !== 'object' || Array.isArray(v) || !('value' in v)) return err('应为 { tag: inl/inr, value } 对象');
      if (v.tag === 'inl') return checkValueAgainstParam(p.left || fallbackTri, v.value, `${path}.value`);
      if (v.tag === 'inr') return checkValueAgainstParam(p.right || fallbackTri, v.value, `${path}.value`);
      return err('tag 应为 inl 或 inr');
    }
    case 'fun-table': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err('真值表参数应为 JSON 对象');
      for (const k of p.domainKeys || []) {
        if (!(k in v)) return err(`真值表缺少定义域键 ${k}`);
        const e = checkValueAgainstParam(p.ret || fallbackTri, v[k], `${path}[${k}]`);
        if (e) return e;
      }
      return null;
    }
    case 'fn-expr':
      return validateDslJson(v, (p.args || []).length, [], path, err);
    default:
      return null;
  }
}

const DSL_OPS = new Set(['lit', 'arg', 'var', 'let', 'field', 'not', 'and', 'or', 'implies', 'cmp', 'if', 'add', 'sub', 'mul', 'div', 'toBool', 'toTri']);

/**
 * @param {Value} v
 * @param {number} numArgs
 * @param {string[]} bound
 * @param {string} path
 * @param {(message:string) => string} err
 * @returns {string|null}
 */
function validateDslJson(v, numArgs, bound, path, err) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.op !== 'string') return err('公式节点须为含 op 字符串的 JSON 对象');
  if (!DSL_OPS.has(v.op)) return err(`未知公式算子: ${v.op}`);
  /**
   * @param {string} key
   * @returns {string|null}
   */
  const needExpr = (key) => validateDslJson(v[key], numArgs, bound, `${path}.${key}`, err);
  switch (v.op) {
    case 'lit': return 'value' in v ? null : err('lit 缺少 value');
    case 'arg':
      if (typeof v.index !== 'number' || !Number.isInteger(v.index) || v.index < 0 || v.index >= numArgs) return err(`arg index 须为 0..${numArgs - 1}`);
      return null;
    case 'var':
      return typeof v.name === 'string' && bound.includes(v.name) ? null : err(`未绑定变量: ${v.name}`);
    case 'let': {
      if (typeof v.name !== 'string' || !v.name) return err('let 缺少 name');
      const e1 = needExpr('value');
      if (e1) return e1;
      return validateDslJson(v.body, numArgs, [v.name, ...bound], `${path}.body`, err);
    }
    case 'field':
      if (typeof v.field !== 'string') return err('field 缺少字段名字符串');
      return needExpr('arg');
    case 'not': case 'toBool': case 'toTri':
      return needExpr('arg');
    case 'and': case 'or': case 'add': case 'sub': case 'mul': case 'div': {
      if (!Array.isArray(v.args) || v.args.length === 0) return err(`${v.op} 需要非空 args 数组`);
      for (let i = 0; i < v.args.length; i += 1) {
        const e = validateDslJson(v.args[i], numArgs, bound, `${path}.args[${i}]`, err);
        if (e) return e;
      }
      return null;
    }
    case 'implies':
      return needExpr('a') || needExpr('b');
    case 'cmp': {
      if (typeof v.cmpOp !== 'string' || !['==', '!=', '<', '<=', '>', '>='].includes(v.cmpOp)) return err('cmpOp 非法');
      if (!Array.isArray(v.args) || v.args.length !== 2) return err('cmp 需要 2 个 args');
      return validateArguments(v.args, numArgs, bound, path, err);
    }
    case 'if':
      return needExpr('cond') || needExpr('then') || needExpr('else');
    default:
      return null;
  }
}

/**
 * @param {Value[]} v
 * @param {number} numArgs
 * @param {string[]} bound
 * @param {string} path
 * @param {(message:string) => string} err
 * @returns {string|null}
 */
function validateArguments(v, numArgs, bound, path, err) {
  for (let i = 0; i < v.length; i += 1) {
    const e = validateDslJson(v[i], numArgs, bound, `${path}.args[${i}]`, err);
    if (e) return e;
  }
  return null;
}

/**
 * @param {Parameter[]} params
 * @param {Value[]} args
 */
export function validateArgsAgainstSchema(params, args) {
  if (!Array.isArray(args)) return 'args 不是数组';
  if (args.length !== (params || []).length) return `参数个数应为 ${(params || []).length}，实收 ${args.length}`;
  for (let i = 0; i < params.length; i += 1) {
    const e = checkValueAgainstParam(params[i], args[i], `p${i}(${params[i].name || i})`);
    if (e) return e;
  }
  return null;
}
