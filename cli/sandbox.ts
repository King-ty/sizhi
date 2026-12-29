// Thin CLI shell reusing lib/ core and ModelBridge via Node type stripping.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StaticRunner } from '../lib/bridge/static-runner.ts';
import { conflictLabels, runCollisionBatch } from '../lib/collide/engine.ts';
import { generateCandidateBindings } from '../lib/collide/candidates.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(ROOT, 'qa-data');

function makeBridge() {
  return new StaticRunner({
    manifestUrl: path.join(dataDir, 'manifest.json'),
    fetchJson: async (url) => JSON.parse(fs.readFileSync(url, 'utf8')),
  });
}

type Batch = Parameters<typeof runCollisionBatch>;
function builtInCollisionDemos(): Array<{
  id: string; label: string; expectConflict: boolean; expectMinConflicts: number; rule: Batch[0]; mapping: Batch[1];
}> {
  const m41 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art41NationalEffect';
  const m17 = 'CnLaw.Semantics.AdministrativePenalty.SettingAuthority.ordinaryPower';
  return [
    {
      id: 'conflict-drop-condition',
      label: '虚构示例1（故意漏掉一个条件）：只凭条件一 x1 就认定许可全国有效',
      expectConflict: true,
      expectMinConflicts: 1,
      rule: {
        format: 'rule-sandbox-rule', id: 'demo1', title: '虚构示例：只看条件一就认定许可全国有效',
        vars: [{ id: 'x1', label: '由法律或行政法规设定', type: 'tri' }, { id: 'x2', label: '无地域限制', type: 'tri' }],
        when: [{ kind: 'var', name: 'x1' }], unless: [], then: 'established', effectKind: 'permission',
        sourceNote: '纯虚构测试草案',
      },
      mapping: { modelId: m41, bindings: [{ argIndex: 0, source: 'var', varId: 'x1' }, { argIndex: 1, source: 'var', varId: 'x2' }], resultExtract: { kind: 'direct' } },
    },
    {
      id: 'consistent-same-logic',
      label: '虚构示例2（无冲突对照）：两条件同时满足才认定许可全国有效',
      expectConflict: false,
      expectMinConflicts: 0,
      rule: {
        format: 'rule-sandbox-rule', id: 'demo2', title: '虚构示例：两条件同时满足才认定许可全国有效',
        vars: [{ id: 'x1', label: '由法律或行政法规设定', type: 'tri' }, { id: 'x2', label: '无地域限制', type: 'tri' }],
        when: [{ kind: 'var', name: 'x1' }, { kind: 'var', name: 'x2' }], unless: [], then: 'established', effectKind: 'permission',
        sourceNote: '纯虚构测试草案',
      },
      mapping: { modelId: m41, bindings: [{ argIndex: 0, source: 'var', varId: 'x1' }, { argIndex: 1, source: 'var', varId: 'x2' }], resultExtract: { kind: 'direct' } },
    },
    {
      id: 'conflict-extra-condition',
      label: '虚构示例3（冲突加码）：多叠加一个额外条件与设置权模型对撞',
      expectConflict: true,
      expectMinConflicts: 1,
      rule: {
        format: 'rule-sandbox-rule', id: 'demo3', title: '虚构示例：在普通实施职权上额外加码一个条件',
        vars: [{ id: 'x1', label: '条件一', type: 'tri' }, { id: 'x2', label: '条件二', type: 'tri' }, { id: 'x3', label: '额外条件', type: 'tri' }],
        when: [{ kind: 'var', name: 'x1' }, { kind: 'var', name: 'x3' }], unless: [], then: 'established', effectKind: 'duty',
        sourceNote: '纯虚构测试草案',
      },
      mapping: { modelId: m17, bindings: [{ argIndex: 0, source: 'var', varId: 'x1' }, { argIndex: 1, source: 'var', varId: 'x2' }, { argIndex: 2, source: 'const', constValue: 'established' }], resultExtract: { kind: 'direct' } },
    },
  ];
}

async function runBuiltInCollisionDemos(asJson: boolean, mode: Batch[4]) {
  const bridge = makeBridge();
  const results = [];
  for (const d of builtInCollisionDemos()) {
    const gen = generateCandidateBindings(d.rule.vars, 20_000);
    const summary = await runCollisionBatch(d.rule, d.mapping, bridge, gen.bindings, mode, { isExhaustive: gen.exhaustive });
    const ok = d.expectConflict ? summary.conflictCount >= d.expectMinConflicts : summary.conflictCount === 0;
    results.push({
      id: d.id,
      label: d.label,
      expectConflict: d.expectConflict,
      ok,
      evidenceLevel: summary.evidenceLevel,
      testedCount: summary.testedCount,
      conflictMode: summary.conflictMode,
      relationCounts: summary.relationCounts,
      otherDifferences: summary.otherDifferences,
      differenceCount: summary.differenceCount,
      oppositeCount: summary.oppositeCount,
      conflictCount: summary.conflictCount,
      sampleCases: summary.cases.slice(0, 3),
    });
    if (!asJson) {
      console.log(`${ok ? '✓' : '✗'} ${d.label}`);
      console.log(`   ${conflictLabels[mode]}，相反 ${summary.oppositeCount}，草案更确定 ${summary.relationCounts['more-certain']}，草案更不确定 ${summary.relationCounts['less-certain']}`);
      console.log(`   证据等级：${summary.evidenceLevel}｜测试 ${summary.testedCount} 组｜冲突 ${summary.conflictCount} 处`);
      if (summary.cases[0]) {
        const c = summary.cases[0];
        console.log(`   首个反例：输入 ${JSON.stringify(c.input)}，模型参数 ${JSON.stringify(c.modelArgs)}，草案=${c.draftConclusion}，模型=${c.modelConclusion}`);
      }
    }
  }
  if (asJson) console.log(JSON.stringify({ examples: results }, null, 2));
  const allOk = results.every((r) => r.ok);
  if (!allOk) process.exit(1);
}

const argv = process.argv.slice(2);
const cmd = argv.find((a) => !a.startsWith('--')) || 'help';
const rest = argv.filter((a) => !a.startsWith('--'));
const textArgs = rest.slice(1);

if (cmd === 'list') {
  const list = await makeBridge().listModels({ text: textArgs.join(' ') || undefined });
  for (const m of list) console.log(`${m.id}\t${m.lawTitle} 第${m.article}条\t${m.precomputeMode}`);
  console.log(`共 ${list.length} 个模型`);
} else if (cmd === 'show' && rest[1]) {
  const spec = await makeBridge().getModelSpec(rest[1]);
  console.log(spec.quote);
  console.log(`conclusion: ${spec.conclusion}`);
} else if (cmd === 'collide') {
  await runBuiltInCollisionDemos(argv.includes('--json'), argv.includes('--strict-equivalence') ? 'strict-equivalence' : 'both-opposite');
} else {
  console.log('用法：node --experimental-strip-types cli/sandbox.mjs list [关键词] | show <modelId> | collide [--json] [--strict-equivalence]');
}
