import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyClaim, validateVerifyRequest } from '../../lib/verify/engine.ts';
import { normWs } from '../../lib/verify/text.ts';

const specA = {
  id: 'm.time', module: 'M', name: 'm.time', lawId: 'cn_x', edition: '2021-07-15', article: '42', paragraph: '1',
  quote: '办理时间不得超过四十五日。', conclusion: '测试', precomputeMode: 'sample', paramCount: 2, quoteVerified: true,
  quoteSourceFile: 'corpus/national/cn_x/articles/第042条.md',
  params: [
    { index: 0, name: 'days', typeLabel: 'Option Nat', kind: 'option-int' },
    { index: 1, name: 'ext', typeLabel: 'FactStatus', kind: 'tri' },
  ],
  result: { typeLabel: 'FactStatus', kind: 'tri' },
};

function fakeModelRun(days, ext) {
  if (days === null) return 'undetermined';
  if (days > 60) return 'established';
  if (ext === 'undetermined') return 'undetermined';
  const limit = ext === 'established' ? 60 : 45;
  return days > limit ? 'established' : 'negated';
}

function makeDeps(overrides = {}) {
  const bridge = {
    async getModelSpec(id) {
      if (id !== specA.id) throw new Error('not found');
      return specA;
    },
    async listModels() { return [specA]; },
    async run(id, args) {
      if (id !== specA.id) return { status: 'error', message: '未知模型', engine: 'wasm', exhaustive: false };
      return { status: 'ok', result: fakeModelRun(args[0], args[1]), engine: 'wasm', exhaustive: false };
    },
  };
  const corpus = {
    format: 'rule-sandbox-corpus-bundle',
    upstreamCommit: 'abc123',
    files: [
      { file: 'corpus/national/cn_x/articles/第042条.md', sha256: 'f'.repeat(64), lawId: 'cn_x', article: '42', text: '第四十二条 办理时间不得超过四十五日。' },
    ],
  };
  return { bridge, corpus, ...overrides };
}

const goodReq = () => ({
  format: 'rule-sandbox-verify',
  caseDate: '2024-05-01',
  caseMaterials: [{ id: 'doc1', title: '虚构办理记录', text: '本机关于4月1日受理申请，自受理之日起已办理六十五个工作日，记录附卷。' }],
  quotes: [{ text: '办理时间不得超过四十五日', lawId: 'cn_x', article: '42', edition: '2021-07-15' }],
  claims: [{
    modelId: 'm.time',
    args: [65, 'negated'],
    expectedConclusion: 'established',
    evidence: [{ argIndex: 0, excerpt: '已办理六十五个工作日' }],
    robustness: {
      expectedResult: 'established',
      vary: [{ argIndex: 1, candidates: ['negated'] }],
    },
  }],
});

test('verifyClaim 四类强核验全过返回 verified（三值稳健性由核验器补齐全域）', async () => {
  const rep = await verifyClaim(goodReq(), makeDeps());
  assert.equal(rep.overall, 'verified');
  assert.equal(rep.counts.fail, 0);
  assert.equal(rep.counts.pass, 4);
  assert.equal(rep.feedbackForAgent.length, 0);
  assert.equal(rep.evidenceChecks[0].anchorStrength, 'value-matched');
  assert.equal(rep.robustnessChecks[0].status, 'pass-exhaustive');
  assert.equal(rep.robustnessChecks[0].verifierExpanded, true);
});

