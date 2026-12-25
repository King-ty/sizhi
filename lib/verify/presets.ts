import type { JsonValue, ModelBridge, ModelSpec, ParamSpec } from '../bridge/types.ts';
import type { ResultExtract } from '../collide/mapping.ts';
import type { Tri } from '../ir/types.ts';
import type { VerifyClaimRequest } from './types.ts';

export const PRESET_MODEL_ID = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';

export interface FormFields {
  paramRaws: Record<number, string>;
  evidenceRaws: Record<number, string>;
  extractSel: string;
  expectedSel: string;
  materialText: string;
  robOn: boolean;
  robArg: number;
  robCands: string;
}

export interface FormPreset {
  key: string;
  label: string;
  expectedOverall: 'verified' | 'rejected';
  hint: string;
  modelId: string;
  fields: FormFields;
}

export const Q20_ORIG = '行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定';

export const QUOTE_PRESETS = [
  { key: 'orig', label: '✓ 原文一字不差（应命中）', text: Q20_ORIG },
  { key: 'typo-num', label: '✗ 把二十日改成三十日（应未命中）', text: '行政机关应当自受理行政许可申请之日起三十日内作出行政许可决定' },
  { key: 'drop-not', label: '✗ 删掉「不」字意思反转（应漏字标绿）', text: '未经公布的，得作为行政处罚的依据' },
  { key: 'fabricated', label: '✗ 整条编造假法条（应未命中）', text: '所有行政许可申请一律应当在十分钟内当场办结，不得收取任何费用。' },
] as const;

export const PARAGRAPH_PRESETS = [
  {
    key: 'mixed',
    label: '半真半假段落（一绿一红）',
    text: '某断案 Agent 写道：“行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定”，随后又说：“所有许可事项一律应当在十分钟内当场办结”。',
  },
  {
    key: 'all-true',
    label: '两处都是真原文（应全命中）',
    text: '参考条文：“行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定”，另外“未经公布的，不得作为行政处罚的依据”。',
  },
  {
    key: 'all-fake',
    label: '全是编造说法（应全未命中）',
    text: '我编造两句话：“所有许可必须在三分钟内办结不得复核”，以及：“任何罚款都可以由口头通知直接决定”。',
  },
] as const;

function baseOverdueFields(): FormFields {
  return {
    paramRaws: { 0: '25', 1: 'negated' },
    evidenceRaws: { 0: '自受理之日起已办理二十五个工作日' },
    extractSel: 'direct',
    expectedSel: 'established',
    materialText: '虚构案件材料：本机关于4月1日受理申请，自受理之日起已办理二十五个工作日，截至核查日未经本机关负责人批准延长办理期限。',
    robOn: false,
    robArg: 1,
    robCands: 'established,negated',
  };
}

