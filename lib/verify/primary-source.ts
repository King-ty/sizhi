import type { Reconstruction } from './types.ts';

/** Compact index states. The live check resolves the declaration again. */
const descriptions = {
  article: ['主条可定位', '自证时核对锁定原文，无需补交该主条。'],
  unnumbered: ['无条号原文可定位', '按同版唯一原文核对。'],
  attachment: ['决议附文可定位', '按决议所附条文核对，条号属于附文。'],
  preamble: ['序言段落可定位', '按序言原文与段落核对。'],
  amendment: ['独立修正案可定位', '核对修正案原条，不代替法律整合本。'],
  reconstructed: ['历史重建稿可定位', '依据锁定底本及修正材料重建，尚未与独立整合本核对。'],
  'missing-law': ['缺对应原文', '当前锁定语料尚未收录该法源。可试算，须待原文补齐后重建并重验。'],
  'missing-edition': ['缺同版原文', '已收录其他版本。可试算，须补齐声明版次，不能借用相近版本。'],
  'unknown-edition': ['声明版次不明', '可试算，须先核实模型声明的版本。'],
  'missing-article': ['缺对应条文', '可试算，须核对声明的条号及同版正文。'],
  'empty-body': ['条文正文为空', '锁定文件只有标题。可试算，须待正文补齐后重建并重验。'],
  ambiguous: ['主条定位不唯一', '可试算，须核对同版文件及重复的条文位置。'],
  'needs-quote': ['须核对同版引文', '请在 quotes 中提交含法名、版次及连续原文的同版引文。'],
} as const;

export type PrimaryKind = keyof typeof descriptions;
export type PrimarySource = {
  kind: PrimaryKind;
  status: 'located' | 'missing-law' | 'missing-edition' | 'unknown-edition' | 'missing-article' | 'empty-body' | 'ambiguous' | 'needs-quote';
  label: string; next: string;
};

export function primarySource(kind: PrimaryKind): PrimarySource {
  if (!Object.hasOwn(descriptions, kind)) throw new Error('未知的主条状态，请检查模型目录。');
  const [label, next] = descriptions[kind];
  switch (kind) {
    case 'article': case 'unnumbered': case 'attachment': case 'preamble': case 'amendment': case 'reconstructed':
      return { kind, label, next, status: 'located' };
    default: return { kind, label, next, status: kind };
  }
}

export function primaryDescription(source?: PrimarySource): string {
  return source ? source.label + '。' + source.next : '旧目录未登记主条状态，请更新资源后核对。';
}

export function provisionLabel(model: { article?: string; paragraph?: string; primarySource?: PrimarySource }): string {
  if (model.article && model.article !== '0') return '第 ' + model.article + ' 条';
  if (model.primarySource?.kind === 'preamble') return '序言第 ' + model.paragraph + ' 段';
  return model.primarySource?.kind === 'attachment' ? '决议附文' : '无条号';
}

export function describeReconstruction(r: Reconstruction): string {
  const show = (s: Reconstruction['base']) => s.edition + ' ' + s.file + ' SHA-256 ' + s.sha256;
  return ['历史重建稿，尚未与独立整合本核对。', '底本 ' + show(r.base),
    ...r.amendments.map(a => '修正材料 ' + show(a)), '重建脚本 SHA-256 ' + r.scriptSha256].join('\n\n');
}

export function modelQuoteLabel(model: { primarySource?: PrimarySource; quoteVerbatim?: boolean }) {
  if (model.primarySource?.kind === 'reconstructed') return '引文匹配重建稿';
  if (model.primarySource?.kind === 'amendment' || model.primarySource?.kind === 'preamble') return '引文逐字匹配独立文本';
  return model.quoteVerbatim ? '引文逐字' : '引文未标为逐字';
}
