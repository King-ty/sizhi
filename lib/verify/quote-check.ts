import type { ModelBridge } from '../bridge/types.ts';
import {
  articleSections, locateQuote, normalizeLawName, parseArticleNumber, parseCitationText,
  parseParagraph, resolveLawInRegistry,
  type ArticleSection, type CorpusLawEntry, type CorpusPackResolver, type CorpusRegistry,
} from './citation.ts';
import { sourceEdition } from './edition.ts';
import { normWs } from './text.ts';
import type { CorpusBundle, CorpusFileEntry, QuoteFailReason, QuoteInput, QuoteReportItem } from './types.ts';

export interface QuoteCheckDeps {
  bridge: ModelBridge;
  corpus: CorpusBundle;
  corpusResolver?: CorpusPackResolver;
}

type Location = {
  law: CorpusLawEntry; file: CorpusFileEntry; section: ArticleSection;
  start: number; end: number; paragraph?: string;
};
type Selector = { field: string; supplied: string; laws: CorpusLawEntry[] };
type Conflict = NonNullable<QuoteReportItem['conflicts']>[number];

const modelNames = new WeakMap<ModelBridge, Promise<Map<string, Set<string>>>>();

/** Some document packs use a registry key and carry no model ID. Only accept exact, unambiguous catalog metadata. */
export async function lawsForId(registry: CorpusRegistry, bridge: ModelBridge, lawId: string): Promise<CorpusLawEntry[]> {
  const direct = resolveLawInRegistry(registry, { lawId });
  if (direct.status === 'matched') return direct.laws;
  let pending = modelNames.get(bridge);
  if (!pending) {
    pending = bridge.listModels({ includeUnsupported: true }).then(models => {
      const byId = new Map<string, Set<string>>();
      for (const m of models) {
        if (!m.lawTitle || !m.lawId) continue;
        const titles = byId.get(m.lawId) ?? new Set<string>();
        titles.add(normalizeLawName(m.lawTitle));
        byId.set(m.lawId, titles);
      }
      return byId;
    });
    modelNames.set(bridge, pending);
    pending.catch(() => { if (modelNames.get(bridge) === pending) modelNames.delete(bridge); });
  }
  const names = (await pending).get(lawId);
  if (names?.size !== 1) return [];
  return registry.laws.filter(law => !law.lawIds.length && names.has(normalizeLawName(law.canonicalTitle)));
}

function fail(q: QuoteInput, reason: QuoteFailReason, message: string, extra?: Partial<QuoteReportItem>): QuoteReportItem {
  return { text: q.text, status: 'fail', reason, message, ...extra };
}

function findLocations(
  law: CorpusLawEntry, files: CorpusFileEntry[], needle: string, paragraph?: string,
): Location[] {
  const hits: Location[] = [];
  for (const file of files) {
    if (!needle || !normWs(file.text).includes(needle)) continue;
    for (const section of articleSections(file.text, file)) {
      const span = (paragraph && locateQuote(file.text, section, needle, paragraph))
        || locateQuote(file.text, section, needle);
      if (span) hits.push({ law, file, section, ...span });
    }
  }
  return hits;
}

function locationInfo(hit: Location) {
  const { law, file, section, start, end } = hit;
  const edition = sourceEdition(law, file, section.article);
  return {
    matchedFile: file.file, matchedSha256: file.sha256, matchedRange: { start, end },
    matchedLawTitle: law.canonicalTitle, matchedLawId: law.lawIds[0] || file.lawId || law.key,
    matchedArticle: section.article, matchedParagraph: hit.paragraph,
    matchedEdition: edition.canonical, editionDates: edition.dates,
  };
}

function fields(q: QuoteInput) {
  const parsed = q.citation === undefined ? undefined : parseCitationText(q.citation);
  return { parsed, article: parseArticleNumber(q.article) ?? parsed?.article,
    paragraph: parseParagraph(q.paragraph) ?? parsed?.paragraph };
}

