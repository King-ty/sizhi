export type EdgeKind = 'model-main' | 'model-supporting' | 'scope-note-mention' | 'article-cites';

export type SupportRoleName = 'relatedProvision' | 'companionNorm' | 'authoritativeInterpretation' | 'historicalText' | 'none';

export interface ModelOutLink {
  edgeKind: EdgeKind;
  targetArticleKey: string;
  targetLawTitle: string;
  targetArticle: string;
  role: SupportRoleName;
  evidence: string;
}

export interface ArticleNodeInfo {
  articleKey: string;
  lawTitle: string;
  article: string;
  mainModelIds: string[];
  citesOut: string[];
  citedBy: string[];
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
  gaps: GraphGapItem[];
  notes: string[];
}
