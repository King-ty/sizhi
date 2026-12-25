import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyClaim } from '../../lib/verify/engine.ts';
import { verifyAgentAnswer } from '../../lib/verify/answer.ts';
import { ANSWER_PRESETS, PRESET_MODEL_ID } from '../../lib/verify/presets.ts';
import { chineseToInt, extractNumbersFromText } from '../../lib/verify/numbers.ts';
import { getNodeBridge, loadCorpusBundle, loadNodeCorpusResolver } from '../../cli/node-runtime.mjs';

const bridge = await getNodeBridge('wasm');
const corpus = loadCorpusBundle();
const corpusResolver = loadNodeCorpusResolver();
const deps = { bridge, corpus, corpusResolver };

test('中文数字解析与摘录数字提取准确', () => {
  assert.equal(chineseToInt('十'), 10);
  assert.equal(chineseToInt('十五'), 15);
  assert.equal(chineseToInt('二十'), 20);
  assert.equal(chineseToInt('四十二'), 42);
  assert.equal(chineseToInt('一百零五'), 105);
  assert.equal(chineseToInt('二百三十'), 230);
  assert.equal(chineseToInt('abc'), null);
  assert.deepEqual(extractNumbersFromText('办理已达二十五个工作日'), [25]);
});

test('抗刷绿①：贴材料里真实存在但与参数数值无关的原话不能拿证据强绿', async () => {
  const rep = await verifyClaim({
    format: 'rule-sandbox-verify',
    caseMaterials: [{ id: 'm', text: '本机关于4月1日依法受理申请，材料共三页存档备查。' }],
    claims: [{
      modelId: PRESET_MODEL_ID,
      args: [35, 'negated'],
      expectedConclusion: 'established',
      evidence: [{ argIndex: 0, excerpt: '本机关于4月1日依法受理申请' }],
    }],
  }, deps);
  assert.equal(rep.modelChecks[0].status, 'pass');
  assert.equal(rep.evidenceChecks[0].status, 'partial');
  assert.equal(rep.evidenceChecks[0].foundInMaterial, true);
  assert.equal(rep.evidenceChecks[0].anchorStrength, 'number-mismatch');
  assert.notEqual(rep.overall, 'verified');
});

test('抗刷绿②：三值参数证据只定位原文语义未核，记 partial 不进全绿', async () => {
  const rep = await verifyClaim({
    format: 'rule-sandbox-verify',
    caseMaterials: [{ id: 'm', text: '材料载明：经本行政机关负责人批准延长办理期限十日。' }],
    claims: [{
      modelId: PRESET_MODEL_ID,
      args: [25, 'established'],
      expectedConclusion: 'negated',
      evidence: [{ argIndex: 1, excerpt: '经本行政机关负责人批准延长办理期限十日' }],
    }],
  }, deps);
  assert.equal(rep.evidenceChecks[0].status, 'partial');
  assert.equal(rep.evidenceChecks[0].anchorStrength, 'text-present-only');
  assert.equal(rep.overall, 'partial');
});

test('抗刷绿③：数值 vary 单候选或窄候选全一致均不给全域通过；三值自动补齐后才给', async () => {
  const single = await verifyClaim({
    format: 'rule-sandbox-verify',
    claims: [{
      modelId: PRESET_MODEL_ID,
      args: [35, 'negated'],
      expectedConclusion: 'established',
      robustness: { expectedResult: 'established', vary: [{ argIndex: 0, candidates: [35] }] },
    }],
  }, deps);
  assert.equal(single.robustnessChecks[0].status, 'partial');
  assert.equal(single.overall, 'partial');

  const numPoints = await verifyClaim({
    format: 'rule-sandbox-verify',
    claims: [{
      modelId: PRESET_MODEL_ID,
      args: [35, 'negated'],
      expectedConclusion: 'established',
      robustness: { expectedResult: 'established', vary: [{ argIndex: 0, candidates: [31, 35, 40] }] },
    }],
  }, deps);
  assert.equal(numPoints.robustnessChecks[0].status, 'partial');
  assert.equal(numPoints.robustnessChecks[0].exhaustive, false);
  assert.equal(numPoints.overall, 'partial');

  const triAuto = await verifyClaim({
    format: 'rule-sandbox-verify',
    claims: [{
      modelId: PRESET_MODEL_ID,
      args: [35, 'negated'],
      expectedConclusion: 'established',
      robustness: { expectedResult: 'established', vary: [{ argIndex: 1, candidates: ['negated'] }] },
    }],
  }, deps);
  assert.equal(triAuto.robustnessChecks[0].status, 'pass-exhaustive');
  assert.equal(triAuto.robustnessChecks[0].verifierExpanded, true);
  assert.equal(triAuto.overall, 'verified');
});

test('防选择性提交：verifyAgentAnswer 与 ANSWER_PRESETS 三种结果全部符合标签', async () => {
  for (const p of ANSWER_PRESETS) {
    const rep = await verifyAgentAnswer(p.text, deps);
    assert.equal(rep.overall, p.expectedOverall, `预设 ${p.key}: ${JSON.stringify(rep.feedbackForAgent)}`);
  }
  const part = await verifyAgentAnswer(ANSWER_PRESETS[2].text, deps);
  assert.equal(part.answerSummary.failedQuoteCount, 0);
  assert.ok(part.answerSummary.verifiedQuoteCount >= 1);
  assert.ok(part.answerSummary.estimatedUnverifiedClaimSentences >= 1);
  assert.ok(part.answerSummary.unverifiedClaimSentencesPreview.length >= 1);
});

test('全语料分包覆盖与中文法名/中文条号直核（含整法文件内条号定位）', async () => {
  assert.ok(corpusResolver.registry.laws.length >= 400);
  const allFiles = await corpusResolver.searchAllPacks();
  assert.ok(allFiles.length >= 20000);

  const t10 = '建立劳动关系，应当订立书面劳动合同';
  const ok = await verifyClaim({ format: 'rule-sandbox-verify', quotes: [{ citation: '《劳动合同法》第十条', text: t10 }] }, deps);
  assert.equal(ok.overall, 'verified');
  assert.equal(ok.quoteChecks[0].matchedArticle, '10');
  assert.equal(ok.quoteChecks[0].matchedLawTitle, '中华人民共和国劳动合同法');

  const wrongArt = await verifyClaim({ format: 'rule-sandbox-verify', quotes: [{ citation: '《劳动合同法》第十一条', text: t10 }] }, deps);
  assert.equal(wrongArt.quoteChecks[0].status, 'fail');
  assert.equal(wrongArt.quoteChecks[0].reason, 'article-mismatch');
  assert.equal(wrongArt.quoteChecks[0].matchedArticle, '10');

  const chineseArt = await verifyClaim({ format: 'rule-sandbox-verify', quotes: [{ lawTitle: '劳动合同法', article: '第十条', text: t10 }] }, deps);
  assert.equal(chineseArt.overall, 'verified');

  const noLaw = await verifyClaim({ format: 'rule-sandbox-verify', quotes: [{ lawTitle: '这部虚构法律根本不存在', text: t10 }] }, deps);
  assert.equal(noLaw.quoteChecks[0].reason, 'law-not-in-corpus');

  const deep = await verifyClaim({ format: 'rule-sandbox-verify', quotes: [{ text: t10 }] }, deps);
  assert.equal(deep.overall, 'verified', 'Node 全库深度检索应命中');
});
