import type { Term } from '../proof/terms.ts';
import { isObj } from './claim-value.ts';
import type { Independence } from './dependence-proof.ts';
import { sha256Hex } from './sha256.ts';
import type { SelfCheckReport } from './types.ts';

type Part = string | number | Term;
interface Branch { next: Map<Part, Branch>; term?: Term }

/** Only completed, locally built terms enter this per-report trie. A Map key
 * includes the literal type or the exact identity of a canonical child.
 * Variable bindings, evidence and proof environments stay on individual rows. */
export function shareProofTerms() {
  const root: Branch = { next: new Map() };
  function share(raw: Term): Term {
    let branch = root;
    const parts: Term = [raw[0]];
    for (const [i, child] of raw.entries()) {
      const value = Array.isArray(child) ? share(child) : child;
      if (i) parts.push(value);
      let next = branch.next.get(value);
      if (!next) {
        next = { next: new Map() };
        branch.next.set(value, next);
      }
      branch = next;
    }
    if (branch.term) return branch.term;
    Object.freeze(parts);
    branch.term = parts;
    return parts;
  }
  return (proof: Independence): Independence => ({
    ...proof, goal: { ...proof.goal, draft: share(proof.goal.draft), target: share(proof.goal.target) },
  });
}

type Node = [string, ...(string | number | [number])[]];
const format = 'sizhi-selfcheck-compact';

function valid(ok: unknown): asserts ok {
  if (!ok) throw new Error('报告编码版本、内容或公式引用无效，请重新读取完整报告。');
}

/** The wire representation stores only earlier-child references. Never use
 * reportHash for this check: optional proof stages deliberately share it. */
export function packReport(report: SelfCheckReport) {
  const nodes: Node[] = [];
  const byValue = new Map<string, number>();
  const byObject = new WeakMap<Term, number>();
  function save(t: Term): number {
    const cached = byObject.get(t);
    if (cached !== undefined) return cached;
    const row: Node = [t[0]];
    for (const value of t.slice(1)) row.push(Array.isArray(value) ? [save(value)] : value);
    const key = JSON.stringify(row);
    let id = byValue.get(key);
    if (id === undefined) {
      id = nodes.length;
      nodes.push(row);
      byValue.set(key, id);
    }
    byObject.set(t, id);
    return id;
  }
  const dep = report.keyFacts.dependence;
  const checks = dep?.checks.map(check => {
    if (!check.proof) return check;
    const { goal } = check.proof;
    return { ...check, proof: { ...check.proof, goal: { ...goal, draft: save(goal.draft), target: save(goal.target) } } };
  });
  const data = dep ? { ...report, keyFacts: { ...report.keyFacts, dependence: { ...dep, checks } } } : report;
  const payload = { format, version: 1, nodes, data };
  return { ...payload, digest: sha256Hex(JSON.stringify(payload)) };
}

function isReport(value: unknown): value is SelfCheckReport {
  return isObj(value) && value.format === 'sizhi-selfcheck' && value.version === 1
    && (value.overall === 'pass' || value.overall === 'rejected') && typeof value.reportHash === 'string'
    && Array.isArray(value.checks) && isObj(value.keyFacts) && Array.isArray(value.keyFacts.critical)
    && Array.isArray(value.keyFacts.irrelevant) && isObj(value.stats) && isObj(value.reproducibility);
}

/** Decode for display/export only. The digest detects corruption, it cannot
 * authenticate a submitted document or replace replay against the kernel. */
export function unpackReport(raw: unknown): SelfCheckReport {
  if (isReport(raw)) {
    const dep = raw.keyFacts.dependence;
    if (dep !== undefined) {
      valid(dep && Array.isArray(dep.groups) && Array.isArray(dep.checks));
      // The payload of a compact envelope is not a standalone v1 report.
      for (const check of dep.checks) {
        valid(check && Array.isArray(check.varying));
        if (check.proof) valid(Array.isArray(check.proof.goal?.draft) && Array.isArray(check.proof.goal?.target));
      }
    }
    return raw;
  }
  valid(isObj(raw) && raw.format === format && raw.version === 1 && Array.isArray(raw.nodes));
  const { nodes, data, version } = raw;
  valid(raw.digest === sha256Hex(JSON.stringify({ format, version, nodes, data })));
  valid(isReport(data));
  const terms: Term[] = [];
  const ref = (id: unknown) => {
    valid(typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 && id < terms.length);
    return terms[id];
  };
  for (const node of nodes) {
    valid(Array.isArray(node) && typeof node[0] === 'string' && node[0].length > 0);
    const term: Term = [node[0]];
    for (const part of node.slice(1)) {
      if (Array.isArray(part)) {
        valid(part.length === 1);
        term.push(ref(part[0]));
      } else {
        valid(typeof part === 'string' || Number.isSafeInteger(part));
        term.push(part);
      }
    }
    Object.freeze(term);
    terms.push(term);
  }
  const dep = data.keyFacts.dependence;
  if (dep === undefined) { valid(!nodes.length); return data; }
  valid(dep && Array.isArray(dep.groups) && Array.isArray(dep.checks));
  const ids = new Set(dep.groups.map(g => {
    valid(g && typeof g.id === 'string' && g.id && Array.isArray(g.refs) && g.refs.length);
    return g.id;
  }));
  valid(ids.size === dep.groups.length);
  const checks = dep.checks.map(check => {
    valid(check && Array.isArray(check.varying) && check.varying.length && new Set(check.varying).size === check.varying.length
      && check.varying.every(id => ids.has(id)));
    if (!check.proof) {
      valid(check.status !== 'proved' && check.status !== 'unproved');
      return check;
    }
    const { goal, upstreamCommit, strategy } = check.proof;
    valid(goal?.kind === 'all' && upstreamCommit === data.upstreamCommit && Array.isArray(goal.domains)
      && goal.domains.length === check.varying.length && goal.domains.every(d => ['tri', 'nat', 'int', 'bool', 'string'].includes(d))
      && Number.isInteger(goal.mode) && goal.mode >= 0 && goal.mode <= 3
      && typeof check.proof.environmentSha256 === 'string' && typeof check.proof.indexSha256 === 'string'
      && typeof check.proof.kernel === 'string' && Array.isArray(check.proof.models)
      && check.proof.models.every(m => m && typeof m.id === 'string' && typeof m.signature === 'string' && Number.isSafeInteger(m.slot))
      && (strategy === null || typeof strategy === 'string' && strategy) && check.status === (strategy ? 'proved' : 'unproved'));
    return { ...check, proof: { ...check.proof, goal: { ...goal, draft: ref(goal.draft), target: ref(goal.target) } } };
  });
  return { ...data, keyFacts: { ...data.keyFacts, dependence: { ...dep, checks } } };
}

/** Emit ordinary v1 JSON one row at a time, preserving property order. */
export function* reportChunks(report: SelfCheckReport): Generator<string> {
  function* fields(object: object): Generator<string> {
    yield '{';
    let comma = '';
    for (const [name, value] of Object.entries(object)) {
      if (value === undefined) continue;
      yield comma + JSON.stringify(name) + ':';
      comma = ',';
      if (name === 'keyFacts' || name === 'dependence') yield* fields(value);
      else if (Array.isArray(value)) {
        yield '[';
        for (const [i, row] of value.entries()) yield (i ? ',' : '') + JSON.stringify(row);
        yield ']';
      } else yield JSON.stringify(value);
    }
    yield '}';
  }
  yield* fields(report);
}
