#!/usr/bin/env node
// Generates verified demo stories & selfcheck example bundles from REAL WASM model runs + full corpus checks.
// All case materials are fictional. Output bundles are re-verified before writing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getNodeBridge, getNodeLogicEval, loadCorpusBundle, loadNodeCorpusResolver } from '../cli/node-runtime.mjs';
import { isTri } from '../lib/ir/eval.ts';
import { runSelfCheck } from '../lib/selfcheck/engine.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} article */
function baseArticleNum(article) {
  return String(article || '').split(/[_.]/)[0];
}

/**
 * @param {string} subRoot
 * @param {string} lawId
 */
function readCorpusMeta(subRoot, lawId) {
  const p = path.join(subRoot, 'corpus/national', lawId, 'source.json');
  if (!fs.existsSync(p)) return { title: lawId };
  /** @type {{title_zh?:string} | Array<{title_zh?:string}>} */
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const m = Array.isArray(j) ? j[0] : j;
  return { title: (m && m.title_zh) || lawId };
}

/**
 * @param {string} subRoot
 * @param {string} lawId
 * @param {string} article
 */
function readArticleText(subRoot, lawId, article) {
  const dir = path.join(subRoot, 'corpus/national', lawId, 'articles');
  const base = baseArticleNum(article);
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  const re = new RegExp(`^第0*${base}条\\.md$`);
  const hit = files.find((f) => re.test(f));
  return hit ? fs.readFileSync(path.join(dir, hit), 'utf8') : null;
}

/**
 * @param {string} fullText
 * @param {string} [preferredPrefix]
 */
function firstSentenceVerbatim(fullText, preferredPrefix) {
  if (preferredPrefix && fullText.includes(preferredPrefix)) return preferredPrefix;
  const bodyLines = fullText.split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  const joined = bodyLines.join('');
  const idx = joined.indexOf('。');
  const s = idx > 0 ? joined.slice(0, idx + 1) : joined.slice(0, 120);
  return s;
}

/** @param {{id:string,args:import('../lib/bridge/types.ts').JsonValue[]}} claim */
function buildSyntheticEvidence(claim) {
  /** @type {string[]} */
  const sentences = [];
  /** @type {import('../lib/selfcheck/types.ts').ClaimEvidenceInput[]} */
  const evidence = [];
  claim.args.forEach((val, argIndex) => {
    let s = '';
    if (val === null || val === 'undetermined') {
      s = `卷宗核查第 ${argIndex + 1} 栏说明：该项事实材料尚未收齐，现阶段如实列为待定。`;
      sentences.push(s);
      return;
    }
    if (val === 'established') {
      s = `卷宗核查表第 ${argIndex + 1} 栏记载：经核对相关凭证，该项事实成立。`;
    } else if (val === 'negated') {
      s = `卷宗核查表第 ${argIndex + 1} 栏记载：经核对相关凭证，该项事实不成立。`;
    } else if (typeof val === 'number') {
      s = `卷宗计期或数量台账第 ${argIndex + 1} 项记录写明：核定数值为 ${val}，与原始单据一致。`;
    } else {
      s = `卷宗登记第 ${argIndex + 1} 项内容记载为「${JSON.stringify(val)}」，经核对与登记原件一致。`;
    }
    sentences.push(s);
    evidence.push({ argIndex, excerpt: s, materialId: `mat_${claim.id}` });
  });
  return {
    material: { id: `mat_${claim.id}`, title: `虚构卷宗材料（${claim.id}）`, text: `以下为虚构测试卷宗汇总。\n${sentences.join('\n')}` },
    evidence,
  };
}

/**
 * @param {import('../lib/bridge/types.ts').ModelBridge} bridge
 * @param {import('../lib/bridge/types.ts').ModelSpec} m
 * @param {import('../lib/bridge/types.ts').JsonValue[]} args
 * @returns {Promise<import('../lib/selfcheck/types.ts').SelfCheckRequest>}
 */