function compare(q: QuoteInput, selectors: Selector[], hit: Location): Conflict[] {
  const { parsed } = fields(q);
  const edition = sourceEdition(hit.law, hit.file, hit.section.article);
  const conflicts: Conflict[] = [];
  const check = (field: string, supplied: string | undefined, located: string | undefined, ok: boolean) => {
    if (supplied !== undefined && !ok) conflicts.push({ field, supplied, located: located ?? '未定位' });
  };
  for (const selector of selectors) {
    check(selector.field, selector.supplied, hit.law.canonicalTitle, selector.laws.includes(hit.law));
  }
  for (const [source, prefix] of [[q, ''], [parsed, 'citation.']] as const) {
    if (!source) continue;
    check(prefix + 'article', source.article, hit.section.article, parseArticleNumber(source.article) === hit.section.article);
    const paragraph = parseParagraph(source.paragraph);
    check(prefix + 'paragraph', source.paragraph, hit.paragraph, !!paragraph
      && !!locateQuote(hit.file.text, hit.section, normWs(q.text), paragraph));
    check(prefix + 'edition', source.edition, edition.canonical, edition.dates.includes(source.edition ?? ''));
  }
  return conflicts;
}

function mismatch(q: QuoteInput, hit: Location, conflicts: Conflict[]) {
  const field = conflicts[0].field;
  const reason = field.endsWith('article') ? 'article-mismatch' : field.endsWith('paragraph') ? 'paragraph-mismatch'
    : field.endsWith('edition') ? 'edition-mismatch' : 'law-mismatch';
  const detail = conflicts.map(c => `${c.field} 填写“${c.supplied}”，原文定位为“${c.located}”`).join('。');
  const target = `《${hit.law.canonicalTitle}》${hit.section.article ? `第 ${hit.section.article} 条` : ''}`;
  return fail(q, reason, `引文命中${target}，引用字段不一致。${detail}。请复核所引条款并修改对应字段。`,
    { ...locationInfo(hit), conflicts });
}

async function checkSelected(q: QuoteInput, resolver: CorpusPackResolver, bridge: ModelBridge): Promise<QuoteReportItem> {
  const { article, paragraph, parsed } = fields(q);
  const selectors: Selector[] = [];
  const reg = resolver.registry;
  if (q.lawId) selectors.push({ field: 'lawId', supplied: q.lawId, laws: await lawsForId(reg, bridge, q.lawId) });
  for (const [field, supplied] of [['lawTitle', q.lawTitle], ['citation.lawTitle', parsed?.lawTitle]] as const) {
    if (!supplied) continue;
    const r = resolveLawInRegistry(reg, { lawTitle: supplied });
    if (r.status === 'ambiguous') return fail(q, 'ambiguous-law-name', `${field} 对应多部法律，请提供完整法名。`,
      { candidates: r.candidates.map(l => l.canonicalTitle) });
    selectors.push({ field, supplied, laws: r.status === 'matched' ? r.laws : [] });
  }
  const laws = [...new Set(selectors.flatMap(s => s.laws))];
  if (!laws.length) return fail(q, 'law-not-in-corpus',
    `无法定位指定法律 ${selectors.map(s => `${s.field}=${s.supplied}`).join('，')}。请核对锁定语料中的正式法律名或 ID。`);

  const needle = normWs(q.text);
  const matches: { hit: Location; conflicts: Conflict[] }[] = [];
  let expectedTextForTarget: string | undefined;
  for (const law of laws) {
    const files = await resolver.loadPackFiles(law.pack);
    for (const hit of findLocations(law, files, needle, paragraph)) {
      matches.push({ hit, conflicts: compare(q, selectors, hit) });
    }
    if (article && !expectedTextForTarget && !matches.length) {
      for (const f of files) {
        const target = articleSections(f.text, f).find(s => s.article === article);
        if (target) {
          expectedTextForTarget = f.text.slice(target.start, target.end).trim().slice(0, 1500);
          break;
        }
      }
    }
  }
  matches.sort((a, b) => a.conflicts.length - b.conflicts.length);
  if (!matches.length) return fail(q, 'not-found-in-law',
    '未在指明法律的同一条文中逐字命中。请核对引文、条号与版次，跨条文字请分开提交。', { expectedTextForTarget });
  const { hit, conflicts } = matches[0];
  if (conflicts.length) return mismatch(q, hit, conflicts);
  const positions = new Set(matches.filter(m => !m.conflicts.length).map(({ hit: h }) =>
    JSON.stringify([h.law.key, h.law.edition, h.section.article, h.file.file])));
  if (positions.size > 1) return fail(q, 'invalid-citation', '同一文字命中多处。请补充版次、精确条号或更多连续原文。',
    { candidates: matches.filter(m => !m.conflicts.length).map(({ hit: h }) =>
      `${h.law.canonicalTitle} ${h.law.edition ?? ''} 第${h.section.article ?? '?'}条`) });
  const info = locationInfo(hit);
  return { text: q.text, status: 'pass', ...info,
    message: `逐字命中《${hit.law.canonicalTitle}》${info.matchedArticle ? `第 ${info.matchedArticle} 条` : ''}${paragraph ? `第 ${paragraph} 款` : ''}（${info.matchedEdition ?? '未登记版次'}，${info.matchedFile}）` };
}

