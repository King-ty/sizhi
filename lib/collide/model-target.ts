import type { ModelSpec, ModelSummary, ParamSpec } from '../bridge/types.ts';
import { canonicalJson } from '../selfcheck/sha256.ts';
import type { ModelInputMapping } from './mapping.ts';

export interface ModelTarget {
  modelId: string;
  upstreamCommit: string;
  lawId: string;
  lawTitle?: string;
  edition: string;
  article: string;
  paragraph: string;
  params: ParamSpec[];
  result: ModelSpec['result'];
  quote: string;
  conclusion: string;
  scopeNote?: string;
  externalFacts?: string;
  externalFactsArr?: string[];
  assumptions?: string[];
  sourceStatus?: ModelSpec['sourceStatus'];
  quoteVerbatim?: boolean;
  quoteSourceFile?: string;
  quoteFileSha256?: string;
  quoteLocation?: ModelSpec['quoteLocation'];
}

export function modelTarget(spec: ModelSpec, upstreamCommit: string): ModelTarget {
  const { id, lawId, lawTitle, edition, article, paragraph, params, result, quote, conclusion, scopeNote,
    externalFacts, externalFactsArr, assumptions, sourceStatus, quoteVerbatim, quoteSourceFile, quoteFileSha256, quoteLocation } = spec;
  return { modelId: id, upstreamCommit, lawId, lawTitle, edition, article, paragraph, params, result, quote, conclusion,
    scopeNote, externalFacts, externalFactsArr, assumptions, sourceStatus, quoteVerbatim, quoteSourceFile, quoteFileSha256, quoteLocation };
}

export function validTarget(raw: unknown): raw is ModelTarget {
  if (!raw || typeof raw !== 'object') return false;
  const t = raw as ModelTarget;
  return [t.modelId, t.lawId, t.edition, t.article, t.upstreamCommit, t.quote, t.conclusion].every(s => typeof s === 'string')
    && (t.lawTitle === undefined || typeof t.lawTitle === 'string')
    && Array.isArray(t.params) && t.params.every((p, i) => p && p.index === i && typeof p.name === 'string'
      && typeof p.kind === 'string' && typeof p.typeLabel === 'string')
    && !!t.result && typeof t.result.kind === 'string';
}

const fields = {
  modelId: '模型 ID', upstreamCommit: '上游版本', lawId: '法源 ID', lawTitle: '法律名称', edition: '版次',
  article: '条号', paragraph: '款项', params: '参数签名、顺序或单位', result: '返回结构',
  quote: '模型文字', conclusion: '结论说明', scopeNote: '适用范围', externalFacts: '外部事实',
  externalFactsArr: '外部事实清单', assumptions: '前提假设', sourceStatus: '核验状态',
  quoteVerbatim: '引文标记', quoteSourceFile: '命中文件', quoteFileSha256: '文件摘要', quoteLocation: '实际出处',
} satisfies Record<keyof ModelTarget, string>;

export function targetDifferences(saved: ModelTarget | undefined, next: ModelTarget) {
  const keys = Object.keys(fields) as (keyof ModelTarget)[];
  return keys.filter(k => !saved || canonicalJson(saved[k] ?? null) !== canonicalJson(next[k] ?? null))
    .map(key => ({ key, label: fields[key], before: saved?.[key], after: next[key] }));
}

export function targetIssue(saved: ModelTarget | undefined, next: ModelTarget, mapping: ModelInputMapping | null): string | null {
  if (!next.upstreamCommit || next.upstreamCommit === 'unknown') return '当前模型版本无法核对。';
  if (!saved) return '旧稿没有完整的目标记录，无法比较原版次、参数、单位、返回结构和模型说明。';
  if (!mapping || mapping.modelId !== next.modelId) return '映射中的目标 ID 与当前选择不同。';
  const changes = targetDifferences(saved, next);
  return changes.length ? `目标已变化，请核对${changes.map(c => c.label).join('、')}。` : null;
}

function sameLaw(saved: ModelTarget, candidate: Pick<ModelSummary, 'lawId' | 'lawTitle'>) {
  return (!!saved.lawId && saved.lawId === candidate.lawId) || (!!saved.lawTitle && saved.lawTitle === candidate.lawTitle);
}

/** Ranking only. A match never authorizes a migration. */
export function targetCandidates(saved: ModelTarget | undefined, id: string, catalog: readonly ModelSummary[], search: string) {
  const term = search.trim().toLocaleLowerCase();
  const ranked: { model: ModelSummary; weight: number }[] = [];
  for (const model of catalog) {
    if (!model.supported) continue;
    const law = saved && sameLaw(saved, model);
    if (term ? ![model.id, model.lawId, model.lawTitle, model.article].some(v => v?.toLocaleLowerCase().includes(term))
      : !law && model.id !== id) continue;
    const weight = (model.id === id ? 128 : 0) + (law ? 64 : 0) + (saved?.article === model.article ? 32 : 0)
      + (saved?.edition === model.edition ? 16 : 0) + (saved?.params.length === model.paramCount ? 8 : 0);
    ranked.push({ model, weight });
  }
  return ranked.sort((a, b) => b.weight - a.weight || a.model.id.localeCompare(b.model.id)).map(r => r.model);
}

export function parameterIdentity(p: ParamSpec) {
  if (p.nameStatus !== 'original' || !p.originalName || !p.originalType) return null;
  // The displayed name pN and its index are not part of a Lean binder's identity.
  return canonicalJson({ ...p, index: undefined, name: undefined });
}

/** Returns a proposal only. A user must explicitly create a new draft to use it. */
export function proposeMapping(
  saved: ModelTarget | undefined, next: ModelTarget, mapping: ModelInputMapping | null,
): ModelInputMapping {
  const proposed: ModelInputMapping = { modelId: next.modelId, bindings: [], resultExtract: { kind: 'unset' } };
  if (!saved || !mapping || saved.modelId !== mapping.modelId || !sameLaw(saved, next)
    || saved.edition !== next.edition || saved.article !== next.article || saved.paragraph !== next.paragraph) return proposed;
  for (const p of next.params) {
    const signature = parameterIdentity(p);
    if (!signature || next.params.filter(v => v.originalName === p.originalName).length !== 1) continue;
    const old = saved.params.filter(v => v.originalName === p.originalName);
    if (old.length !== 1 || parameterIdentity(old[0]) !== signature) continue;
    for (const b of mapping.bindings.filter(b => b.argIndex === old[0].index)) {
      proposed.bindings.push({ ...b, argIndex: p.index });
    }
  }
  if (canonicalJson(saved.result) === canonicalJson(next.result)) proposed.resultExtract = mapping.resultExtract;
  return proposed;
}
