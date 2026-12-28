import type { LogicBuilderGraph } from './graph.ts';

export interface LogicPreset {
  key: string;
  title: string;
  description: string;
  rootLabel: string;
  graph: LogicBuilderGraph;
}

const PUB_MODEL = 'CnLaw.Semantics.AdministrativePenalty.SettingAuthority.publicationBar';
const OFFICER_MODEL = 'CnLaw.Semantics.AdministrativePenalty.InvestigationAndNotice.officerMark';

export const LOGIC_PRESETS: LogicPreset[] = [
  {
    key: 'pub-guard-switch',
    title: '预置 1：公布合规双要件组合（虚构开关演示）',
    description:
      '将「公布要件模型」与「复核确认常量开关」用「且」组合：初始两侧均成立，总结论为成立；把下方开关拨为「不成立」或修改公布模型参数，结论即由 Lean 实算翻转为不成立。所有案情数据均为虚构。',
    rootLabel: '组合结论（且 AND）',
    graph: {
      version: 1,
      rootNodeId: 'op-and',
      nodes: [
        { id: 'm-pub', kind: 'model', modelId: PUB_MODEL, args: ['negated'] },
        { id: 'c-confirm', kind: 'const', value: 'established' },
        { id: 'op-and', kind: 'logic', op: 'and' },
      ],
      edges: [
        { id: 'e-1', fromNodeId: 'm-pub', toNodeId: 'op-and', toSlot: 'args' },
        { id: 'e-2', fromNodeId: 'c-confirm', toNodeId: 'op-and', toSlot: 'args' },
      ],
    },
  },
  {
    key: 'sign-then-pub',
    title: '预置 2：法律条件句「如果已签章，则须已公布」（蕴含演示）',
    description:
      '前件 A 用「行政处罚法第52条 执法人员签名或盖章」模型（officerMark），后件 B 用「行政处罚法第5条 公布要件」模型（publicationBar），逻辑关系为「如果 A 则 B（蕴含 implies）」。初始 A 与 B 均为成立，结论成立；把后件 B 参数改为使其不成立（例如拨动公布模型参数），前件成立而后件不成立时结论翻转为不成立。案情参数均为虚构演示输入。',
    rootLabel: '蕴含总结论（如果 A 则 B）',
    graph: {
      version: 1,
      rootNodeId: 'op-imp',
      nodes: [
        { id: 'm-sign', kind: 'model', modelId: OFFICER_MODEL, args: ['negated', 'established'] },
        { id: 'm-pub2', kind: 'model', modelId: PUB_MODEL, args: ['negated'] },
        { id: 'op-imp', kind: 'logic', op: 'implies' },
      ],
      edges: [
        { id: 'e-a', fromNodeId: 'm-sign', toNodeId: 'op-imp', toSlot: 'a' },
        { id: 'e-b', fromNodeId: 'm-pub2', toNodeId: 'op-imp', toSlot: 'b' },
      ],
    },
  },
  {
    key: 'shared-pass',
    title: '预置 3：入场凭证与两条通道',
    description: '虚构场馆中普通和快速通道共用“会员卡或邀请函”。试着移除邀请函连线，选择只改快速通道，再核对两条通道的结论。',
    rootLabel: '是否可以入场',
    graph: {
      version: 1,
      rootNodeId: '入场',
      nodes: [
        { id: '会员卡', kind: 'const', value: 'negated' },
        { id: '邀请函', kind: 'const', value: 'established' },
        { id: '已预约', kind: 'const', value: 'established' },
        { id: '通行码', kind: 'const', value: 'established' },
        { id: '凭证', kind: 'logic', op: 'or' },
        { id: '普通通道', kind: 'logic', op: 'and' },
        { id: '快速通道', kind: 'logic', op: 'and' },
        { id: '入场', kind: 'logic', op: 'or' },
      ],
      edges: [
        { id: 'card', fromNodeId: '会员卡', toNodeId: '凭证', toSlot: 'args' },
        { id: 'invite', fromNodeId: '邀请函', toNodeId: '凭证', toSlot: 'args' },
        { id: 'normal', fromNodeId: '凭证', toNodeId: '普通通道', toSlot: 'args' },
        { id: 'fast', fromNodeId: '凭证', toNodeId: '快速通道', toSlot: 'args' },
        { id: 'reserve', fromNodeId: '已预约', toNodeId: '普通通道', toSlot: 'args' },
        { id: 'code', fromNodeId: '通行码', toNodeId: '快速通道', toSlot: 'args' },
        { id: 'regular', fromNodeId: '普通通道', toNodeId: '入场', toSlot: 'args' },
        { id: 'express', fromNodeId: '快速通道', toNodeId: '入场', toSlot: 'args' },
      ],
    },
  },
];