async function checkOne(q: QuoteInput, deps: QuoteCheckDeps): Promise<QuoteReportItem> {
  const { parsed, article, paragraph } = fields(q);
  const needle = normWs(q.text);
  if (!needle || parsed?.ambiguous || [q.lawTitle, q.lawId, q.edition, q.citation].some(s => s !== undefined && !s.trim())
    || (q.article !== undefined && !parseArticleNumber(q.article)) || (q.paragraph !== undefined && !parseParagraph(q.paragraph))
    || (paragraph && !article)) {
    return fail(q, 'invalid-citation', '引文定位格式不明确。请分别提供完整法名、一个精确条号和适用的款号。');
  }
  const hasLaw = !!(q.lawId || q.lawTitle || parsed?.lawTitle);
  if (hasLaw && deps.corpusResolver) return checkSelected(q, deps.corpusResolver, deps.bridge);
  if (hasLaw || article || q.edition || parsed?.edition || paragraph) {
    // A legacy bundle may identify an article by lawId. It cannot certify unrecorded titles or dates.
    if (!deps.corpusResolver && q.lawId && !q.lawTitle && !parsed?.lawTitle && !q.edition && !parsed?.edition) {
      const law = { key: q.lawId, lawIds: [q.lawId], titles: [], canonicalTitle: q.lawId, pack: '', fileCount: 0 };
      const hits = findLocations(law, deps.corpus.files.filter(f => f.lawId === q.lawId), needle, paragraph);
      for (const hit of hits) if (!compare(q, [], hit).length) {
        return { text: q.text, status: 'pass', ...locationInfo(hit), message: `逐字命中 ${hit.file.file}` };
      }
    }
    return fail(q, 'law-not-in-corpus', '不能仅凭文字或条号核实出处。请提供法名或法源 ID，并确认已安装对应语料。');
  }
  const find = (files: CorpusFileEntry[]) => files.find(f => normWs(f.text).includes(needle));
  const fast = find(deps.corpus.files);
  const hit = fast ?? (deps.corpusResolver?.searchAllPacks && find(await deps.corpusResolver.searchAllPacks()));
  return hit
    ? { text: q.text, status: 'pass', matchedFile: hit.file, matchedSha256: hit.sha256, matchedLawId: hit.lawId,
      matchedArticle: articleSections(hit.text, hit).find(s => locateQuote(hit.text, s, needle))?.article,
      message: `逐字命中锁定语料 ${hit.file}，未指定法名与条号。` }
    : fail(q, 'not-found-in-locked-corpus', '锁定语料中没有逐字找到该引文。请核对原文或明确标为转述。');
}

export async function runQuoteChecks(quotes: readonly QuoteInput[], deps: QuoteCheckDeps) {
  const items: QuoteReportItem[] = [];
  for (const q of quotes) {
    const item = await checkOne(q, deps);
    const citation = q.citation && parseCitationText(q.citation);
    if (q.edition) item.suppliedEdition = q.edition;
    if (citation && citation.edition) item.citationEdition = citation.edition;
    items.push(item);
  }
  const feedback = items.filter(i => i.status === 'fail').map(i => i.message);
  return { items, feedback, passCount: items.length - feedback.length, failCount: feedback.length };
}
