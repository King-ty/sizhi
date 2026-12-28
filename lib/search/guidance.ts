// Pure-function search guidance assembly (upper-law statutory basis & scenario reminders).
// No Node/DOM imports; never alters model truth values, selfcheck verdicts or search hit lists.

import {
  LAW_BASIS_PACK_FORMAT,
  LAW_BASIS_PACK_VERSION,
  type LawBasisLawEntry,
  type LawBasisPackStats,
  type SearchGuidanceItem,
  type SearchGuidanceKind,
  type SearchRequest,
  type SearchResponse,
  type SearchSuggestedCall,
} from './types.ts';

export interface LawBasisIndex {
  upstreamCommit: string;
  byLawTitle: ReadonlyMap<string, LawBasisLawEntry>;
  stats: LawBasisPackStats | null;
}

export const GUIDANCE_KIND_LABELS: Record<SearchGuidanceKind, string> = {
  'statutory-basis': '明文制定依据',
  scenario: '场景通用建议',
  'non-law-level': '非法律层级提醒',
};

export const NORM_LEVEL_LABELS: Record<string, string> = {
  constitution: '宪法',
  nationalLaw: '法律',
  adminRegulation: '行政法规',
  provincialLocalRegulation: '省级地方性法规',
  municipalLocalRegulation: '设区市地方性法规',
  localRegulation: '地方性法规',
  departmentalRule: '部门规章',
  provincialGovRule: '省级政府规章',
  municipalGovRule: '市级政府规章',
  normativeDocument: '规范性文件',
  judicialInterpretation: '司法解释',
};

export const NON_NATIONAL_LAW_NORM_LEVELS: ReadonlySet<string> = new Set([
  'adminRegulation',
  'departmentalRule',
  'localRegulation',
  'normativeDocument',
  'judicialInterpretation',
]);

interface ScenarioRule {
  pattern: RegExp;
  targetLawTitle: string;
  queries: string[];
  reason: string;
  note: string;
}

