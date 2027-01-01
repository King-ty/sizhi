import { receiptLimit } from '../lib/selfcheck/proof-progress.ts';
// One strict contract for JSON/MCP. Only the CLI and URL boundary decode strings.
import { z } from 'zod';
import { parseArticleNumber, parseParagraph } from '../lib/verify/citation.ts';
import { unknownField } from '../lib/bridge/field-names.ts';

export class RequestInputError extends Error {}

function exact<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject(shape, { error: (issue) => issue.code === 'unrecognized_keys'
    ? issue.keys.slice(0, 4).map(key => unknownField(key, Object.keys(shape))).join('。')
    : undefined });
}

const nonempty = z.string().refine(s => s.trim().length > 0, '不能为空');

const locationLabel = z.union([nonempty, z.number().int().positive()]);
export const listSchema = exact({
  lawId: nonempty.optional(), lawTitle: nonempty.optional(), modelId: nonempty.optional(),
  article: locationLabel.refine(value => !!parseArticleNumber(value), '法条号无效').optional(),
  paragraph: locationLabel.refine(value => !!parseParagraph(value), '款号无效').optional(),
  edition: z.union([z.iso.date(), z.literal('all')]).optional(),
  offset: z.number().int().nonnegative().optional().describe('从第几项开始，首项为 0'),
  relatedLimit: z.number().int().min(1).max(200).optional().describe('同条关联结果数量上限，默认 20'),
  relatedOffset: z.number().int().nonnegative().optional().describe('仅改变本页关联列表的起点'),
  catalogVersion: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('请随 nextCall 或 relatedNextCall 原样传回'),
  detail: z.enum(['basic', 'summary', 'full']).optional().describe('basic 只读基础定位，默认 summary 附上游结论，full 再查引文和来源'),
  query: z.string().optional().describe('可选搜索词（法名、条号或模型名）'),
  limit: z.number().int().min(1).max(200).optional().describe('最多返回条数，默认 50'),
  includeUnsupported: z.boolean().optional().describe('是否同时返回暂不可算的全库目录模型，默认 false'),
});

export const specSchema = exact({ modelId: nonempty.describe('模型完整 ID，来自 legal_list_models') });

export const runSchema = exact({
  modelId: nonempty,
  args: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .describe('按 params 顺序的位置数组，或仅在全部 nameStatus 为 original 时按 originalName 填写的对象。标有 filingClock 的提交与截止二元组也可使用 {format:"sizhi-clock-v1",submittedAt:"11:00",deadlineAt:"24:00"}。'),
});

export const selfcheckSchema = exact({
  proofMode: z.enum(['batch', 'all']).optional().describe('可选消元证明。batch 首批最多 32 个，all 仅在明确要求时尝试全部适用命题。'),
  proofResume: z.string().min(1).max(receiptLimit).optional().describe('用原请求和摘要的 proofBatch.continuation 或完整报告的 keyFacts.dependence.proofBatch.continuation 继续。默认继续全部剩余项。'),
  proveDependence: z.boolean().optional().describe('对未穷尽的参数使用可选 Lean 证明组件，省略时采用宿主配置。只在用户许可的资源范围内使用。'),
  includeTextDiagnostic: z.boolean().optional().describe('完整报告保留中文诊断，传 false 可省略。MCP 省略整个选项时默认返回摘要。'),
  request: z.record(z.string(), z.unknown()).describe('论据包 JSON：{ variables?: [{id, unit?, value? 或 interval?, evidence: [{materialId,excerpt}]}], 参数可用 {"ref":"变量ID"} 引用, conclusion: "established"|"negated", claims: [{ id, modelId, args, expectedResult?/expectedConclusion?, extract?, evidence?: [{argIndex, excerpt, materialId?, span?: {start,end}, period?: {periodId?: string, unit: "day"|"workday", basis: {materialId,excerpt,span?}}}] }], logic: {...}, quotes?: [主条自动定位，额外引文逐条核对], caseMaterials: [{id, text}] }'),
});

