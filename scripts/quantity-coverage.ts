import { inputRuleMatches, type InputRule, type UnitSelection } from '../lib/bridge/quantity.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ParamFieldSpec, ParamSpec } from '../lib/bridge/types.ts';
import { unitLabels, type UnitTag } from '../lib/ir/units.ts';

type Source = {
  id: string; module: string; params: ParamSpec[]; lawId: string;
  article?: string; edition?: string; conclusion?: string; scopeNote?: string;
  quote?: string; assumptions?: string[]; externalFacts?: string;
};

type Review = { key: string; signature: string; unit: UnitTag; basis: string; condition?: string; selection?: UnitSelection; inputRule?: InputRule };
export type UnitRegistry = { reviewedAt: string; entries: Review[] };
type Slot = {
  key: string; signature: string; modelId: string; module: string; index: number; path: string;
  originalName?: string; originalType?: string; field: ParamFieldSpec; declaration?: string; siblings?: ParamFieldSpec[];
};

function fingerprint(m: Source): string {
  // Deliberately exclude derived units and samples: adopting an upstream unit
  // must not itself invalidate an otherwise identical local review.
  const derived = new Set(['unit', 'unitSource', 'unitStatus', 'sampleFields', 'sampleDomain', 'returnsByKey']);
  const text = JSON.stringify([
    m.id, m.module, m.lawId, m.edition, m.article, m.quote, m.conclusion, m.scopeNote,
    m.assumptions, m.externalFacts, m.params,
  ], (key, value) => {
    if (derived.has(key)) return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]]));
  });
  return createHash('sha256').update(text).digest('hex');
}

const part = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

export function* numericSlots(m: Source): Generator<Slot> {
  let signature: string | undefined;
  function* visit(p: ParamFieldSpec, index: number, path: string, declaration?: string, siblings?: ParamFieldSpec[]): Generator<Slot> {
    const owner = p.leanDeclaration ?? declaration;
    if (p.kind === 'int' || p.kind === 'option-int' || p.kind === 'fin') {
      const root = m.params[index];
      signature ??= fingerprint(m);
      yield { key: m.id + '/' + index + path, modelId: m.id, module: m.module, index, path,
        signature, originalName: root.originalName, originalType: root.originalType, field: p, declaration: owner, siblings };
      return;
    }
    const child = (f: ParamFieldSpec, suffix: string, group?: ParamFieldSpec[]) => visit(f, index, path + '/' + suffix, owner, group);
    if (p.kind === 'option' && p.item) yield* child(p.item, 'some', siblings);
    if (p.kind === 'list' && p.element) yield* child(p.element, 'element');
    if (p.kind === 'struct') for (const f of p.fields ?? []) yield* child(f, 'field/' + part(f.name), p.fields);
    if (p.kind === 'tuple') for (const [i, f] of (p.items ?? []).entries()) yield* child(f, 'position/' + i);
    if (p.kind === 'adt') for (const variant of p.cases ?? []) {
      for (const f of variant.fields) yield* child(f, 'case/' + part(variant.tag) + '/' + part(f.name), variant.fields);
    }
    if (p.kind === 'sum') {
      if (p.left) yield* child(p.left, 'inl');
      if (p.right) yield* child(p.right, 'inr');
    }
    if (p.kind === 'fn-expr') {
      for (const [i, arg] of (p.args ?? []).entries()) yield* child(arg, 'input/' + i);
      if (p.ret) yield* child(p.ret, 'result');
    }
    if (p.kind === 'fun-table' && p.ret) {
      const table: Record<string, ParamFieldSpec> = Object.create(null);
      for (const key of p.domainKeys ?? []) {
        const keyed = p.returnsByKey;
        const ret = structuredClone(keyed && Object.hasOwn(keyed, key) ? keyed[key] : p.ret);
        for (const slot of child(ret, 'key/' + part(key))) {
          table[key] = ret;
          yield slot;
        }
      }
      if (Object.values(table).length) p.returnsByKey = table;
    }
  }
  for (const [index, p] of m.params.entries()) yield* visit(p, index, '');
}

const conditional = new Set<UnitTag>(['measureThreshold', 'scaleThreshold', 'personOrBallot', 'rewardBasis']);

