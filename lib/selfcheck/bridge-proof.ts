import { convertInteger, type UnitRatio } from '../ir/unit-scale.ts';
import { scaledTerm } from '../proof/scale.ts';
import { argumentFields, type ArgumentPath } from '../bridge/argument-tree.ts';
import type { JsonValue, ModelSpec, ParamFieldSpec } from '../bridge/types.ts';
import { modelTarget } from '../collide/model-target.ts';
import { inputTreatment } from '../proof/parameters.ts';
import type { ProofIndex } from '../proof/resources.ts';
import { literal, modes, nat, type Goal, type Term } from '../proof/terms.ts';
import type { Context, Independence, Varying } from './dependence-proof.ts';
import { canonicalJson, sha256Hex } from './sha256.ts';

export class Unsupported extends Error {}
export class ProofBudget extends Error {}
export function requireShape(ok: unknown): asserts ok { if (!ok) throw new Unsupported(); }
function limit(ok: boolean) { if (!ok) throw new ProofBudget(); }

export function proofSlot(model: ModelSpec, upstream: string, index: ProofIndex) {
  const slot = index.models.findIndex(row => row[0] === model.id);
  requireShape(slot >= 0);
  const signature = sha256Hex(canonicalJson(modelTarget(model, upstream)));
  if (index.models[slot][1] !== signature) throw new Error('证明签名已失效');
  return { id: model.id, slot, signature };
}

function text(value: string): Term { return ['text', value]; }
function list(items: Term[]): Term {
  return items.reduceRight<Term>((tail, item) => ['itemCons', item, tail], ['itemNil']);
}
function scalar(v: JsonValue): Term {
  if (v === null) return ['vNull'];
  if (typeof v === 'string') return ['vString', text(v)];
  if (typeof v === 'boolean') return ['vBool', [v ? 'boolYes' : 'boolNo']];
  requireShape(typeof v === 'number' && Number.isSafeInteger(v));
  return v < 0 ? ['vInt', ['negative', nat(-v)]] : ['vNat', nat(v)];
}

type Binding = { domain: Goal['domains'][number]; term: Term };

// Validate the exact argument before placing the common source variable
// in a direct declaration or a generated JSON bridge invocation.
export function referenceTerm(id: number, type: Binding['domain'], original: JsonValue, argument: JsonValue,
  ratio: UnitRatio | undefined, index: ProofIndex): Term {
  const x: Term = ['x', id];
  if (!ratio) { requireShape(original === argument); return x; }
  requireShape(typeof original === 'number' && typeof argument === 'number' && convertInteger(original, ratio) === argument);
  const term = scaledTerm(x, type, ratio, index);
  requireShape(term);
  return term;
}

// A finite variable ranges over the entire declared set via a surjection
// from Nat. This is independent of examples, observed values and test data.
function binding(p: ParamFieldSpec, i: number, current: JsonValue): Binding {
  const x: Term = ['x', i];
  const treatment = inputTreatment(p);
  if (treatment === 'fin') {
    requireShape(typeof current === 'number' && Number.isSafeInteger(current)
      && Number.isSafeInteger(p.size) && current >= 0 && current < p.size!);
    return { domain: 'nat', term: ['vFin', x, nat(p.size)] };
  }
  const choices = treatment === 'enum' ? p.values : treatment === 'choices' ? p.allowedNumbers : undefined;
  if (choices?.length) {
    requireShape(choices.some(v => v === current));
    limit(choices.length <= 256);
    return { domain: 'nat', term: ['vChoice', x, scalar(choices[0]), list(choices.slice(1).map(scalar))] };
  }
  if (treatment === 'string' && typeof current === 'string') return { domain: 'string', term: ['vString', x] };
  if (treatment === 'bool' && typeof current === 'boolean') return { domain: 'bool', term: ['vBool', x] };
  if ((treatment === 'int' || treatment === 'nat') && typeof current === 'number' && Number.isSafeInteger(current)) {
    if (treatment === 'int') return { domain: 'int', term: ['vInt', x] };
    requireShape(current >= 0);
    return { domain: 'nat', term: ['vNat', x] };
  }
  throw new Unsupported();
}

/** Construct the actual bridge invocation in Lean. Formula nodes, primitive
 * data and result selectors are passed through as data, never as source.
 * An error from a runner or the evaluator cannot satisfy Verified. */