export const FORM_PRESETS: FormPreset[] = [
  {
    key: 'ok-ontime',
    label: '✓ 15 天未超期·结论对（应全绿）',
    expectedOverall: 'verified',
    hint: '未批准延长上限 20 天，办 15 天未超期，模型否定违反结论。',
    modelId: PRESET_MODEL_ID,
    fields: {
      ...baseOverdueFields(),
      paramRaws: { 0: '15', 1: 'negated' },
      expectedSel: 'negated',
      evidenceRaws: { 0: '截至核查日已办理十五个工作日' },
      materialText: '虚构案件记录：截至核查日已办理十五个工作日，未经负责人批准延长。',
    },
  },
  {
    key: 'ok-overdue',
    label: '✓ 25 天已超期·结论对（应全绿）',
    expectedOverall: 'verified',
    hint: '未批准延长办 25 天超过 20 天期限，模型认定违反成立。',
    modelId: PRESET_MODEL_ID,
    fields: baseOverdueFields(),
  },
  {
    key: 'bad-conclusion',
    label: '✗ Agent 超期却称未超（应打回）',
    expectedOverall: 'rejected',
    hint: '参数与证据都对，唯独 Agent 结论写反，模型真值核对直接打回。',
    modelId: PRESET_MODEL_ID,
    fields: { ...baseOverdueFields(), expectedSel: 'negated' },
  },
  {
    key: 'bad-evidence',
    label: '✗ 证据摘录是编的（应打回）',
    expectedOverall: 'rejected',
    hint: '模型结论算对了，但声称依据的卷宗原话在材料里根本找不到。',
    modelId: PRESET_MODEL_ID,
    fields: { ...baseOverdueFields(), evidenceRaws: { 0: '负责人已电话批准再延长六十个工作日' } },
  },
  {
    key: 'ok-robust-35',
    label: '✓ 35 天超期·对批准延长稳健（应全绿）',
    expectedOverall: 'verified',
    hint: '核验器自动把三值候选补齐为完整三值域：35 天无论是否批准延长都超期，真全域检验通过（未靠窄候选刷绿）。',
    modelId: PRESET_MODEL_ID,
    fields: {
      ...baseOverdueFields(),
      paramRaws: { 0: '35', 1: 'negated' },
      expectedSel: 'established',
      evidenceRaws: { 0: '自受理之日起已办理三十五个工作日' },
      materialText: '虚构案件记录：自受理之日起已办理三十五个工作日，未提供延长批准材料。',
      robOn: true,
      robArg: 1,
      robCands: 'negated',
    },
  },
  {
    key: 'bad-robustness',
    label: '✗ 漏查「批准延长」稳健性反例（应打回）',
    expectedOverall: 'rejected',
    hint: '已批准延长时 25 天合法，Agent 以为不用查是否批准；反例搜索发现未批准时 25 天即超期。',
    modelId: PRESET_MODEL_ID,
    fields: {
      paramRaws: { 0: '25', 1: 'established' },
      evidenceRaws: {},
      extractSel: 'direct',
      expectedSel: 'negated',
      materialText: '',
      robOn: true,
      robArg: 1,
      robCands: 'established,negated',
    },
  },
];

function defaultRawForParam(p: ParamSpec): string {
  switch (p.kind) {
    case 'tri':
      return 'negated';
    case 'option-int':
      return '25';
    case 'int':
      return '20';
    case 'bool':
      return 'true';
    case 'struct': {
      const obj: Record<string, JsonValue> = {};
      for (const f of p.fields || []) {
        obj[f.name] = f.kind === 'tri' ? 'negated' : f.kind === 'bool' ? false : 0;
      }
      return JSON.stringify(obj);
    }
    default:
      return '';
  }
}

export function defaultFieldsForSpec(spec: ModelSpec): FormFields {
  const paramRaws: Record<number, string> = {};
  for (const p of spec.params) paramRaws[p.index] = defaultRawForParam(p);
  const extractSel = spec.result.kind === 'tri'
    ? 'direct'
    : spec.result.kind === 'tuple-tri'
      ? 'index:0'
      : spec.result.fields?.length ? `field:${spec.result.fields[0]}` : 'direct';
  const triIdx = spec.params.find((p) => p.kind === 'tri')?.index ?? 0;
  return {
    paramRaws,
    evidenceRaws: {},
    extractSel,
    expectedSel: 'established',
    materialText: '',
    robOn: false,
    robArg: triIdx,
    robCands: 'negated,undetermined,established',
  };
}

function parseParamRaw(p: ParamSpec, raw: string): JsonValue {
  const t = raw.trim();
  if (p.kind === 'tri') {
    if (t !== 'established' && t !== 'negated' && t !== 'undetermined') throw new Error(`参数 ${p.index + 1} 须为三值`);
    return t;
  }
  if (p.kind === 'option-int') {
    if (t === '' || t === 'null') return null;
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error(`参数 ${p.index + 1} 须为数字或留空（未知）`);
    return n;
  }
  if (p.kind === 'int') {
    const n = Number(t);
    if (t === '' || !Number.isFinite(n)) throw new Error(`参数 ${p.index + 1} 须为有效数字`);
    return n;
  }
  if (p.kind === 'bool') return t === 'true';
  try {
    return JSON.parse(t) as JsonValue;
  } catch {
    throw new Error(`参数 ${p.index + 1}（结构体）不是合法 JSON 对象`);
  }
}

