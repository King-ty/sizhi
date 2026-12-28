export type EdgeKind = 'model-main' | 'model-supporting' | 'scope-note-mention' | 'article-cites';

export type SupportRoleName = 'relatedProvision' | 'companionNorm' | 'authoritativeInterpretation' | 'historicalText' | 'none';

export interface ModelOutLink {
  edgeKind: EdgeKind;
  targetArticleKey: string;
  targetLawTitle: string;
  targetArticle: string;
  role: SupportRoleName;
  roles?: SupportRoleName[];
  evidence: string;
}

export interface CiteRef {
  articleKey: string;
  article: string;
  // On citesOut (attached to source file node): source article number inside this file that made the citation.
  // When omitted in caller mocks, treated as matching any article in the file.
  srcArticle?: string;
}

export interface ArticleNodeInfo {
  articleKey: string;
  lawTitle: string;
  article: string;
  mainModelIds: string[];
  citesOut: CiteRef[];
  citedBy: CiteRef[];
}

export function formatArticleDisplay(article: string | undefined | null): string {
  const a = String(article ?? '').trim();
  if (!a) return '';
  if (a === '0') return '非条文化正文';
  const ins = /^(\d+)_(\d+)$/.exec(a);
  if (ins) {
    const cnDigits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    const n = Number(ins[2]);
    const cn = n <= 10 ? cnDigits[n] : String(n);
    return `第${ins[1]}条之${cn}`;
  }
  return `第${a}条`;
}

export interface LawGraphEngine {
  getModelLinks(modelIds: string[]): Promise<Map<string, ModelOutLink[]>>;
  getArticleNodes(articleKeys: string[]): Promise<Map<string, ArticleNodeInfo>>;
  findArticlePaths(fromArticleKeys: string[], maxDepth: number, limit?: number): Promise<Array<{ fromArticleKey: string; toArticleKey: string; pathKeys: string[] }>>;
}

export type GapKind = 'supporting-source' | 'scope-note-mention' | 'article-citation';

export interface GapCandidateModel {
  modelId: string;
  lawTitle?: string;
  article?: string;
  summary?: string;
}

export interface GraphGapItem {
  gapId: string;
  kind: GapKind;
  targetArticleKey: string;
  targetLawTitle: string;
  targetArticle: string;
  priority: number;
  triggeredByModelIds: string[];
  edges: Array<{ edgeKind: EdgeKind; fromModelId: string; role?: SupportRoleName; evidence: string }>;
  candidateModels: GapCandidateModel[];
  totalCandidateModels: number;
  strictRelevant: boolean;
}

export interface CheckGapsRequest {
  modelIds: string[];
  strict?: boolean;
  maxDepth?: number;
  limit?: number;
  perGapModelLimit?: number;
}

export interface CheckGapsResponse {
  strictEnabled: boolean;
  strictOk: boolean | null;
  strictGapCount: number;
  gapCount: number;
  totalGaps: number;
  truncated: boolean;
  inputModelCount: number;
  /** Valid input, including catalogue models with no outgoing edge. */
  checkedModelIds: string[];
  invalidModelIds: string[];
  complete: boolean;
  gaps: GraphGapItem[];
  notes: string[];
}
