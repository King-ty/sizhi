import type { ModelSpec } from '../bridge/types.ts';
import { sha256Hex } from '../selfcheck/sha256.ts';
import type { CorpusPackResolver } from '../verify/citation.ts';
import { sourceEdition } from '../verify/edition.ts';
import { describeReconstruction, provisionLabel, type PrimarySource } from '../verify/primary-source.ts';
import type { Reconstruction } from '../verify/types.ts';
import { resolvePrimary, sourceDescription } from '../verify/model-source.ts';

export type LockedReportArticle = {
  status: 'verified';
  lawKey: string;
  lawTitle: string;
  edition: string;
  article: string;
  file: string;
  fileSha256: string;
  text: string;
  textSha256: string;
  primarySource?: PrimarySource;
  paragraph?: string;
  reconstruction?: Reconstruction;
} | { status: 'unavailable'; reason: string };

export interface ReportSources {
  declaration: { lawTitle: string; edition: string; article: string; paragraph: string };
  lockedArticle: LockedReportArticle;
  modelNote: {
    kind: 'quotation' | 'description' | 'empty';
    textSha256?: string;
    status: string;
  };
}

export function reportSources(spec: ModelSpec, lockedArticle: LockedReportArticle): ReportSources {
  const kind = !spec.quote?.trim() ? 'empty' : spec.quoteVerbatim ? 'quotation' : 'description';
  const status = kind === 'empty' ? '模型没有提供引文或说明。'
    : kind === 'quotation' ? `构建时文字逐字命中。${sourceDescription(spec)}`
      : '模型提供的是说明，未标为逐字引文。';
  return {
    declaration: { lawTitle: spec.lawTitle || spec.lawId, edition: spec.edition, article: spec.article, paragraph: spec.paragraph },
    lockedArticle,
    modelNote: { kind, status, textSha256: kind === 'empty' ? undefined : sha256Hex(spec.quote) },
  };
}

/** Resolve the declared text independently. A hit in another edition is never a fallback. */
export async function resolveReportArticle(
  spec: ModelSpec, resolver: CorpusPackResolver, upstreamCommit: string,
): Promise<LockedReportArticle> {
  if (!upstreamCommit || upstreamCommit === 'unknown' || resolver.registry.upstreamCommit !== upstreamCommit) {
    return { status: 'unavailable', reason: '语料与模型的上游版本未能核对。' };
  }
  try {
    const { hit: found, info } = await resolvePrimary(spec, resolver);
    if (!found) return { status: 'unavailable', reason: info.label + '。' + info.next };
    const { law, file, section } = found;
    const text = file.text.slice(section.start, section.end);
    if (!text.trim() || sha256Hex(file.text) !== file.sha256) {
      return { status: 'unavailable', reason: '锁定文件为空或文件摘要核对失败。' };
    }
    return {
      status: 'verified', lawKey: law.key, lawTitle: law.canonicalTitle,
      edition: sourceEdition(law, file, section.article).canonical ?? spec.edition,
      article: section.article ?? '0',
      ...(found.kind !== 'article' ? { primarySource: info, paragraph: spec.paragraph } : {}),
      ...(file.reconstruction ? { reconstruction: file.reconstruction } : {}),
      file: file.file, fileSha256: file.sha256, text, textSha256: sha256Hex(text),
    };
  } catch {
    return { status: 'unavailable', reason: '语料分包未能读取或校验，请重新加载后再试。' };
  }
}

export function articleOrigin(article: LockedReportArticle): string {
  if (article.status === 'unavailable') return `原文不可得。${article.reason}`;
  const label = article.primarySource?.kind === 'attachment' ? '决议附文' + provisionLabel(article) : provisionLabel(article);
  const history = article.reconstruction ? '\n\n' + describeReconstruction(article.reconstruction) : '';
  return `已核实《${article.lawTitle}》${article.edition} ${label}。来源 ${article.file}${history}`;
}
