import type { ModelSpec } from '../bridge/types.ts';
import { normalizeLawName, parseArticleNumber, type CorpusPackResolver } from '../verify/citation.ts';
import { sourceEdition } from '../verify/edition.ts';
import { primarySource, type PrimarySource } from '../verify/primary-source.ts';
import { resolvePrimary, type LockedArticle } from '../verify/model-source.ts';
import { runQuoteChecks } from '../verify/quote-check.ts';
import { normWs } from '../verify/text.ts';
import type { CorpusFileEntry, QuoteReportItem } from '../verify/types.ts';
import { sha256Hex } from './sha256.ts';
import type { SelfCheckDeps, SelfCheckItem, SelfCheckRequest } from './types.ts';

/** Reuse exactly the same verified bytes for automatic and submitted sources within a request. */
function requestResolver(deps: SelfCheckDeps): CorpusPackResolver {
  const resolver = deps.corpusResolver;
  if (!resolver || !resolver.registry.laws.length
    || resolver.registry.upstreamCommit !== (deps.upstreamCommit || deps.corpus.upstreamCommit)) {
    throw new Error('语料登记表缺失或与模型版本不同');
  }
  const loads = new Map<string, Promise<CorpusFileEntry[]>>();
  return {
    ...resolver,
    loadPackFiles(pack) {
      let loading = loads.get(pack);
      if (!loading) {
        loading = resolver.loadPackFiles(pack).then(files => {
          const law = resolver.registry.laws.find(l => l.pack === pack);
          if (!law || files.length !== law.fileCount || !files.length || files.some(f =>
            !f.file || !f.text.trim() || sha256Hex(f.text) !== f.sha256)) throw new Error('锁定语料缺失或内容异常');
          return files;
        });
        loads.set(pack, loading);
      }
      return loading;
    },
  };
}

function primary(hit: LockedArticle, modelIds: string[]): SelfCheckItem {
  const { law, file, section } = hit;
  const { start, end, article } = section;
  const edition = sourceEdition(law, file, article);
  const text = file.text.slice(start, end);
  const source = primarySource(hit.kind ?? 'article');
  const label = hit.kind === 'attachment' ? '附文第 ' + article + ' 条'
    : article ? '第 ' + article + ' 条' : hit.kind === 'preamble' ? '序言' : '无条号原文';
  return {
    code: 'quote-verbatim', title: '自动核对模型主条', origin: 'automatic', modelIds,
    target: `《${law.canonicalTitle}》${label}`,
    actual: { text, status: 'pass', matchedFile: file.file, matchedSha256: file.sha256, matchedRange: { start, end },
      matchedLawId: law.lawIds[0] || law.key, matchedLawTitle: law.canonicalTitle,
      ...(article ? { matchedArticle: article } : {}),
      ...(hit.kind !== 'article' ? { primaryKind: source.kind } : {}),
      ...(file.reconstruction ? { reconstruction: file.reconstruction } : {}),
      matchedEdition: edition.canonical!, editionDates: edition.dates },
    expected: '唯一定位模型所声明的法律、版次与条号，且原文哈希一致',
    ok: true, reason: '已从锁定语料读取主条原文并核对文件摘要。' + (hit.kind !== 'article' ? source.next : ''),
    help: '无需重复提交该主条。',
  };
}

function covers(spec: ModelSpec, item: QuoteReportItem, resolver: CorpusPackResolver): boolean {
  if (item.status !== 'pass' || !item.matchedLawTitle || !item.matchedSha256 || !item.matchedRange) return false;
  if (spec.edition && !item.editionDates?.includes(spec.edition)) return false;
  if (!spec.edition) return false;
  const byId = resolver.registry.laws.filter(law => law.lawIds.includes(spec.lawId) || law.key === spec.lawId);
  if (byId.length && !byId.some(law => law.lawIds.includes(item.matchedLawId ?? '') || law.key === item.matchedLawId)) return false;
  if (!byId.length && !spec.lawTitle) return false;
  if (spec.lawTitle && normalizeLawName(spec.lawTitle) !== normalizeLawName(item.matchedLawTitle)) return false;
  const article = parseArticleNumber(spec.article);
  if (article) return article === item.matchedArticle;
  // Unnumbered instruments require the original text of this model in the same locked file.
  return (!spec.article || spec.article === '0') && !item.matchedArticle && !!normWs(spec.quote)
    && normWs(item.text).includes(normWs(spec.quote)) && (!spec.quoteFileSha256 || item.matchedSha256 === spec.quoteFileSha256);
}

export async function checkLegalSources(
  request: SelfCheckRequest, specs: ReadonlyMap<string, ModelSpec>, deps: SelfCheckDeps,
): Promise<SelfCheckItem[]> {
  const resolver = requestResolver(deps);
  const automatic = new Map<string, SelfCheckItem>();
  const unresolved = new Map<string, PrimarySource>();
  for (const [id, spec] of specs) {
    // A declaration without a number may have a different span for every
    // model. Reuse the checked pack bytes, not another model's location.
    const { hit, info } = await resolvePrimary(spec, resolver);
    if (!hit) { unresolved.set(id, info); continue; }
    const { section, file } = hit;
    if (spec.sourceStatus === 'verified' && (file.sha256 !== spec.quoteFileSha256 || file.file !== spec.quoteSourceFile ||
      !normWs(file.text.slice(section.start, section.end)).includes(normWs(spec.quote)))) {
      throw new Error('模型锁定引文与实际语料不符');
    }
    const sourceKey = JSON.stringify([hit.law.key, hit.kind, file.file, file.sha256, section.start, section.end]);
    const existing = automatic.get(sourceKey);
    if (existing) existing.modelIds!.push(id);
    else automatic.set(sourceKey, primary(hit, [id]));
  }

  const checks = [...automatic.values()];
  const { items } = await runQuoteChecks(request.quotes, { ...deps, corpusResolver: resolver });
  for (const [i, item] of items.entries()) {
    const q = request.quotes[i];
    const modelIds = [...specs.values()].filter(spec => {
      const gap = unresolved.get(spec.id);
      return (!gap || gap.kind === 'needs-quote') && covers(spec, item, resolver);
    }).map(spec => spec.id);
    for (const id of modelIds) unresolved.delete(id);
    const ok = item.status === 'pass';
    checks.push({
      code: 'quote-verbatim', origin: 'submitted', modelIds, quoteIndex: i,
      title: modelIds.length ? '提交的模型主条引文' : '提交的补充引文',
      target: q.citation || (q.lawTitle ? `《${q.lawTitle}》第${q.article || '?'}条` : `quotes[${i}]`),
      actual: { ...item }, expected: '逐字命中锁定语料且法律名称、条号与版次一致', ok,
      reason: !ok && item.expectedTextForTarget
        ? `${item.message}。目标条锁定原文「${item.expectedTextForTarget.trim().slice(0, 200)}」` : item.message,
      help: ok ? (modelIds.length ? '已核对提交的主条。' : '仅核对文字与所填出处，补充引文不能代替模型主条。') : item.message,
    });
  }
  for (const [id, info] of unresolved) {
    const spec = specs.get(id)!;
    const target = `《${spec.lawTitle || spec.lawId}》${spec.article === '0' ? '' : `第 ${spec.article} 条`}（${spec.edition || '版次未登记'}）`;
    checks.push({
      code: 'quote-verbatim', origin: 'required', modelIds: [id], title: '模型主条待补充', target,
      ok: false, actual: { primarySource: info }, expected: '与模型出处对应的锁定法条原文',
      reason: `${id} 的主条未能核对，${info.label}。`,
      help: info.next,
    });
  }
  return checks;
}
