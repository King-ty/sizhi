import type { ArticleNodeInfo, CheckGapsRequest, CheckGapsResponse, GapCandidateModel, GapKind, GraphGapItem, LawGraphEngine, ModelOutLink, SupportRoleName } from './types.ts';

export interface ModelSummaryInfo {
  lawTitle?: string;
  article?: string;
  summary?: string;
}

export interface CheckGapsDeps {
  engine: LawGraphEngine;
  knownModelIds: ReadonlySet<string>;
  describeModel?: (modelId: string) => Promise<ModelSummaryInfo>;
}

interface PendingGap {
  key: string;
  kind: GapKind;
  targetArticleKey: string;
  targetLawTitle: string;
  targetArticle: string;
  priority: number;
  triggeredBy: Set<string>;
  edges: GraphGapItem['edges'];
  hasSupportingMapped: boolean;
}

function linkPriority(l: ModelOutLink): { kind: GapKind; priority: number } {
  if (l.edgeKind === 'model-supporting') return { kind: 'supporting-source', priority: 100 };
  if (l.edgeKind === 'scope-note-mention') return { kind: 'scope-note-mention', priority: 50 };
  return { kind: 'article-citation', priority: 30 };
}

function normArt(v: unknown): string {
  const s = String(v ?? '').replace(/^第|条$/g, '').trim();
  if (/^\d+$/.test(s)) return String(Number(s));
  return s;
}

