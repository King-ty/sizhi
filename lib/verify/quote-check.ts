import type { ModelBridge } from '../bridge/types.ts';
import {
  articleMatchesFile,
  extractArticleTextByLabel,
  findQuotedArticleInText,
  parseArticleNumber,
  parseCitationText,
  resolveLawInRegistry,
  type CorpusLawEntry,
} from './citation.ts';
import { normWs } from './text.ts';
import type { CorpusBundle, QuoteInput, QuoteReportItem } from './types.ts';

function targetTextHint(f: import('./types.ts').CorpusFileEntry | undefined): string {
  return f ? f.text.trim() : '';
}

export interface QuoteCheckDeps {
  bridge: ModelBridge;
  corpus: CorpusBundle;
  corpusResolver?: import('./citation.ts').CorpusPackResolver;
}

export async function runQuoteChecks(
  quotes: readonly QuoteInput[],
  deps: QuoteCheckDeps,
): Promise<{ items: QuoteReportItem[]; feedback: string[]; passCount: number; failCount: number }> {
  const items: QuoteReportItem[] = [];
  const feedback: string[] = [];
  let passCount = 0;
  let failCount = 0;

  const pushPass = (item: QuoteReportItem) => { items.push(item); passCount += 1; };
  const pushFail = (item: QuoteReportItem, fb: string) => { items.push(item); failCount += 1; feedback.push(fb); };

  for (const q of quotes) {
    const nq = normWs(q.text);
    const citationParsed = q.citation ? parseCitationText(q.citation) : undefined;
    const article = q.article !== undefined ? parseArticleNumber(q.article) : citationParsed?.article;

    if (deps.corpusResolver) {
      const reg = deps.corpusResolver.registry;
      const hasLawSelector = Boolean(q.lawId || q.lawTitle || citationParsed?.lawTitle);

      if (hasLawSelector) {
        const resolved = resolveLawInRegistry(reg, { lawId: q.lawId, lawTitle: q.lawTitle, citation: q.citation });
        if (resolved.status === 'not-found') {
          pushFail({
            text: q.text,
            status: 'fail',
            reason: 'law-not-in-corpus',
            message: `在注册表 ${reg.laws.length} 部法律/规范语料中找不到指定的法律（lawId=${q.lawId || '-'}，lawTitle=${q.lawTitle || citationParsed?.lawTitle || '-'}）`,
          }, `未找到法律名称「${q.lawTitle || citationParsed?.lawTitle || q.lawId}」对应的锁定语料。请用完整正式法律名（如《中华人民共和国劳动合同法》）或先确认该法是否在上游语料中。`);
          continue;
        }
        if (resolved.status === 'ambiguous') {
          const candNames = [...new Set(resolved.candidates.map((c: CorpusLawEntry) => c.canonicalTitle))];
          pushFail({
            text: q.text,
            status: 'fail',
            reason: 'ambiguous-law-name',
            candidates: candNames,
            message: `法律简称有歧义，对应多部不同法律：${candNames.join('、')}`,
          }, `法律简称「${q.lawTitle || citationParsed?.lawTitle}」不唯一，请明确写完整正式法名之一：${candNames.join(' / ')}。`);
          continue;
        }

        const laws = resolved.laws;
        const packPaths = [...new Set(laws.map((l) => l.pack))];
        const fileMap = new Map<string, import('./types.ts').CorpusFileEntry>();
        for (const p of packPaths) {
          const files = await deps.corpusResolver.loadPackFiles(p);
          for (const f of files) if (!fileMap.has(f.file)) fileMap.set(f.file, f);
        }
        const allLawFiles = [...fileMap.values()];
        const lawTitle = laws[0].canonicalTitle;
        const lawEdition = laws.find((l) => l.edition)?.edition || laws.find((l) => l.effective)?.effective;

        const normArt = article !== undefined ? parseArticleNumber(article) : undefined;
        const candidatesInLaw = nq.length > 0 ? allLawFiles.filter((f) => normWs(f.text).includes(nq)) : [];
        const hasStrictLabel = (f: import('./types.ts').CorpusFileEntry) =>
          f.article !== undefined || /第0*\d+条/.test(f.file);

        let hit: import('./types.ts').CorpusFileEntry | undefined;
        let hitLocatedArticle: string | undefined;
        if (normArt !== undefined) {
          hit = candidatesInLaw.find((f) => {
            if (hasStrictLabel(f)) return articleMatchesFile(normArt, f);
            const la = findQuotedArticleInText(f.text, q.text);
            return la === normArt;
          });
          if (hit) hitLocatedArticle = hit.article || findQuotedArticleInText(hit.text, q.text);
        } else {
          hit = candidatesInLaw[0];
          if (hit && hasStrictLabel(hit)) hitLocatedArticle = hit.article;
          else if (hit) hitLocatedArticle = findQuotedArticleInText(hit.text, q.text);
        }

        if (hit) {
          if (q.edition && lawEdition && q.edition !== lawEdition) {
            pushFail({
              text: q.text,
              status: 'fail',
              reason: 'edition-mismatch',
              matchedFile: hit.file,
              matchedLawTitle: lawTitle,
              matchedArticle: hitLocatedArticle,
              matchedEdition: lawEdition,
              message: `声明版次 ${q.edition} 与锁定语料版次 ${lawEdition} 不一致`,
            }, `版次不符：你声明版次 ${q.edition}，语料中《${lawTitle}》当前锁定版次为 ${lawEdition}（文件 ${hit.file}）。`);
            continue;
          }
          pushPass({
            text: q.text,
            status: 'pass',
            matchedFile: hit.file,
            matchedLawId: laws.flatMap((l) => l.lawIds)[0],
            matchedLawTitle: lawTitle,
            matchedArticle: hitLocatedArticle,
            matchedEdition: lawEdition,
            message: `逐字命中《${lawTitle}》${hitLocatedArticle ? `第${hitLocatedArticle}条` : ''}语料 ${hit.file}`,
          });
          continue;
        }

        // Quote text exists in this law's corpus, but in another article than cited.
        const wrongArtHit = candidatesInLaw[0];
        if (wrongArtHit && normArt !== undefined) {
          const actualArt = (hasStrictLabel(wrongArtHit) ? wrongArtHit.article : undefined)
            || findQuotedArticleInText(wrongArtHit.text, q.text);
          pushFail({
            text: q.text,
            status: 'fail',
            reason: 'article-mismatch',
            matchedFile: wrongArtHit.file,
            matchedLawTitle: lawTitle,
            matchedArticle: actualArt,
            message: `引文实际出自《${lawTitle}》第 ${actualArt || '?'} 条（${wrongArtHit.file}），而非标注的第 ${normArt} 条`,
          }, `引文条号张冠李戴：这段原文实际出自《${lawTitle}》第 ${actualArt || '?'} 条，不是你标注的第 ${normArt} 条。`);
          continue;
        }

        const targetArticleFile = normArt !== undefined
          ? allLawFiles.find((f) => hasStrictLabel(f) && articleMatchesFile(normArt, f))
          : undefined;
        const targetText = targetArticleFile
          ? targetArticleFile.text
          : extractArticleTextByLabel(allLawFiles[0]?.text || '', normArt);
        pushFail({
          text: q.text,
          status: 'fail',
          reason: 'not-found-in-law',
          matchedLawTitle: lawTitle,
          expectedTextForTarget: targetText,
          message: `在《${lawTitle}》${article !== undefined ? `第 ${article} 条` : ''}锁定语料中未逐字命中该引文`,
        }, `引文在《${lawTitle}》${article !== undefined ? `第 ${article} 条` : ''}中未逐字命中。` + (targetText ? `该条锁定原文为：「${targetText.trim()}」。请按原文修正，或将你的表述标明为转述而非原文引用。` : '请核对原文，不要凭记忆引用。'));
        continue;
      }

      // No law specified: fast path over default anchor bundle, then optional full-library deep search (Node).
      const fastHit = nq.length > 0 ? deps.corpus.files.find((f) => normWs(f.text).includes(nq)) : undefined;
      if (fastHit) {
        pushPass({
          text: q.text,
          status: 'pass',
          matchedFile: fastHit.file,
          matchedLawId: fastHit.lawId,
          matchedArticle: fastHit.article,
          message: `逐字命中锁定语料 ${fastHit.file}（SHA-256 ${fastHit.sha256.slice(0, 12)}…）`,
        });
        continue;
      }
      if (deps.corpusResolver.searchAllPacks && nq.length > 0) {
        const allFiles = await deps.corpusResolver.searchAllPacks();
        const deepHit = allFiles.find((f) => normWs(f.text).includes(nq));
        if (deepHit) {
          const pBase = deps.corpusResolver.registry.laws.find((l) => l.pack.split('/').pop()?.replace(/\.json$/, '') && deepHit.file.startsWith('corpus/national/' + l.key + '/'));
          pushPass({
            text: q.text,
            status: 'pass',
            matchedFile: deepHit.file,
            matchedLawId: deepHit.lawId || pBase?.lawIds[0],
            matchedLawTitle: pBase?.canonicalTitle,
            matchedArticle: deepHit.article,
            message: `全库语料检索逐字命中 ${deepHit.file}`,
          });
          continue;
        }
        pushFail({
          text: q.text,
          status: 'fail',
          reason: 'not-found-in-locked-corpus',
          message: `已对本地全量语料包（${reg.laws.length} 部法律/规范实体）做去空白逐字检索，均未命中`,
        }, `该段文字未在本地全量语料中逐字命中：「${q.text.slice(0, 50)}」。请勿凭记忆当作原文引用；若它是你自己的概括，请去掉引号并说明是转述。`);
        continue;
      }

      pushFail({
        text: q.text,
        status: 'fail',
        reason: 'not-found-in-locked-corpus',
        message: `未在默认快查语料（${deps.corpus.files.length} 个文件）中命中；当前环境未开启全库深度检索`,
      }, `引文未在默认快查语料命中。浏览器端请在请求中带上 lawTitle 或 citation（如「《中华人民共和国劳动合同法》第十条」），即可按需加载该法律全部分条逐字核对。`);
      continue;
    }

    // Legacy fallback when no corpusResolver provided (uses corpus.files only, still enforces law/article/edition).
    const hit = nq.length > 0 ? deps.corpus.files.find((f) => normWs(f.text).includes(nq)) : undefined;
    if (!hit) {
      const targetFile = q.lawId
        ? deps.corpus.files.find((f) => f.lawId === q.lawId && parseArticleNumber(f.article) === article)
        : undefined;
      const item: QuoteReportItem = {
        text: q.text,
        status: 'fail',
        reason: 'not-found-in-locked-corpus',
        expectedTextForTarget: targetFile?.text,
        message: `引文未在 ${deps.corpus.files.length} 个锁定语料文件中逐字命中`,
      };
      pushFail(item, `法条引文未逐字命中锁定语料：「${q.text.slice(0, 50)}」。` + (targetTextHint(targetFile) ? `对应条文锁定原文为：「${targetTextHint(targetFile)}」` : '请核对原文。'));
      continue;
    }
    if (q.lawId && hit.lawId && q.lawId !== hit.lawId) {
      pushFail({ text: q.text, status: 'fail', reason: 'law-mismatch', matchedFile: hit.file, matchedLawId: hit.lawId, matchedArticle: hit.article, message: '法律编号与命中文件不符' }, `引文法律编号不符：原文来自 ${hit.file}。`);
      continue;
    }
    if (article !== undefined && hit.article !== undefined && parseArticleNumber(hit.article) !== article) {
      pushFail({ text: q.text, status: 'fail', reason: 'article-mismatch', matchedFile: hit.file, matchedLawId: hit.lawId, matchedArticle: hit.article, message: `引文命中第 ${hit.article} 条，非第 ${article} 条` }, `引文条号错误：实际出自第 ${hit.article} 条（${hit.file}）。`);
      continue;
    }
    if (q.edition) {
      let mismatch = false;
      try {
        const list = await deps.bridge.listModels();
        for (const s of list) {
          const spec = await deps.bridge.getModelSpec(s.id);
          if (spec.quoteSourceFile === hit.file && spec.edition && spec.edition !== q.edition) {
            mismatch = true;
            pushFail({ text: q.text, status: 'fail', reason: 'edition-mismatch', matchedFile: hit.file, matchedArticle: hit.article, message: `声明版次 ${q.edition} 与模型版次 ${spec.edition} 不一致` }, `版次不符：声明 ${q.edition}，锁定版次为 ${spec.edition}。`);
            break;
          }
        }
      } catch { /* best-effort */ }
      if (mismatch) continue;
    }
    pushPass({
      text: q.text,
      status: 'pass',
      matchedFile: hit.file,
      matchedLawId: hit.lawId,
      matchedArticle: hit.article,
      message: `逐字命中锁定语料 ${hit.file}（SHA-256 ${hit.sha256.slice(0, 12)}…）`,
    });
  }

  return { items, feedback, passCount, failCount };
}