function valid(review: { unit?: UnitTag; basis?: string; condition?: string; selection?: UnitSelection; inputRule?: InputRule },
  params: ParamSpec[], siblings?: ParamFieldSpec[]) {
  if (!review.unit || !Object.hasOwn(unitLabels, review.unit) || !review.basis?.trim()) return false;
  if (review.inputRule !== undefined && (!inputRuleMatches(review.inputRule, review.unit) || review.selection)) return false;
  if (!review.selection) return !conditional.has(review.unit);
  const { from, units } = review.selection;
  if (!review.condition?.trim() || !units || Array.isArray(units) || typeof units !== 'object') return false;
  const selector = typeof from === 'number' && Number.isSafeInteger(from) ? params[from]
    : typeof from === 'string' ? siblings?.find(f => f.name === from) : undefined;
  const values = selector?.kind === 'bool' ? ['true', 'false'] : selector?.kind === 'enum' ? selector.values : undefined;
  return !!values?.length && values.length === Object.keys(units).length && values.every(value =>
    Object.hasOwn(units, value) && Object.hasOwn(unitLabels, units[value]) && !conditional.has(units[value]));
}

function sameSelection(a?: UnitSelection, b?: UnitSelection) {
  if (!a || !b) return a === b;
  return a.from === b.from && Object.keys(a.units).length === Object.keys(b.units).length
    && Object.entries(a.units).every(([key, unit]) => b.units[key] === unit);
}

/** Apply annotations only to exact versioned positions. A direct upstream
 * declaration is authoritative. Conflicts never silently inherit a local unit. */
export function applyUnitRegistry(models: Source[], registry: UnitRegistry, upstreamCommit: string, mode: 'build' | 'catalog' = 'build') {
  const pending = new Map<string, Review>();
  const duplicate = new Set<string>();
  for (const row of registry.entries) {
    if (pending.has(row.key)) duplicate.add(row.key);
    pending.set(row.key, row);
  }
  const seen = new Set<string>();
  const redundant: string[] = [];
  const outdated: string[] = [];
  const slots = [];
  let upstream = 0, local = 0;
  for (const model of models) for (const slot of numericSlots(model)) {
    const { key, signature, field, siblings, ...position } = slot;
    if (seen.has(key)) throw new Error('数值位置重复 ' + key);
    seen.add(key);
    const row = pending.get(key);
    pending.delete(key);
    const stored = { unit: field.unit, source: field.unitSource, status: field.unitStatus };
    const authored = field.unitSource?.source === 'upstream' ? { ...field.unitSource, unit: field.unit } : undefined;
    delete field.unit;
    delete field.unitStatus;
    delete field.unitSource;
    if (duplicate.has(key) || (authored && !valid(authored, model.params, siblings))) {
      field.unitStatus = 'conflict';
    } else if (row && (row.signature !== signature || !valid(row, model.params, siblings))) {
      field.unitStatus = 'stale';
    } else if (authored) {
      if (row && (authored.unit !== row.unit || authored.condition !== row.condition || authored.inputRule !== row.inputRule || !sameSelection(authored.selection, row.selection))) field.unitStatus = 'conflict';
      else {
        if (row) redundant.push(key);
        const { unit, ...source } = authored;
        field.unit = unit;
        field.unitSource = source;
        upstream++;
      }
    } else if (row) {
      field.unit = row.unit;
      field.unitSource = { source: 'sizhi', basis: row.basis, ...(row.condition ? { condition: row.condition } : {}),
        ...(row.selection ? { selection: row.selection } : {}), ...(row.inputRule ? { inputRule: row.inputRule } : {}) };
      local++;
    } else field.unitStatus = 'missing';
    if (mode === 'catalog' && !isDeepStrictEqual(stored, { unit: field.unit, source: field.unitSource, status: field.unitStatus })) {
      outdated.push(key);
    }
    if (field.kind === 'option-int' && field.item) {
      for (const k of ['unit', 'unitSource', 'unitStatus'] as const) delete field.item[k];
      if (field.unitStatus) field.item.unitStatus = field.unitStatus;
      else { field.item.unit = field.unit; field.item.unitSource = field.unitSource; }
    }
    slots.push({ ...position, key, signature, type: field.typeLabel, name: field.name,
      status: field.unitStatus ?? field.unitSource?.source, unit: field.unit,
      inputRule: field.unitSource?.inputRule, basis: field.unitSource?.basis, condition: field.unitSource?.condition, selection: field.unitSource?.selection });
  }
  const clocks = new Set(slots.filter(s => s.inputRule === 'filingClock').map(s => s.key));
  for (const key of clocks) {
    const pair = key.slice(0, -1) + (key.endsWith('0') ? '1' : '0');
    if (!/\/position\/[01]$/.test(key) || !clocks.has(pair)) throw new Error('缺少成对的提交与截止时刻 ' + key);
  }
  const obsolete = [...pending.keys()].sort();
  const total = seen.size;
  const unresolved = total - local - upstream;
  const complete = total > 0 && registry.reviewedAt === upstreamCommit
    && !unresolved && !outdated.length && !obsolete.length && !redundant.length && !duplicate.size;
  return { upstreamCommit, reviewedAt: registry.reviewedAt, complete, total, local, upstream, unresolved,
    duplicate: [...duplicate].sort(), redundant, obsolete, outdated, slots };
}
