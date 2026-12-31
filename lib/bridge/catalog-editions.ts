import type { ModelSummary } from './types.ts';

export function canonicalEdition(m: ModelSummary) {
  return m.editionLink?.canonical || m.edition;
}

export function acceptsEdition(m: ModelSummary, requested?: string) {
  return !requested || requested === 'all' || m.edition === requested || !!m.editionLink?.dates.includes(requested);
}

export function lawIdentity(m: ModelSummary) {
  return JSON.stringify([m.lawId, m.lawTitle ?? '']);
}

type Authority = { lawId: string; lawTitle?: string; date: string; edition: string; source: string };

export function editionAuthorities(models: readonly ModelSummary[]) {
  const active = new Map<string, Authority[]>();
  for (const m of models) {
    const evidence = m.editionLink?.current;
    if (!evidence || m.sourceStatus !== 'verified') continue;
    const key = lawIdentity(m);
    const entries = active.get(key) ?? [];
    if (!entries.some(e => e.date === evidence.asOf && e.edition === canonicalEdition(m))) {
      entries.push({ lawId: m.lawId, lawTitle: m.lawTitle, date: evidence.asOf, edition: canonicalEdition(m), source: evidence.source });
    }
    active.set(key, entries);
  }
  return active;
}

/** Prefer a current version only with a unique, explicit confirmation for this date.
 * Keep earlier hits accessible even if the selected edition has no matching model. */
export function selectEditions<T extends { model: ModelSummary; law: string }>(
  matches: T[], authorities: ReturnType<typeof editionAuthorities>, requested?: string, asOf?: string,
) {
  const versions = new Map<string, Set<string>>();
  for (const { law, model } of matches) {
    let dates = versions.get(law);
    if (!dates) { dates = new Set(); versions.set(law, dates); }
    dates.add(canonicalEdition(model));
  }
  const unresolved: string[] = [];
  const preferred = new Map<string, Authority>();
  for (const [key, dates] of versions) {
    const confirmed = authorities.get(key)?.filter(x => x.date === asOf) ?? [];
    if (confirmed.length === 1) preferred.set(key, confirmed[0]);
    else if (dates.size > 1) unresolved.push(key);
  }
  const selected = requested || !preferred.size ? matches :
    matches.filter(({ law, model }) => !preferred.has(law) || preferred.get(law)?.edition === canonicalEdition(model));
  const hidden = matches.length - selected.length;
  return {
    selected,
    editionPolicy: {
      mode: requested ? (requested === 'all' ? 'all' : 'specified')
        : preferred.size ? (unresolved.length ? 'mixed' : 'confirmed') : 'unconfirmed',
      hidden, unresolvedLaws: unresolved.length,
      ...(preferred.size ? { confirmed: [...preferred.values()] } : {}),
      ...(requested ? {} : { notice: [
        hidden ? `另有 ${hidden} 个其他版次候选，可指定 edition=all 查看。` : '',
        unresolved.length || !preferred.size ? '缺少可确认现行版的当日依据，未确认的法律保留各版候选。请结合案件时间核实。' : '',
      ].join('') }),
    },
  };
}