export async function checkGraphGaps(req: CheckGapsRequest, deps: CheckGapsDeps): Promise<CheckGapsResponse> {
  if (!Array.isArray(req.modelIds) || req.modelIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new Error('modelIds 必须是非空模型 ID 字符串数组');
  }
  const requestedIds = [...new Set(req.modelIds)].sort();
  if (requestedIds.length === 0) throw new Error('查漏请求至少需要一个模型 ID（modelIds 非空，或传入含模型论据的论据包）');
  if (requestedIds.length > 200) throw new Error(`单次查漏模型数量过多（${requestedIds.length} > 200），请分批提交`);
  const inputIds = requestedIds.filter((id) => deps.knownModelIds.has(id));
  const invalidModelIds = requestedIds.filter((id) => !deps.knownModelIds.has(id));
  const complete = invalidModelIds.length === 0;
  const strictEnabled = Boolean(req.strict);
  const maxDepth = Math.min(Math.max(1, Math.floor(req.maxDepth ?? 1)), 3);
  const limit = Math.min(Math.max(1, Math.floor(req.limit ?? 30)), 200);
  const perGapLimit = Math.min(Math.max(1, Math.floor(req.perGapModelLimit ?? 5)), 20);
  const inputSet = new Set(inputIds);

  const describeCache = new Map<string, Promise<ModelSummaryInfo>>();
  const describeCached = (mid: string): Promise<ModelSummaryInfo> => {
    if (!deps.describeModel) return Promise.resolve({});
    let p = describeCache.get(mid);
    if (!p) {
      p = deps.describeModel(mid).catch(() => ({}));
      describeCache.set(mid, p);
    }
    return p;
  };

  const linkMap = await deps.engine.getModelLinks(inputIds);
  const pending = new Map<string, PendingGap>();
  const mainInfoByModel = new Map<string, { key: string; article: string }>();

  const ensurePending = (articleKey: string, lawTitle: string, article: string, kind: GapKind, priority: number, fromModel: string, link: ModelOutLink): PendingGap => {
    const pk = `${articleKey}::${article || ''}`;
    let item = pending.get(pk);
    if (!item) {
      item = {
        key: pk, kind, targetArticleKey: articleKey, targetLawTitle: lawTitle, targetArticle: article,
        priority, triggeredBy: new Set(), edges: [], hasSupportingMapped: false,
      };
      pending.set(pk, item);
    }
    item.triggeredBy.add(fromModel);
    const hasSameEdge = item.edges.some((e) => e.fromModelId === fromModel && e.edgeKind === link.edgeKind);
    if (!hasSameEdge) {
      item.edges.push({
        edgeKind: link.edgeKind,
        fromModelId: fromModel,
        ...(link.role && link.role !== 'none' ? { role: link.role as SupportRoleName } : {}),
        evidence: link.evidence || '',
      });
    }
    if (priority > item.priority) {
      item.priority = priority;
      item.kind = kind;
    }
    if (kind === 'supporting-source' && !articleKey.startsWith('external:')) item.hasSupportingMapped = true;
    return item;
  };

  for (const id of inputIds) {
    for (const l of linkMap.get(id) || []) {
      if (l.edgeKind === 'model-main') {
        mainInfoByModel.set(id, { key: l.targetArticleKey, article: normArt(l.targetArticle) });
        continue;
      }
      const { kind, priority } = linkPriority(l);
      ensurePending(l.targetArticleKey, l.targetLawTitle, l.targetArticle, kind, priority, id, l);
    }
  }

  const mainKeys = [...new Set([...mainInfoByModel.values()].map((v) => v.key).filter((k) => k && !k.startsWith('external:')))];
  if (mainKeys.length > 0) {
    const mainNodes = await deps.engine.getArticleNodes(mainKeys);
    for (const id of inputIds) {
      const mi = mainInfoByModel.get(id);
      const mk = mi?.key;
      if (!mk) continue;
      const node = mainNodes.get(mk);
      if (!node) continue;
      const seenCiteTarget = new Set<string>();
      const citeList = node.citesOut
        .filter((c) => !c.srcArticle || !mi.article || c.srcArticle === mi.article)
        .sort((a, b) => a.articleKey.localeCompare(b.articleKey, 'en') || a.article.localeCompare(b.article, 'en'));
      let addedCites = 0;
      for (const cite of citeList) {
        if (addedCites >= 12) break;
        const dupKey = `${cite.articleKey}::${cite.article}`;
        if (seenCiteTarget.has(dupKey)) continue;
        seenCiteTarget.add(dupKey);
        if ([...pending.values()].some((p) => p.targetArticleKey === cite.articleKey && p.targetArticle === cite.article)) continue;
        const fakeLink: ModelOutLink = { edgeKind: 'article-cites', targetArticleKey: cite.articleKey, targetLawTitle: '', targetArticle: cite.article, role: 'none', roles: ['none'], evidence: cite.article ? `主法条引用第${cite.article}条（仅提示）` : '主法条引用关联条文' };
        ensurePending(cite.articleKey, '', cite.article, 'article-citation', 30, id, fakeLink);
        addedCites += 1;
      }
    }
  }

  if (maxDepth > 1 && mainKeys.length > 0) {
    const paths = await deps.engine.findArticlePaths(mainKeys, maxDepth, 400);
    for (const id of inputIds) {
      const mk = mainInfoByModel.get(id)?.key;
      if (!mk) continue;
      let added = 0;
      for (const p of paths) {
        if (added >= 10) break;
        if (p.fromArticleKey !== mk || p.pathKeys.length <= 2) continue;
        if (pending.get(`${p.toArticleKey}::`)) continue;
        const fakeLink: ModelOutLink = { edgeKind: 'article-cites', targetArticleKey: p.toArticleKey, targetLawTitle: '', targetArticle: '', role: 'none', roles: ['none'], evidence: `跨 ${p.pathKeys.length - 1} 跳条文引用路径：${p.pathKeys.join(' → ')}` };
        ensurePending(p.toArticleKey, '', '', 'article-citation', 20, id, fakeLink);
        added += 1;
      }
    }
  }

  const sortedPending = [...pending.values()].sort((a, b) =>
    (b.priority - a.priority) || a.targetArticleKey.localeCompare(b.targetArticleKey, 'en') || a.targetArticle.localeCompare(b.targetArticle, 'en'));

  const nonExternalKeys = sortedPending.map((g) => g.targetArticleKey).filter((k) => !k.startsWith('external:'));
  const targetNodes: Map<string, ArticleNodeInfo> = nonExternalKeys.length > 0 ? await deps.engine.getArticleNodes([...new Set(nonExternalKeys)]) : new Map<string, ArticleNodeInfo>();

  for (const item of sortedPending) {
    if ((!item.targetArticle || !item.targetLawTitle) && !item.targetArticleKey.startsWith('external:')) {
      const n = targetNodes.get(item.targetArticleKey);
      if (n) {
        item.targetLawTitle = item.targetLawTitle || n.lawTitle;
        item.targetArticle = item.targetArticle || n.article;
      }
    }
  }

  const coveredPendingKeys = new Set<string>();
  for (const item of sortedPending) {
    if (!item.hasSupportingMapped) continue;
    const pArt = normArt(item.targetArticle);
    let covered = false;
    for (const [, mi] of mainInfoByModel) {
      if (mi.key === item.targetArticleKey && (!pArt || !mi.article || mi.article === pArt)) {
        covered = true;
        break;
      }
    }
    if (!covered && !item.targetArticleKey.startsWith('external:')) {
      const mainIds = targetNodes.get(item.targetArticleKey)?.mainModelIds || [];
      const overlap = mainIds.filter((m) => inputSet.has(m));
      if (overlap.length > 0) {
        if (!pArt || !deps.describeModel) covered = true;
        else {
          for (const mid of overlap) {
            const info = await describeCached(mid);
            if (!info.article || normArt(info.article) === pArt) { covered = true; break; }
          }
        }
      }
    }
    if (covered) coveredPendingKeys.add(item.key);
  }

  const strictGapCount = sortedPending.filter((p) => p.hasSupportingMapped && !coveredPendingKeys.has(p.key)).length;
  const selected = sortedPending.slice(0, limit);
  const gaps: GraphGapItem[] = [];
  for (let i = 0; i < selected.length; i++) {
    const p = selected[i];
    let candidateIds: string[] = [];
    if (!p.targetArticleKey.startsWith('external:')) {
      candidateIds = (targetNodes.get(p.targetArticleKey)?.mainModelIds || []).filter((m) => !inputSet.has(m));
    }
    candidateIds = [...new Set(candidateIds)].sort();
    if (p.targetArticle && deps.describeModel && candidateIds.length > 0) {
      const pArt = normArt(p.targetArticle);
      const kept: string[] = [];
      for (const mid of candidateIds) {
        const info = await describeCached(mid);
        if (info.article && normArt(info.article) !== pArt) continue;
        kept.push(mid);
      }
      candidateIds = kept;
    }
    const sliceIds = candidateIds.slice(0, perGapLimit);
    const candidates: GapCandidateModel[] = [];
    for (const mid of sliceIds) {
      const c: GapCandidateModel = { modelId: mid };
      const info = await describeCached(mid);
      if (info.lawTitle !== undefined) c.lawTitle = info.lawTitle;
      if (info.article !== undefined) c.article = info.article;
      if (info.summary !== undefined) c.summary = info.summary;
      if (c.lawTitle === undefined && p.targetLawTitle) c.lawTitle = p.targetLawTitle;
      if (c.article === undefined && p.targetArticle) c.article = p.targetArticle;
      candidates.push(c);
    }
    gaps.push({
      gapId: `gap-${i + 1}`,
      kind: p.kind,
      targetArticleKey: p.targetArticleKey,
      targetLawTitle: p.targetLawTitle || '外部或未对齐法源',
      targetArticle: p.targetArticle,
      priority: p.priority,
      triggeredByModelIds: [...p.triggeredBy].sort(),
      edges: p.edges.slice(0, 8),
      candidateModels: candidates,
      totalCandidateModels: candidateIds.length,
      strictRelevant: p.hasSupportingMapped && !coveredPendingKeys.has(p.key),
    });
  }

  const notes: string[] = [
    '图查漏基于上游显式支撑法源、条文引用与模型说明提及的确定性关系，只能覆盖图中已知关系，不构成「法律要件无遗漏」的证明',
  ];
  if (!complete) {
    notes.push(`查漏未完成：${invalidModelIds.length} 个模型 ID 不在当前目录。以下结果仅覆盖有效模型，请更正后重新提交全部 ID。`);
  }
  if (!strictEnabled) {
    notes.push('当前为非严格模式（strict=false）：结果仅为关联缺漏提示（advisory），strictOk 为 null 表示未作严格判定，不影响 legal_selfcheck 的四关与 pass/rejected');
  } else {
    notes.push(`严格模式已开启：仅「作者显式 supporting 且已映射到锁定语料」的未覆盖关联计入严格缺口（当前 ${strictGapCount} 项），法条引用与说明提及仍仅作提示`);
  }

  return {
    strictEnabled,
    strictOk: strictEnabled ? complete && strictGapCount === 0 : null,
    strictGapCount,
    gapCount: gaps.length,
    totalGaps: sortedPending.length,
    truncated: sortedPending.length > gaps.length,
    inputModelCount: requestedIds.length,
    checkedModelIds: inputIds,
    invalidModelIds,
    complete,
    gaps,
    notes,
  };
}