test('引文编造、张冠李戴与版次不符均被拒绝并给出修正提示', async () => {
  const badQuote = goodReq();
  badQuote.quotes = [{ text: '办理时间不得超过六十日', lawId: 'cn_x', article: '42' }];
  const r1 = await verifyClaim(badQuote, makeDeps());
  assert.equal(r1.overall, 'rejected');
  assert.equal(r1.quoteChecks[0].reason, 'not-found-in-locked-corpus');
  assert.ok(r1.feedbackForAgent[0].includes('锁定原文'));

  const wrongArt = goodReq();
  wrongArt.quotes = [{ text: '办理时间不得超过四十五日', article: '43' }];
  const r2 = await verifyClaim(wrongArt, makeDeps());
  assert.equal(r2.quoteChecks[0].reason, 'article-mismatch');

  const wrongEd = goodReq();
  wrongEd.quotes = [{ text: '办理时间不得超过四十五日', edition: '2019-01-01' }];
  const r3 = await verifyClaim(wrongEd, makeDeps());
  assert.equal(r3.quoteChecks[0].reason, 'edition-mismatch');
});

test('模型结论与真值不符判 fail 并给出模型实际输出', async () => {
  const req = goodReq();
  req.claims[0].expectedConclusion = 'negated';
  const rep = await verifyClaim(req, makeDeps());
  assert.equal(rep.overall, 'rejected');
  assert.equal(rep.modelChecks[0].status, 'fail');
  assert.equal(rep.modelChecks[0].actualConclusion, 'established');
  assert.ok(rep.feedbackForAgent.some((s) => s.includes('模型结论核验未通过')));
});

test('证据摘录不在卷宗、过短或缺材料分别 fail / skipped', async () => {
  const fabricated = goodReq();
  fabricated.claims[0].evidence = [{ argIndex: 0, excerpt: '当事人承诺三十日内办结全部手续' }];
  const r1 = await verifyClaim(fabricated, makeDeps());
  assert.equal(r1.evidenceChecks[0].status, 'fail');
  assert.equal(r1.overall, 'rejected');

  const tooShort = goodReq();
  tooShort.claims[0].evidence = [{ argIndex: 0, excerpt: '受理' }];
  const r2 = await verifyClaim(tooShort, makeDeps());
  assert.equal(r2.evidenceChecks[0].status, 'fail');

  const noMat = goodReq();
  delete noMat.caseMaterials;
  const r3 = await verifyClaim(noMat, makeDeps());
  assert.equal(r3.evidenceChecks[0].status, 'skipped');
  assert.equal(r3.overall, 'partial');
});

test('稳健性核验：找到反例判 fail；未穷尽标 partial 绝不写已证明', async () => {
  const req = goodReq();
  req.claims[0].robustness = {
    expectedResult: 'negated',
    vary: [{ argIndex: 0, candidates: [10, 50, 70] }],
  };
  const rep = await verifyClaim(req, makeDeps());
  assert.equal(rep.robustnessChecks[0].status, 'fail');
  assert.deepEqual(rep.robustnessChecks[0].counterexample.args, [50, 'negated']);
  assert.equal(rep.robustnessChecks[0].counterexample.actualResult, 'established');

  const sampleReq = goodReq();
  sampleReq.claims[0].robustness = {
    expectedResult: 'negated',
    vary: [{ argIndex: 0, candidates: [0, 1, 2, 3, 4] }],
    maxCombos: 2,
  };
  const rep2 = await verifyClaim(sampleReq, makeDeps());
  assert.equal(rep2.robustnessChecks[0].status, 'partial');
  assert.equal(rep2.robustnessChecks[0].exhaustive, false);
  assert.equal(rep2.overall, 'partial');
});

test('案件日期早于模型版次给出时间效力提示；bad format 拒绝', async () => {
  const req = goodReq();
  req.caseDate = '2020-01-01';
  const rep = await verifyClaim(req, makeDeps());
  assert.equal(rep.temporalWarnings.length, 1);
  assert.match(rep.temporalWarnings[0].message, /早于模型语料版次/);

  assert.throws(() => validateVerifyRequest({ format: 'other' }), /format/);
  assert.throws(() => validateVerifyRequest({ format: 'rule-sandbox-verify' }), /至少提供一项/);
  assert.equal(normWs('第 四十二条　'), '第四十二条');
});