export const SCENARIO_GUIDANCE_RULES: ScenarioRule[] = [
  {
    pattern: /处罚|罚款/,
    targetLawTitle: '中华人民共和国行政处罚法',
    queries: ['不予行政处罚', '从轻'],
    reason: '检索涉及行政处罚/罚款场景（场景通用建议，非某部法规第一条明文制定依据）',
    note: '建议补查《中华人民共和国行政处罚法》总则性裁量与不予处罚规则（第32、33条等），与下位法模型放进同一个 selfcheck 论据包自证；仅为场景通用提醒，是否适用须结合案情事实判断。',
  },
  {
    pattern: /许可|审批/,
    targetLawTitle: '中华人民共和国行政许可法',
    queries: ['期限'],
    reason: '检索涉及行政许可/审批场景（场景通用建议，非某部法规第一条明文制定依据）',
    note: '建议补查《中华人民共和国行政许可法》通用程序与期限规则，与下位法模型放进同一个 selfcheck 论据包自证；仅为场景通用提醒，特别法另有规定或依法变通的须另行核对。',
  },
  {
    pattern: /强制|查封|扣押/,
    targetLawTitle: '中华人民共和国行政强制法',
    queries: ['催告'],
    reason: '检索涉及行政强制/查封/扣押场景（场景通用建议，非某部法规第一条明文制定依据）',
    note: '建议补查《中华人民共和国行政强制法》通用程序规则（如催告、强制措施与执行程序），与下位法模型放进同一个 selfcheck 论据包自证；仅为场景通用提醒，不代表具体强制措施必然适用本法某条。',
  },
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nonEmptyStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function parseLawBasisPack(raw: unknown): LawBasisIndex {
  if (!isRecord(raw)) throw new Error('law-basis 包格式非法：顶层不是对象');
  if (raw.format !== LAW_BASIS_PACK_FORMAT || raw.version !== LAW_BASIS_PACK_VERSION) {
    throw new Error(`law-basis 包元信息不匹配（期望 ${LAW_BASIS_PACK_FORMAT} version=${LAW_BASIS_PACK_VERSION}）`);
  }
  if (!Array.isArray(raw.laws)) throw new Error('law-basis 包缺少 laws 数组');
  const byLawTitle = new Map<string, LawBasisLawEntry>();
  for (const item of raw.laws) {
    if (!isRecord(item)) throw new Error('law-basis 包 laws 含非对象项');
    const lawTitle = nonEmptyStr(item.lawTitle);
    if (!lawTitle) throw new Error('law-basis 包 laws 项缺少合法 lawTitle');
    if (byLawTitle.has(lawTitle)) throw new Error(`law-basis 包存在重复 lawTitle（fail-closed）：${lawTitle}`);
    const sbRaw = item.statutoryBasis;
    if (!Array.isArray(sbRaw)) throw new Error(`law-basis 包 ${lawTitle} 缺少 statutoryBasis 数组`);
    const statutoryBasis: LawBasisLawEntry['statutoryBasis'] = [];
    for (const b of sbRaw) {
      if (!isRecord(b)) throw new Error(`law-basis 包 ${lawTitle} statutoryBasis 含非对象项`);
      const targetTitle = nonEmptyStr(b.targetTitle);
      if (!targetTitle) throw new Error(`law-basis 包 ${lawTitle} statutoryBasis 缺少 targetTitle`);
      const clause = typeof b.clause === 'string' ? b.clause : '';
      let suggestedCall: SearchSuggestedCall | undefined;
      if (b.suggestedCall !== undefined) {
        if (!isRecord(b.suggestedCall)) throw new Error(`law-basis 包 ${lawTitle} suggestedCall 格式非法`);
        const q = nonEmptyStr(b.suggestedCall.query);
        const lt = nonEmptyStr(b.suggestedCall.lawTitle);
        if (!q || !lt) throw new Error(`law-basis 包 ${lawTitle} suggestedCall 缺少 query/lawTitle`);
        suggestedCall = { query: q, lawTitle: lt, exactLawTitle: true, scope: 'all' };
      }
      statutoryBasis.push(suggestedCall ? { targetTitle, clause, suggestedCall } : { targetTitle, clause });
    }
    byLawTitle.set(lawTitle, {
      lawTitle,
      normLevel: typeof item.normLevel === 'string' ? item.normLevel : 'unknown',
      normLevelSource: typeof item.normLevelSource === 'string' ? item.normLevelSource : 'none',
      statutoryBasis,
    });
  }
  return {
    upstreamCommit: typeof raw.upstreamCommit === 'string' ? raw.upstreamCommit : '',
    byLawTitle,
    stats: isRecord(raw.stats) ? (raw.stats as unknown as LawBasisPackStats) : null,
  };
}

export function computeSearchGuidance(input: {
  query: string;
  lawTitle?: string;
  articleHits: Array<{ lawTitle: string }>;
  modelHits: Array<{ lawTitle: string }>;
  pack: LawBasisIndex | null;
}): SearchGuidanceItem[] {
  const sourceTitles: string[] = [];
  const seenSource = new Set<string>();
  const pushSource = (t: unknown) => {
    const s = typeof t === 'string' ? t.trim() : '';
    if (s && !seenSource.has(s)) {
      seenSource.add(s);
      sourceTitles.push(s);
    }
  };
  pushSource(input.lawTitle);
  for (const h of input.articleHits || []) pushSource(h?.lawTitle);
  for (const h of input.modelHits || []) pushSource(h?.lawTitle);

  const items: SearchGuidanceItem[] = [];
  const seenSourceBasisKeys = new Set<string>();
  const coveredTargetTitles = new Set<string>();

  for (const lt of sourceTitles) {
    const law = input.pack?.byLawTitle.get(lt);
    if (!law || law.statutoryBasis.length === 0) continue;
    for (const sb of law.statutoryBasis) {
      const targetKey = sb.suggestedCall ? sb.suggestedCall.lawTitle : sb.targetTitle;
      const dedupKey = `${lt}::${targetKey}`;
      if (seenSourceBasisKeys.has(dedupKey)) continue;
      seenSourceBasisKeys.add(dedupKey);
      coveredTargetTitles.add(targetKey);
      coveredTargetTitles.add(sb.targetTitle);

      const base = {
        kind: 'statutory-basis' as const,
        targetLawTitle: sb.suggestedCall ? sb.suggestedCall.lawTitle : sb.targetTitle,
        sourceLawTitle: lt,
        reason: `来源《${lt}》的制定依据明文提及《${sb.targetTitle}》`,
        clause: sb.clause,
      };
      if (sb.suggestedCall) {
        items.push({
          ...base,
          note: '上方原句为该来源法规第一条制定依据摘录（来自上游行政法规库锁定表）。建议用一键补查在目标母法范围内检索相关规则，并将相关上位法模型与下位法模型放进同一个 legal_selfcheck 论据包自证；制定依据提及某法不等于其所有条款均适用于本案。',
          suggestedCall: { ...sb.suggestedCall },
        });
      } else {
        items.push({
          ...base,
          note: '上方原句为该来源法规第一条制定依据摘录（来自上游行政法规库锁定表）。本库锁定检索语料未以该独立法名收录该目标（可能已修订、更名、废止或仅收录于其他分编），故不提供一键补查，请人工核对现行有效文本。',
        });
      }
    }
  }

  const scenarioText = [input.query || '', ...sourceTitles].join(' ');
  const seenScenarioQuery = new Set<string>();
  for (const rule of SCENARIO_GUIDANCE_RULES) {
    if (!rule.pattern.test(scenarioText)) continue;
    if (coveredTargetTitles.has(rule.targetLawTitle)) continue;
    for (const q of rule.queries) {
      const k = `${rule.targetLawTitle}::${q}`;
      if (seenScenarioQuery.has(k)) continue;
      seenScenarioQuery.add(k);
      items.push({
        kind: 'scenario',
        targetLawTitle: rule.targetLawTitle,
        reason: rule.reason,
        note: rule.note,
        suggestedCall: { query: q, lawTitle: rule.targetLawTitle, exactLawTitle: true, scope: 'all' },
      });
    }
  }

  if (input.pack) {
    const nonLawParts: string[] = [];
    for (const lt of sourceTitles) {
      const law = input.pack.byLawTitle.get(lt);
      if (!law || !NON_NATIONAL_LAW_NORM_LEVELS.has(law.normLevel)) continue;
      const label = NORM_LEVEL_LABELS[law.normLevel] || law.normLevel;
      nonLawParts.push(`《${lt}》（登记为${label}，norm_level=${law.normLevel}）`);
    }
    if (nonLawParts.length > 0) {
      const shown = nonLawParts.slice(0, 5).join('、');
      const more = nonLawParts.length > 5 ? ` 等 ${nonLawParts.length} 部` : '';
      items.push({
        kind: 'non-law-level',
        targetLawTitle: '',
        reason: '检索命中的部分来源法规在上游登记为非全国人大法律层级（含行政法规/规章/司法解释等）',
        note: `${shown}${more}。位阶标签来自上游登记表（manifest norm_level 或行政法规锁定表），未对未知法规按名称后缀猜测；司法解释亦不直接套用立法法行政位阶偏序。请结合上方明文制定依据或主题检索核对上位法。`,
      });
    }
  }

  return items;
}

export function applySearchGuidance(req: SearchRequest, res: SearchResponse, pack: LawBasisIndex | null): SearchResponse {
  if (req.includeGuidance === false) return res;
  const guidance = computeSearchGuidance({
    query: req.query,
    ...(req.lawTitle ? { lawTitle: req.lawTitle } : {}),
    articleHits: res.articleHits,
    modelHits: res.modelHits,
    pack,
  });
  return { ...res, guidance };
}