async function makeBundleFromModel(bridge, m, args) {
  const rr = await bridge.run(m.id, args);
  if (rr.status !== 'ok') throw new Error(`模型 ${m.id} 试算失败：${rr.message}`);
  if (!isTri(rr.result)) throw new Error(`模型 ${m.id} 未返回三值`);
  const { evidence, material } = buildSyntheticEvidence({ ...m, args });
  const subRoot = path.join(ROOT, 'third_party/lean-cn-law');
  const lawMeta = readCorpusMeta(subRoot, m.lawId);
  const artText = readArticleText(subRoot, m.lawId, m.article);
  if (!artText) throw new Error(`找不到 ${m.id} 对应条文语料`);
  const snippet = firstSentenceVerbatim(artText);
  return {
    conclusion: rr.result,
    claims: [{
      id: 'c1',
      modelId: m.id,
      args,
      expectedResult: rr.result,
      evidence,
      expectedConclusion: rr.result,
    }],
    logic: { op: 'var', id: 'c1' },
    quotes: [{ lawTitle: lawMeta.title, article: baseArticleNum(m.article), text: snippet }],
    caseMaterials: [material],
  };
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const subRoot = path.join(ROOT, cfg.submodulePath);
  const bridge = await getNodeBridge('wasm', ROOT);
  const logicEval = getNodeLogicEval('wasm', ROOT);
  const corpus = loadCorpusBundle(ROOT);
  const corpusResolver = loadNodeCorpusResolver(ROOT);
  const deps = { bridge, logicEval, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit };

  /** @type {import('./bridge-types.ts').QaManifest} */
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const supported = manifest.models.filter((m) => m.supported === true);
  console.log(`[gen-stories] 当前 WASM 可算模型 ${supported.length} 个`);

  // ---- Story A: art42 time-limit rejection -> fix -> pass ----
  const m42 = supported.find((m) => m.id.endsWith('DecisionAndTimeLimits.art42GeneralTimeLimit'));
  if (!m42) throw new Error('未找到可算模型 art42GeneralTimeLimit');
  const r42 = await bridge.run(m42.id, [35, 'negated']);
  if (r42.status !== 'ok') throw new Error('art42 试算失败');
  const spec42 = await bridge.getModelSpec(m42.id);
  const subRootArt = readArticleText(subRoot, m42.lawId, m42.article);
  if (!subRootArt) throw new Error('找不到演示所需的第 42 条原文');
  const q42Good = firstSentenceVerbatim(subRootArt, '除可以当场作出行政许可决定的外，行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定。');

  const materialsA = [{
    id: 'mat-permit-1',
    title: '虚构行政许可卷宗核查摘录',
    text: '申请人于 2026 年 3 月 2 日收到虚构行政许可受理通知书（纯虚构案情）。经依法排除不计入期间后，卷宗计期台账载明：核定计期已达 35 个工作日。档案核查记录显示：未收到本机关负责人批准延长十日的批复。截至核查日，该机关尚未作出准予或不予许可的书面决定，也不存在当场作出决定的情形。',
  }];
  const evidenceA = [
    { argIndex: 0, excerpt: '核定计期已达 35 个工作日', materialId: 'mat-permit-1' },
    { argIndex: 1, excerpt: '未收到本机关负责人批准延长十日的批复', materialId: 'mat-permit-1' },
  ];
  const badBundle = {
    conclusion: 'negated',
    claims: [{ id: 'c1', modelId: m42.id, args: [35, 'negated'], expectedResult: 'negated', evidence: evidenceA }],
    logic: { op: 'var', id: 'c1' },
    quotes: [{ citation: '《中华人民共和国行政许可法》第四十三条', lawTitle: '中华人民共和国行政许可法', article: '43', text: q42Good }],
    caseMaterials: materialsA,
  };
  const goodBundle = {
    conclusion: 'established',
    claims: [{ id: 'c1', modelId: m42.id, args: [35, 'negated'], expectedResult: r42.result, evidence: evidenceA }],
    logic: { op: 'var', id: 'c1' },
    quotes: [{ citation: '《中华人民共和国行政许可法》第四十二条', lawTitle: '中华人民共和国行政许可法', article: '42', text: q42Good }],
    caseMaterials: materialsA,
  };

  const repBadA = await runSelfCheck(badBundle, deps);
  const repGoodA = await runSelfCheck(goodBundle, deps);
  if (repBadA.overall !== 'rejected') throw new Error('故事 A 初始包预期打回，实跑却为 pass');
  if (repGoodA.overall !== 'pass') throw new Error(`故事 A 修正包预期通过，实跑打回：${repGoodA.textDiagnostic.slice(0, 800)}`);
  const failedCodesA = [...new Set(repBadA.checks.filter((c) => !c.ok).map((c) => c.code))];
  console.log('[gen-stories] 故事 A 初始包失败项代码：', failedCodesA.join(', '), '修正包关键前提数：', repGoodA.keyFacts.critical.length);

  const criticalLinesA = repGoodA.keyFacts.critical.map((f) => `参数「${f.paramName}」（参数#${f.argIndex + 1}，当前值 ${JSON.stringify(f.value)}）改为未知后结论会变，其原话依据为「${f.excerpt}」`);
  const storyA = {
    id: 'story-reject-fix',
    title: '故事一：Agent 答错期限 → 打回重写 → 自证通过',
    summary: '用《行政许可法》第 42 条一般期限模型演示：Agent 把超期说成没超期且引错条号，司直用真实 Lean 模型和锁定语料打回并给出 help，Agent 修正后通过验证，再向用户说明关键前提。',
    kind: 'rejection-recovery',
    caseMaterials: materialsA,
    agentInitialAnswer: '「受理都过了一个多月、35 个工作日了，但行政许可法期限通常是四十五天，现在还没超期，机关不算违法。」——这段回答把一般期限与统一办理期限混淆，还漏核了延长批准条件。',
    fixNotes: [
      `① 模型真值核对打回：声称 expectedResult 为 "negated"，但原版 art42GeneralTimeLimit(35, 未批准延长) 实算为 "${String(r42.result)}"（模型口径：超过对应期限则「超期违反」成立）。按 help 将 expectedResult 改为实算值。`,
      '② 连接公式核对打回：logic 代入实算值得到 "established"，与结论 C="negated" 不符。将 conclusion 改为 "established"（超期违反成立）。',
      '③ 法条引文核对打回：原文出自第四十二条第一款，却被标成第四十三条（条号张冠李戴）。改回 citation 第四十二条并保留逐字原文。',
      '④ 卷宗证据锚点原本已全过（天数 35 在摘录数字中、延长批复原话逐字命中），保持不变。',
    ],
    finalAnswer: `在适用《中华人民共和国行政许可法》第 42 条第 1 款一般期限规则（排除当场作出决定、法律法规另有规定及统一/联合/集中办理特别期限等情形）的前提下：本案核定计期已达 35 个工作日且未经本机关负责人批准延长十日，已超过 20 个工作日一般期限，「超期违反」模型判断成立（实算为 ${String(r42.result)}）。`,
    keyPremiseNote: criticalLinesA.length > 0
      ? `以下关键前提一旦不实结论即改变，依据的卷宗原话为：${criticalLinesA.join('；')}。另需注意本模型不替代节假日日历核算与「法律、法规另有规定」等外部例外事实判断（口径说明：${(spec42.scopeNote ?? '').slice(0, 120)}…）。`
      : '本次消元未发现改变结论的额外关键前提，但仍需注意模型 scopeNote 的适用边界。',
    storyBundle1: badBundle,
    storyBundle4: goodBundle,
    manualPassBundle: goodBundle,
    manualRejectBundle: badBundle,
  };

  // ---- Story B: elimination with both irrelevant and critical ----
  const pool = supported.filter((m) =>
    m.result?.kind === 'tri'
    && m.id !== m42.id
    && (m.params || []).length >= 2
    && (m.params || []).length <= 4
    && m.params.filter((p) => p.kind === 'tri').length >= 2
    && m.params.every((p) => p.kind === 'tri' || p.kind === 'option-int' || p.kind === 'bool')
    && Boolean(m.quote),
  );
  console.log(`[gen-stories] 故事 B 候选模型池 ${pool.length} 个，开始用真实自证搜索含两类消元结果的组合…`);

  let foundB = null;
  let foundBundle1 = null;
  let foundReport1 = null;
  let foundBundle4 = null;

  const maxTry = Math.min(pool.length, 160);
  for (let idx = 0; idx < maxTry && !foundB; idx += 1) {
    const m = pool[Math.floor((idx * pool.length) / maxTry)];
    // Generate candidate arg vectors from tri assignments of tri params and small numbers for option-int.
    const triIdxs = m.params.map((p, i) => (p.kind === 'tri' ? i : -1)).filter((i) => i >= 0);
    const variants = [];
    const combosCount = Math.min(16, 2 ** triIdxs.length);
    for (let c = 0; c < combosCount; c += 1) {
      const args = m.params.map((p, i) => {
        if (p.kind === 'tri') {
          const bitPos = triIdxs.indexOf(i);
          return bitPos >= 0 && ((c >> bitPos) & 1) ? 'negated' : 'established';
        }
        if (p.kind === 'option-int') return (c % 3 === 0 ? 10 : c % 3 === 1 ? 0 : 30);
        return true;
      });
      variants.push(args);
    }
    for (const args of variants) {
      const cand = await makeBundleFromModel(bridge, m, args);
      const rep = await runSelfCheck(cand, deps);
      if (rep.overall === 'pass' && rep.keyFacts.irrelevant.length >= 1 && rep.keyFacts.critical.length >= 1) {
        // Demonstrate only one jointly tested omission, then verify the edited request independently.
        /** @param {import('../lib/selfcheck/types.ts').KeyFactItem[]} irrelevantItems */
        const tryMakeB4 = async (irrelevantItems) => {
          const b = structuredClone(cand);
          /** @type {Set<number>} */
          const touchedClaims = new Set();
          for (const it of irrelevantItems) {
            b.claims[0].args[it.argIndex] = it.unknownValue;
            touchedClaims.add(it.argIndex);
          }
          b.claims[0].evidence = (b.claims[0].evidence || []).filter((e) => !touchedClaims.has(e.argIndex));
          const rr2 = await bridge.run(m.id, b.claims[0].args);
          if (rr2.status !== 'ok' || !isTri(rr2.result)) return null;
          b.claims[0].expectedResult = rr2.result;
          b.claims[0].expectedConclusion = rr2.result;
          if (b.conclusion === 'undetermined') return null;
          const rep4 = await runSelfCheck(b, deps);
          return rep4.overall === 'pass' ? b : null;
        };
        const choice = rep.keyFacts.joint?.alternatives[0];
        if (!choice) continue;
        const b4 = await tryMakeB4(rep.keyFacts.irrelevant.filter(f => f.factId !== undefined && choice.omit.includes(f.factId)));
        if (b4) {
          foundB = m;
          foundBundle1 = cand;
          foundReport1 = rep;
          foundBundle4 = b4;
          break;
        }
      }
    }
  }

  if (!foundB || !foundReport1 || !foundBundle1 || !foundBundle4) throw new Error('未能在候选池中找到同时具有「单项缺失不影响结论」与「关键前提」且改未知后仍通过的模型组合');

  const criticalLinesB = foundReport1.keyFacts.critical.map((f) => `${f.paramName}（参数#${f.argIndex + 1}）当前值 ${JSON.stringify(f.value)}，卷宗原话「${f.excerpt}」`);
  const storyB = {
    id: 'story-elimination',
    title: '故事二：消元分辨「单项缺失不影响结论」与「关键前提」',
    summary: `用上游模型 ${foundB.lawTitle} 第 ${foundB.article} 条（${foundB.id.split('.').pop()}）演示：模型算通过后，把每个参数逐个改成未知再真跑模型与公式，再对多项共同缺失的情况进行重算，找出关键前提和可替代组合。`,
    kind: 'elimination',
    caseMaterials: foundBundle1.caseMaterials,
    agentInitialAnswer: `我想引用《${foundB.lawTitle}》第 ${foundB.article} 条的模型规则下结论，但不确定每个参数是不是都必须让人逐一核实——总不能把所有事实一股脑丢给当事人核对。`,
    fixNotes: [],
    finalAnswer: `在 ${foundB.id.split('.').pop()} 模型适用范围内，按当前核实的参数得到「${foundBundle1.conclusion}」。把演示中选定的组合改为未知后，模型和公式重算仍得到同一结论。请核对下列关键前提。`,
    keyPremiseNote: `请重点核对以下 ${foundReport1.keyFacts.critical.length} 项关键前提及其卷宗原话：${criticalLinesB.join('；')}。单项缺失不影响结论时，其他输入保持原值。请按已实算的组合判断能否共同省略。`,
    storyBundle1: foundBundle1,
    storyBundle4: foundBundle4,
    manualPassBundle: foundBundle1,
    manualRejectBundle: structuredClone(badBundle),
  };

  // Re-verify story B bundles one final time.
  const checkB1 = await runSelfCheck(storyB.storyBundle1, deps);
  const checkB4 = await runSelfCheck(storyB.storyBundle4, deps);
  if (checkB1.overall !== 'pass' || checkB4.overall !== 'pass' || checkB1.keyFacts.irrelevant.length < 1 || checkB1.keyFacts.critical.length < 1) {
    throw new Error('故事 B 最终校验未达标');
  }

  const tsContent = `// Auto-generated by scripts/gen-demo-stories.mjs from verified real WASM Lean runs. 案情与卷宗均为虚构。\nimport type { DemoStory } from '../lib/selfcheck/story-types.ts';\n\nexport const SELF_CHECK_STORIES: DemoStory[] = ${JSON.stringify([storyA, storyB], null, 2)};\n`;
  fs.writeFileSync(path.join(ROOT, 'web/selfcheck-demos.ts'), tsContent, 'utf8');

  const exDir = path.join(ROOT, 'skills/legal-verifier/examples');
  fs.mkdirSync(exDir, { recursive: true });
  fs.writeFileSync(path.join(exDir, 'selfcheck.example.json'), JSON.stringify(storyA.manualPassBundle, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(exDir, 'selfcheck.reject.example.json'), JSON.stringify(storyA.manualRejectBundle, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(exDir, 'selfcheck.elimination.example.json'), JSON.stringify(storyB.storyBundle1, null, 2) + '\n', 'utf8');
  fs.rmSync(path.join(exDir, 'claim.example.json'), { force: true });

  console.log(`[gen-stories] 已生成并实跑验证两个故事与示例文件。故事 B 模型：${foundB.id}，单项缺失不影响结论 ${checkB1.keyFacts.irrelevant.length} 项，关键前提 ${checkB1.keyFacts.critical.length} 项；第 4 步改未知方案：已联合核验的组合。`);
}

main().catch((e) => {
  console.error(`[gen-stories] 失败：${e?.stack || e?.message || e}`);
  process.exit(1);
});