export const searchSchema = exact({
  query: z.string().refine(s => s.trim().length > 0, '搜索关键词不能为空').describe('检索关键词（必填非空；空格分隔多个词表示同时命中；支持“第42条”或“第四十二条”）'),
  scope: z.enum(['all', 'models', 'articles']).optional().describe('检索范围：all 全部（默认）、models 仅模型说明、articles 仅法条正文'),
  engine: z.enum(['scan', 'sqlite-fts5']).optional().describe('省略跟随本机设置，初始为 scan。显式指定 scan 或 sqlite-fts5 时固定本次选择。'),
  lawTitle: nonempty.optional().describe('可选限定法律名称子串（如“劳动合同法”）'),
  exactLawTitle: z.boolean().optional().describe('为 true 时 lawTitle 按规范化全称精确匹配（不混入实施条例等子串，须同时传非空 lawTitle）；默认 false 子串匹配'),
  edition: z.union([z.iso.date(), z.literal('all')]).optional().describe('限定原始版次或有来源证据的规范版次，省略时查全部版次'),
  exactTotal: z.boolean().optional().describe('为 true 时查到底并分别返回完整匹配总数，默认只确认还有没有下一页'),
  includeGuidance: z.boolean().optional().describe('是否返回上位法核对提示 guidance（默认 true；传 false 时响应不含 guidance 字段，不影响检索命中与统计）'),
  limit: z.number().int().min(1).max(200).optional().describe('每类最多返回条数，默认 20，最大 200'),
  offset: z.number().int().min(0).max(1000000).optional().describe('跳过前 N 条结果用于翻页，默认 0'),
}).refine(v => !v.exactLawTitle || v.lawTitle, { path: ['lawTitle'], message: 'exactLawTitle=true 时须传非空 lawTitle' });

export const gapsSchema = exact({
  modelIds: z.array(nonempty).optional().describe('已选模型 ID 数组（与 bundle.claims[].modelId 合并去重，单次最多 200 个）'),
  bundle: z.looseObject({ claims: z.array(z.looseObject({ modelId: nonempty })) }).optional().describe('可选草稿论据包 JSON，自动提取其中 claims[].modelId'),
  strict: z.boolean().optional().describe('是否启用严格口径判定，默认 false（仅提示）'),
  maxDepth: z.number().int().min(1).max(3).optional().describe('法条引用关系提示的最大跳数，默认 1'),
  limit: z.number().int().min(1).max(200).optional().describe('最多返回缺口条数，默认 30（strictGapCount/totalGaps 始终按未截断全量计算）'),
  perGapModelLimit: z.number().int().min(1).max(20).optional().describe('每个缺口最多列出候选补充模型数，默认 5'),
});

export const httpListSchema = exact({
  ...listSchema.shape, text: z.string().optional(),
  all: z.boolean().optional(),
}).refine(q => q.text === undefined || q.query === undefined, 'query 与 text 不得重复指定')
  .refine(q => !q.all || (q.limit === undefined && q.offset === undefined), 'all=true 不能同时指定 limit 或 offset');
export const emptySchema = exact({});
const quote = exact({
  text: nonempty, lawId: nonempty.optional(), lawTitle: nonempty.optional(), citation: nonempty.optional(),
  article: z.union([nonempty, z.number().int()]).transform(String).optional(), paragraph: z.union([nonempty, z.number().int()]).transform(String).optional(), edition: nonempty.optional(),
});
export const quotesSchema = z.union([z.array(quote), exact({ quotes: z.array(quote) })]);

export function parseInput<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new RequestInputError(parsed.error.issues.slice(0, 4)
      .map(issue => `${issue.path.join('.') || '请求'} ${issue.message}`).join('。'));
  }
  return parsed.data;
}

export function readBoolean(key: string, value: string): boolean {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new RequestInputError(`${key} 须为 true、false、1 或 0`);
}

export function readInteger(key: string, value?: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new RequestInputError(`${key} 须为非负整数`);
  return Number(value);
}

export function queryInput(params: URLSearchParams, search = false): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, value] of params) {
    if (key === 'token') continue;
    const name = search && key === 'q' ? 'query' : key;
    if (Object.hasOwn(result, name)) throw new RequestInputError(`重复参数 ${name}`);
    if (['includeGuidance', 'exactTotal', 'exactLawTitle', 'includeUnsupported', 'all'].includes(name)) result[name] = readBoolean(key, value);
    else if (['offset', 'limit', 'relatedOffset', 'relatedLimit'].includes(name)) result[name] = readInteger(key, value);
    else result[name] = value;
  }
  return result;
}

export function searchInput(params: unknown) {
  const { query, engine, scope = 'all', limit = 20, offset = 0, ...extra } = parseInput(searchSchema, params);
  return { request: { query, scope, limit, offset, ...extra }, engine };
}

export function gapsInput(params: unknown) {
  const { modelIds = [], bundle, strict = false, maxDepth = 1, limit = 30, perGapModelLimit = 5 } = parseInput(gapsSchema, params);
  const ids = new Set([...modelIds, ...(bundle?.claims.map(c => c.modelId) ?? [])].map(id => id.trim()));
  if (ids.size === 0) throw new RequestInputError('请提供非空 modelIds 或包含 claims[].modelId 的 bundle 参数');
  if (ids.size > 200) throw new RequestInputError(`单次查漏模型数量过多（${ids.size} > 200），请分批提交`);
  return { modelIds: [...ids], strict, maxDepth, limit, perGapModelLimit };
}
