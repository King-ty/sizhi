// Schema-driven parameter domains, precompute combinations, and ≥5 legal test vectors per model.

export function cartesian(domains, limit = Number.MAX_SAFE_INTEGER) {
  if (domains.length === 0) return [[]];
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

function dedupeJsonList(items) {
  const seen = new Set();
  const out = [];
  for (const x of items) {
    const k = JSON.stringify(x);
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}

export function domainForParam(p) {
  switch (p.kind) {
    case 'tri':
      return ['negated', 'undetermined', 'established'];
    case 'bool':
      return [false, true];
    case 'option-int':
      return [null, 0, 1, 2, 5, 10, 20, 30, 35, 60, 100];
    case 'int':
      if (p.leanType === 'Int') return [-10, -1, 0, 1, 2, 5, 10, 20, 35, 60, 100];
      return [0, 1, 2, 5, 10, 20, 30, 35, 60, 100];
    case 'string':
      return ['', '甲', '虚构事项', '测试'];
    case 'option': {
      const inner = domainForParam(p.item || { kind: 'tri' });
      return dedupeJsonList([null, ...inner.slice(0, 6)]);
    }
    case 'list': {
      const ed = domainForParam(p.element || { kind: 'tri' });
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
      const fs = Array.isArray(p.fields) ? p.fields : [];
      if (fs.length === 0) return [{}];
      return cartesian(fs.map((f) => domainForParam(f)), 32);
    }
    default:
      return [0, 1, 2];
  }
}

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

function checkValueAgainstParam(p, v, path) {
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
      return checkValueAgainstParam(p.item || { kind: 'tri' }, v, `${path}.item`);
    case 'list': {
      if (!Array.isArray(v)) return err('应为数组');
      for (let i = 0; i < v.length; i += 1) {
        const e = checkValueAgainstParam(p.element || { kind: 'tri' }, v[i], `${path}[${i}]`);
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
    default:
      return null;
  }
}

export function validateArgsAgainstSchema(params, args) {
  if (!Array.isArray(args)) return 'args 不是数组';
  if (args.length !== (params || []).length) return `参数个数应为 ${(params || []).length}，实收 ${args.length}`;
  for (let i = 0; i < params.length; i += 1) {
    const e = checkValueAgainstParam(params[i], args[i], `p${i}(${params[i].name || i})`);
    if (e) return e;
  }
  return null;
}
