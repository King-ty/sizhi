import type { ArticleTextRecord, CrossArticleHint } from './types.ts';
import { normalizeSearchText } from './normalize.ts';

type Group = { lawKeys: Set<string>; lawTitle: string; edition: string; byTerm: Set<string>[] };

/** This accumulator never supplies article hits, totals or evidence. In particular
 * a later direct hit suppresses *all* fallback hints, including on empty pages. */
export class CrossArticleCollector {
  private readonly groups = new Map<string, Group>();
  private readonly terms: string[];
  private direct = false;

  constructor(terms: string[]) { this.terms = terms; }

  add(row: ArticleTextRecord, text = normalizeSearchText(row.text), title = normalizeSearchText(row.lawTitle)) {
    if (this.direct || !row.article || row.source?.level === 'document') return;
    const matches = this.terms.map(t => text.includes(t) || title.includes(t));
    if (matches.every(Boolean)) { this.direct = true; this.groups.clear(); return; }
    if (!matches.some(Boolean) || !row.source?.lawKey) return;
    const { lawKey, lawId } = row.source;
    const key = JSON.stringify([lawId && row.edition ? ['id', lawId] : ['key', lawKey], row.edition, row.lawTitle]);
    let group = this.groups.get(key);
    if (!group) {
      group = { lawTitle: row.lawTitle, edition: row.edition, lawKeys: new Set(), byTerm: this.terms.map(() => new Set<string>()) };
      this.groups.set(key, group);
    }
    group.lawKeys.add(lawKey);
    const { byTerm } = group;
    matches.forEach((match, i) => { if (match) byTerm[i].add(row.article); });
  }

  finish(): CrossArticleHint[] {
    if (this.direct || this.terms.length < 2) return [];
    return [...this.groups.values()].filter(g => g.byTerm.every(set => set.size)
      && g.byTerm.some(set => set.size > 1 || !set.has(g.byTerm[0].values().next().value!))).slice(0, 10)
      .map(({ byTerm, lawKeys, ...group }) => ({ ...group, lawKeys: [...lawKeys], terms: byTerm.map((set, i) => ({
        term: this.terms[i], articles: [...set].slice(0, 20), total: set.size,
      })) }));
  }
}