function parseCandidates(raw: string): JsonValue[] {
  const list = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean).map((tok) => {
    if (tok === 'null') return null;
    if (tok === 'established' || tok === 'negated' || tok === 'undetermined') return tok;
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    const n = Number(tok);
    if (!Number.isNaN(n)) return n;
    throw new Error(`稳健性候选值「${tok}」无法识别`);
  });
  if (list.length === 0) throw new Error('稳健性候选值不能为空');
  return list;
}

function parseExtractSel(sel: string): ResultExtract {
  if (sel.startsWith('index:')) return { kind: 'index', index: Number(sel.slice(6)) };
  if (sel.startsWith('field:')) return { kind: 'field', field: sel.slice(6) };
  return { kind: 'direct' };
}

export async function buildFormVerifyRequest(
  spec: ModelSpec,
  fields: FormFields,
  bridge: ModelBridge,
): Promise<VerifyClaimRequest> {
  const args: JsonValue[] = spec.params.map((p) => parseParamRaw(p, fields.paramRaws[p.index] ?? ''));
  const evList = Object.entries(fields.evidenceRaws)
    .map(([k, v]) => ({ argIndex: Number(k), excerpt: v }))
    .filter((x) => x.excerpt.trim() !== '');
  const claim: NonNullable<VerifyClaimRequest['claims']>[number] = { modelId: spec.id, args };
  if (fields.expectedSel !== '') {
    claim.expectedConclusion = fields.expectedSel as Tri;
    claim.resultExtract = parseExtractSel(fields.extractSel);
  }
  if (evList.length > 0) claim.evidence = evList;

  if (fields.robOn) {
    const candidates = parseCandidates(fields.robCands);
    const rb = await bridge.run(spec.id, args);
    if (rb.status !== 'ok' || rb.result === undefined) {
      throw new Error(`无法计算稳健性基准结果：${rb.message || rb.status}`);
    }
    claim.robustness = { expectedResult: rb.result, vary: [{ argIndex: fields.robArg, candidates }] };
  }

  const req: VerifyClaimRequest = { format: 'rule-sandbox-verify', claims: [claim] };
  if (fields.materialText.trim()) req.caseMaterials = [{ id: 'material-1', title: '卷宗材料', text: fields.materialText }];
  return req;
}

export const ANSWER_PRESETS = [
  {
    key: 'ok',
    label: '✓ 只含真实原文引用（应全绿）',
    expectedOverall: 'verified',
    text: '法条原文：“行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定” “未经公布的，不得作为行政处罚的依据”。',
  },
  {
    key: 'fake-quote',
    label: '✗ 编造法条引文（应打回 rejected）',
    expectedOverall: 'rejected',
    text: '行政机关这样做违法，因为法律规定：“所有行政许可申请一律应当在十分钟内当场办结，不得收取任何费用”。',
  },
  {
    key: 'unverified-claim',
    label: '⚠ 引文真但夹带未核结论（只给 partial）',
    expectedOverall: 'partial',
    text: '条文规定：“行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定”。因此本案行政机关一定构成违法，法院应当判决赔偿申请人五十万元。',
  },
] as const;

export type JsonPresetKind = 'ok' | 'bad-model' | 'bad-quote';

export function exampleArgsForSpec(spec: ModelSpec): JsonValue[] {
  return spec.params.map((p) => (p.kind === 'tri' ? 'negated' : 25));
}

export function buildJsonExample(spec: ModelSpec, actualResult: JsonValue, kind: JsonPresetKind): VerifyClaimRequest {
  const args = exampleArgsForSpec(spec);
  const quoteText = kind === 'bad-quote' ? '所有许可申请都必须在十分钟之内处理完毕不得拖延' : spec.quote.slice(0, 30);
  return {
    format: 'rule-sandbox-verify',
    quotes: [{ text: quoteText, lawId: spec.lawId, article: spec.article }],
    claims: [{
      modelId: spec.id,
      args,
      ...(kind === 'bad-model'
        ? { expectedConclusion: actualResult === 'established' ? 'negated' : 'established' }
        : actualResult !== undefined ? { expectedResult: actualResult } : {}),
    }],
  };
}
