import { parseCitationText } from './citation.ts';
import { verifyClaim, type VerifyDeps } from './engine.ts';
import { extractQuoteCandidates } from './quick.ts';
import { normWs } from './text.ts';
import type { QuoteInput, VerifyClaimRequest, VerifyReport } from './types.ts';

const CLAIM_KEYWORDS = /(应当|不得|可以|成立|违法|合法|超期|逾期|有效|无效|赔偿|补偿|处罚|罚款|拘留|承担|构成|适用|驳回|支持|胜诉|败诉|责任)/;

function findNearbyCitationLabel(fullText: string, quoteText: string): string | undefined {
  const idx = fullText.indexOf(quoteText.slice(0, Math.min(12, quoteText.length)));
  const searchRegion = idx >= 0 ? fullText.slice(Math.max(0, idx - 80), idx + 40) : fullText;
  const m = /《[^》]+》\s*第[0-9零〇一二三四五六七八九十百千万两]+条/.exec(searchRegion);
  return m ? m[0] : undefined;
}

export async function verifyAgentAnswer(answerText: string, deps: VerifyDeps): Promise<VerifyReport> {
  if (typeof answerText !== 'string' || !answerText.trim()) {
    throw new Error('answerText 必须是非空的自然语言回答文本');
  }

  const candidates = extractQuoteCandidates(answerText);
  const quotes: QuoteInput[] = candidates.map((text) => {
    const label = findNearbyCitationLabel(answerText, text);
    const parsed = label ? parseCitationText(label) : {};
    return {
      text,
      ...(parsed.lawTitle ? { lawTitle: parsed.lawTitle } : {}),
      ...(parsed.article ? { article: parsed.article } : {}),
    };
  });

  // If no quoted/cited spans were detected but the user gave a law-specific citation format, still check.
  const req: VerifyClaimRequest = {
    format: 'rule-sandbox-verify',
    ...(quotes.length > 0 ? { quotes } : { quotes: [] }),
    claims: [],
  };
  // validateVerifyRequest requires non-empty quotes or claims; handle empty candidates explicitly.
  let report: VerifyReport;
  if (quotes.length > 0) {
    report = await verifyClaim(req, deps);
  } else {
    report = {
      format: 'rule-sandbox-verification',
      version: 1,
      upstreamCommit: deps.upstreamCommit || deps.corpus.upstreamCommit || 'unknown',
      overall: 'partial',
      counts: { pass: 0, fail: 0, skipped: 1, partial: 0 },
      corpusScope: { lockedFileCount: deps.corpusResolver ? deps.corpusResolver.registry.laws.length : deps.corpus.files.length, upstreamCommit: deps.corpus.upstreamCommit || 'unknown' },
      temporalWarnings: [],
      quoteChecks: [],
      modelChecks: [],
      evidenceChecks: [],
      robustnessChecks: [],
      feedbackForAgent: ['未从这段回答中识别到可逐字核对的引号法条片段或带条号句子；请把引用的法条原文放在引号（“…”或「…」）内或写明条号后再核验。'],
      boundaryNotes: [
        '本核验只证明与已接入 Lean 模型及锁定语料的逻辑/文本一致性，不证明模型与法条现实语义完全等价。',
      ],
    };
  }

  // Estimate unverified legal-claim sentences: remove matched candidate quote spans, scan remaining sentences.
  let residual = answerText;
  for (const c of candidates) {
    residual = residual.split(c).join(' ');
    const trimmedC = c.replace(/^\s*第[一二三四五六七八九十百零\d]+条[^，。]{0,12}，?/, '');
    if (trimmedC.length >= 6) residual = residual.split(trimmedC).join(' ');
  }
  // Also remove bracket wrappers to avoid residual short empty wrappers.
  residual = residual.replace(/[“”「」《》]/g, ' ');
  const sentences = residual
    .split(/[。！？!?；;\n]+/)
    .map((s) => s.trim())
    .filter((s) => normWs(s).length >= 4 && CLAIM_KEYWORDS.test(s));

  const preview = sentences.slice(0, 8).map((s) => (s.length > 120 ? s.slice(0, 120) + '…' : s));
  const detected = report.quoteChecks.length;
  const verifiedQ = report.quoteChecks.filter((q) => q.status === 'pass').length;
  const failedQ = report.quoteChecks.filter((q) => q.status === 'fail').length;

  report.answerSummary = {
    sourceKind: 'answer-text',
    detectedQuoteCount: detected,
    verifiedQuoteCount: verifiedQ,
    failedQuoteCount: failedQ,
    estimatedUnverifiedClaimSentences: sentences.length,
    unverifiedClaimSentencesPreview: preview,
  };

  // Anti-gaming cap: answer-level verification can NEVER report overall='verified' while there are
  // unverified legal-claim sentences (or no detected quotes at all).
  if (report.overall === 'verified' && (sentences.length > 0 || detected === 0)) {
    report.overall = 'partial';
    report.feedbackForAgent.unshift(
      `回答级核验封顶为 partial：引文核验之外，文中还有约 ${sentences.length} 句疑似法律结论/要件主张未纳入结构化模型真值核验（如「${preview[0] || ''}」）。引文正确不代表整段断案结论正确；如需核验具体结论，请补充模型参数与结论字段做结构化核验，或由人工复核这些句子。`,
    );
  }
  if (report.overall === 'partial' && detected > 0 && failedQ === 0 && sentences.length > 0) {
    report.feedbackForAgent.unshift(
      `已逐字核验其中 ${verifiedQ} 处法条引用（全部命中），但以下约 ${sentences.length} 句结论性表述未经机器模型核验，请勿向用户表述为「回答已全部验证通过」。`,
    );
  }

  report.boundaryNotes.push('回答级核验中的「未核验结论句数」为基于关键词的启发式估算，用于防选择性提交，不等于精确语义解析结果。');
  return report;
}