export function bridgeGoal(ctx: Context, variables: Varying, index: ProofIndex) {
  requireShape(index.version === 2 && variables.length);
  limit(ctx.req.claims.length <= 128);
  const active = new Map<string, Map<number, Map<string, number>>>();
  const bindings = new Map<number, Binding>();
  const used = new Map<string, Independence['models'][number]>();
  let missing = 0;
  for (const [i, variable] of variables.entries()) {
    requireShape(variable.refs.length);
    for (const ref of variable.refs) {
      const args = active.get(ref.claimId) ?? new Map<number, Map<string, number>>();
      const paths = args.get(ref.argIndex) ?? new Map<string, number>();
      const key = JSON.stringify(ref.path ?? []);
      requireShape(!paths.has(key));
      paths.set(key, i);
      args.set(ref.argIndex, paths);
      active.set(ref.claimId, args);
      missing++;
    }
  }
  let left = 4096;
  function encode(value: JsonValue, changes?: Map<string, Term>, path: ArgumentPath = [], depth = 0): Term {
    limit(--left >= 0 && depth <= 384 && path.length <= 96);
    const replacement = changes?.get(JSON.stringify(path));
    if (replacement) { missing--; return replacement; }
    if (value === null || typeof value !== 'object') return scalar(value);
    if (Array.isArray(value)) {
      limit(value.length <= 256);
      return ['vArray', list(value.map((v, i) => encode(v, changes, [...path, i], depth + 2 + i)))];
    }
    const entries = Object.entries(value);
    limit(entries.length <= 256);
    return ['vObject', entries.reduceRight<Term>((tail, [key, v], i) =>
      ['pairCons', text(key), encode(v, changes, [...path, key], depth + 2 + i), tail], ['pairNil'])];
  }

  const results = ctx.req.claims.reduceRight<Term>((tail, claim) => {
    const args = active.get(claim.id);
    const result = (term: Term): Term => ['resultCons', text(claim.id), term, tail];
    if (!args) {
      requireShape(Object.hasOwn(ctx.actualResults, claim.id));
      return result(['fixed', encode(ctx.actualResults[claim.id])]);
    }
    const model = ctx.specs.get(claim.modelId);
    requireShape(model && model.params.length === claim.args.length);
    const bound = used.get(model.id) ?? proofSlot(model, ctx.upstreamCommit, index);
    used.set(model.id, bound);
    const inputs = claim.args.map((arg, position) => {
      const paths = args.get(position);
      if (!paths) return encode(arg);
      const changes = new Map<string, Term>();
      for (const field of argumentFields(model.params[position], arg)) {
        if (field.optionalPayload) continue;
        const key = JSON.stringify(field.path);
        const id = paths.get(key);
        if (id === undefined) continue;
        requireShape(!changes.has(key));
        const ratio = claim.scales?.[position];
        const current = variables[id].current;
        const knownNat = ratio && field.spec.kind === 'option-int' && field.spec.typeLabel === 'Option Nat';
        const entry = binding(knownNat ? { ...field.spec, kind: 'int', typeLabel: 'Nat' } : field.spec, id, field.value);
        const previous = bindings.get(id);
        requireShape(!previous || JSON.stringify(previous) === JSON.stringify(entry));
        bindings.set(id, entry);
        if (ratio && ratio.from !== ratio.to) {
          requireShape(entry.term[0] === 'vNat' || entry.term[0] === 'vInt');
          const term = referenceTerm(id, entry.domain, current, field.value, ratio, index);
          changes.set(key, [entry.term[0], term]);
        } else {
          requireShape(field.value === current);
          changes.set(key, entry.term);
        }
      }
      return encode(arg, changes);
    });
    return result(['runBridge', ['runner', bound.slot], list(inputs)]);
  }, ['resultNil']);
  requireShape(missing === 0 && bindings.size === variables.length);
  const goal: Goal = {
    kind: 'all', mode: modes['strict-equivalence'], domains: variables.map((_, i) => bindings.get(i)!.domain),
    draft: literal(ctx.computedConclusion), target: ['bundle', encode(ctx.req.logic), results],
  };
  limit(new TextEncoder().encode(JSON.stringify(goal)).length <= 256 * 1024);
  return { goal, models: [...used.values()] };
}
