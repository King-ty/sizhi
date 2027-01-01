import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSelfCheck, validateSelfCheckRequest, extractClaimTriValue } from '../../lib/selfcheck/engine.ts';
import { formatDiagnosticText } from '../../lib/selfcheck/diagnostic.ts';
import { getNodeBridge, getNodeLogicEval, loadCorpusBundle, loadNodeCorpusResolver } from '../../cli/node-runtime.mjs';
import { generateSchemaSamples, validateArgsAgainstSchema } from '../../scripts/schema-samples.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EX_DIR = path.join(ROOT, 'skills/legal-verifier/examples');

let cachedDeps = null;
async function getDeps() {
  if (!cachedDeps) {
    const bridge = await getNodeBridge('wasm', ROOT);
    const logicEval = getNodeLogicEval('wasm', ROOT);
    cachedDeps = {
      bridge,
      logicEval,
      corpus: loadCorpusBundle(ROOT),
      corpusResolver: loadNodeCorpusResolver(ROOT),
    };
  }
  return cachedDeps;
}

function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(EX_DIR, name), 'utf8'));
}

function assertConsistency(report) {
  assert.ok(report.overall === 'pass' || report.overall === 'rejected', 'overall 只允许 pass/rejected');
  assert.equal(report.overall === 'pass', report.stats.failed === 0, 'pass 当且仅当失败项为 0');
  assert.match(report.reportHash, /^[0-9a-f]{64}$/, 'reportHash 必须为 64 位小写十六进制');
  assert.equal(report.reproducibility.upstreamCommit, report.upstreamCommit, 'reproducibility.upstreamCommit 与报告一致');
  assert.equal(typeof report.reproducibility.corpusContentHash, 'string');
  assert.ok(report.reproducibility.corpusContentHash.length === 64, 'corpusContentHash 为 SHA-256 hex');
  assert.ok(report.reproducibility.modelOutputs && typeof report.reproducibility.modelOutputs === 'object', 'reproducibility.modelOutputs 存在');
  assert.equal('evidenceType' in report.checks[0] || 'executionStatus' in report, false, '不加 B1/B2 字段');
  assert.ok(report.textDiagnostic.includes(report.reportHash), 'textDiagnostic 包含 reportHash 指纹');
  assert.equal(report.textDiagnostic, formatDiagnosticText(report), 'textDiagnostic 必须由同一报告纯函数生成');
  assert.ok(report.textDiagnostic.includes('↳'), 'textDiagnostic 必须含 ↳ 定位');
  assert.ok(report.textDiagnostic.includes('note:'), 'textDiagnostic 必须含 note 区');
  for (const c of report.checks) {
    assert.equal(typeof c.help, 'string');
    assert.ok(c.reason.length > 0, `check ${c.code} reason 非空`);
    assert.ok(report.textDiagnostic.includes(c.reason), `textDiagnostic 包含 reason：${c.reason.slice(0, 30)}`);
    assert.ok(report.textDiagnostic.includes(c.help), `textDiagnostic 包含 help：${c.help.slice(0, 30)}`);
    if (!c.ok) assert.ok(c.help.length >= 8, `失败项 help 为可操作长说明：${c.code}`);
  }
}

test('Lean 编译代码 evalLogic 三值真值表、implies/cmp/extract 在 WASM 与原生一致', async () => {
  const wLogic = getNodeLogicEval('wasm', ROOT);
  const nLogic = getNodeLogicEval('native', ROOT);
  const tri = ['established', 'undetermined', 'negated'];
  const andExpected = {
    'established,established': 'established',
    'established,undetermined': 'undetermined',
    'established,negated': 'negated',
    'undetermined,undetermined': 'undetermined',
    'undetermined,negated': 'negated',
    'negated,negated': 'negated',
  };
  for (const a of tri) {
    for (const b of tri) {
      const results = { x: a, y: b };
      const cases = [
        [{ op: 'and', args: [{ op: 'var', id: 'x' }, { op: 'var', id: 'y' }] }, andExpected[`${a},${b}`]],
        [{ op: 'implies', a: { op: 'var', id: 'x' }, b: { op: 'var', id: 'y' } }, null],
        [{ op: 'cmp', cmpOp: '<', a: { op: 'var', id: 'x' }, b: { op: 'var', id: 'y' } }, null],
      ];
      for (const [logic, expected] of cases) {
        const w = await wLogic(logic, results);
        const n = await nLogic(logic, results);
        assert.equal(w, n, 'WASM 与原生 Lean 公式求值器结果一致');
        if (expected) assert.equal(w, expected, `and(${a},${b})`);
      }
    }
  }
  assert.equal(await wLogic({ op: 'and', args: [{ op: 'var', id: 's', extract: { field: 'violated' } }, { op: 'not', arg: { op: 'lit', value: 'negated' } }] }, { s: { violated: 'established' } }), 'established');
  assert.equal(await wLogic({ op: 'var', id: 'arr', extract: { index: 1 } }, { arr: ['negated', 'established'] }), 'established');
  assert.equal(await wLogic({ op: 'var', id: 'b' }, { b: true }), 'established');
});

test('判据 B 静态口径：supported ≥200、法律 ≥8、每模型 ≥5 条 schema 合法样本', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const supported = manifest.models.filter((m) => m.supported === true);
  const laws = new Set(supported.map((m) => m.lawId).filter(Boolean));
  assert.ok(supported.length >= 200, `supported=${supported.length} 应 ≥200`);
  assert.ok(laws.size >= 8, `覆盖法律 ${laws.size} 应 ≥8`);

  const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/verification-vectors.json'), 'utf8'));
  const vByModel = new Map();
  for (const v of vectors) {
    if (!vByModel.has(v.modelId)) vByModel.set(v.modelId, []);
    vByModel.get(v.modelId).push(v);
  }
  for (const m of supported) {
    assert.ok((vByModel.get(m.id) || []).length >= 5, `${m.id} 向量数应 ≥5`);
  }

  const step = Math.max(1, Math.floor(supported.length / 200));
  let checked = 0;
  for (let i = 0; i < supported.length; i += step) {
    const m = supported[i];
    const samples = generateSchemaSamples(m, 8);
    assert.ok(samples.length >= 5);
    for (const sv of samples) {
      assert.equal(validateArgsAgainstSchema(m.params, sv.args), null, `${m.id} 样本须符合 schema`);
    }
    checked += 1;
  }
  assert.ok(checked >= 200);
});

test('通过包实跑 pass、双格式一致；消元结果用独立重算复核属实', async () => {
  const deps = await getDeps();
  const passReq = loadJson('selfcheck.example.json');
  const rep = await runSelfCheck(passReq, deps);
  assert.equal(rep.overall, 'pass', rep.textDiagnostic.slice(0, 1000));
  assertConsistency(rep);

  const elimReq = loadJson('selfcheck.elimination.example.json');
  const repE = await runSelfCheck(elimReq, deps);
  assert.equal(repE.overall, 'pass', repE.textDiagnostic.slice(0, 1000));
  assertConsistency(repE);
  assert.ok(repE.keyFacts.irrelevant.length >= 1, '消元样例含无需核对项');
  assert.ok(repE.keyFacts.critical.length >= 1, '消元样例含关键前提');

  for (const f of repE.keyFacts.critical) {
    assert.ok(f.excerpt.length > 0, '关键前提附原话');
    assert.ok(elimReq.caseMaterials.some((m) => m.id === f.materialId && m.text.includes(f.excerpt)), '关键前提原话逐字来自对应卷宗材料');
  }

  // Independent cross-check of first irrelevant and first critical classification via real runs.
  for (const f of [repE.keyFacts.irrelevant[0]]) {
    const claimIdx = elimReq.claims.findIndex((c) => c.id === f.claimId);
    const args2 = elimReq.claims[claimIdx].args.map((v, i) => (i === f.argIndex ? f.unknownValue : v));
    const rr = await deps.bridge.run(elimReq.claims[claimIdx].modelId, args2);
    assert.equal(rr.status, 'ok');
    const results = Object.fromEntries(await Promise.all(elimReq.claims.map(async (c) => [c.id, (await deps.bridge.run(c.modelId, c.args)).result])));
    results[f.claimId] = rr.result;
    const lc = await deps.logicEval(elimReq.logic, results);
    assert.equal(lc, repE.computedConclusion, '无需核对项独立重算后结论确实不变');
  }
  {
    const f = repE.keyFacts.critical[0];
    const claimIdx = elimReq.claims.findIndex((c) => c.id === f.claimId);
    const args2 = elimReq.claims[claimIdx].args.map((v, i) => (i === f.argIndex ? f.unknownValue : v));
    const rr = await deps.bridge.run(elimReq.claims[claimIdx].modelId, args2);
    assert.equal(rr.status, 'ok');
    const results = {};
    for (const c of elimReq.claims) results[c.id] = (await deps.bridge.run(c.modelId, c.args)).result;
    results[f.claimId] = rr.result;
    const lc = await deps.logicEval(elimReq.logic, results);
    assert.notEqual(lc, repE.computedConclusion, '关键前提独立重算后结论确实改变');
  }
});

test('四类打回条件逐项触发、undetermined 结论永不通过、help 可操作且双格式一致', async () => {
  const deps = await getDeps();
  const base = loadJson('selfcheck.example.json');

  // 1. model-truth fail
  {
    const r = structuredClone(base);
    r.claims[0].expectedResult = r.claims[0].expectedResult === 'established' ? 'negated' : 'established';
    const rep = await runSelfCheck(r, deps);
    assert.equal(rep.overall, 'rejected');
    assert.ok(rep.checks.some((c) => c.code === 'model-truth' && !c.ok));
    assert.ok(!rep.checks.some((c) => c.code === 'model-truth' && c.ok === false && !c.help));
    assertConsistency(rep);
  }

  // 2. logic-entailment fail (C mismatch) and undetermined never pass
  {
    const r = structuredClone(base);
    r.conclusion = r.conclusion === 'established' ? 'negated' : 'established';
    const rep = await runSelfCheck(r, deps);
    assert.equal(rep.overall, 'rejected');
    assert.ok(rep.checks.some((c) => c.code === 'logic-entailment' && !c.ok));
    assertConsistency(rep);

    const u = structuredClone(base);
    u.conclusion = 'undetermined';
    u.logic = { op: 'lit', value: 'undetermined' };
    const repU = await runSelfCheck(u, deps);
    assert.equal(repU.overall, 'rejected', 'undetermined 不得算作成立');
    assert.ok(repU.checks.some((c) => c.code === 'logic-entailment' && !c.ok));
  }

  // 3. quote-verbatim fail (wrong article number despite verbatim text)
  {
    const r = structuredClone(base);
    const q = r.quotes[0];
    const wrongArt = String(Number(q.article || String(q.citation || '').replace(/[^0-9]/g, '') || '42') + 1);
    r.quotes = [{ lawTitle: q.lawTitle || '中华人民共和国行政许可法', article: wrongArt, text: q.text }];
    const rep = await runSelfCheck(r, deps);
    assert.equal(rep.overall, 'rejected');
    assert.ok(rep.checks.some((c) => c.code === 'quote-verbatim' && !c.ok && /条|引文/.test(c.help)));
    assertConsistency(rep);

    const empty = structuredClone(base);
    empty.quotes = [];
    const repEmpty = await runSelfCheck(empty, deps);
    assert.equal(repEmpty.overall, 'pass');
    assert.ok(repEmpty.checks.some((c) => c.code === 'quote-verbatim' && c.ok && c.origin === 'automatic'));
  }

  // 4. evidence-anchor fail variants (missing, short, fabricated, numeric mismatch) + unknown exemption pass
  {
    const missing = structuredClone(base);
    const claim = missing.claims[0];
    const nonUnknownIdx = claim.args.findIndex((v) => v !== null && v !== 'undetermined');
    claim.evidence = (claim.evidence || []).filter((e) => e.argIndex !== nonUnknownIdx);
    const repM = await runSelfCheck(missing, deps);
    assert.equal(repM.overall, 'rejected');
    assert.ok(repM.checks.some((c) => c.code === 'evidence-anchor' && !c.ok));
    assertConsistency(repM);

    const shortE = structuredClone(base);
    shortE.claims[0].evidence = (shortE.claims[0].evidence || []).map((e, i) => (i === 0 ? { ...e, excerpt: '短' } : e));
    const repS = await runSelfCheck(shortE, deps);
    assert.equal(repS.overall, 'rejected');
    assert.ok(repS.checks.some((c) => c.code === 'evidence-anchor' && !c.ok));

    const fakeE = structuredClone(base);
    fakeE.claims[0].evidence = (fakeE.claims[0].evidence || []).map((e, i) => (i === 0 ? { ...e, excerpt: '这句原话完全是编造的，绝对不可能出现在卷宗原文中。' } : e));
    const repF = await runSelfCheck(fakeE, deps);
    assert.equal(repF.overall, 'rejected');
    assert.ok(repF.checks.some((c) => c.code === 'evidence-anchor' && !c.ok));

    // Targeted numeric mismatch using art42 model and two clean materials.
    const mId = base.claims[0].modelId;
    const rr = await deps.bridge.run(mId, [35, 'negated']);
    assert.equal(rr.status, 'ok');
    const q = base.quotes[0];
    const numBad = {
      conclusion: 'established',
      claims: [{
        id: 'n1',
        modelId: mId,
        args: [35, 'negated'],
        expectedResult: rr.result,
        evidence: [
          { argIndex: 0, excerpt: '卷宗核查记录显示受理后经过了很多个工作日但此处没有写明数字', materialId: 'm-num' },
          { argIndex: 1, excerpt: '档案室确认未收到负责人批准延长十日的书面批复文件', materialId: 'm-num' },
        ],
      }],
      logic: { op: 'var', id: 'n1' },
      quotes: [q],
      caseMaterials: [{ id: 'm-num', text: '档案材料：卷宗核查记录显示受理后经过了很多个工作日但此处没有写明数字；档案室确认未收到负责人批准延长十日的书面批复文件。' }],
    };
    const repNum = await runSelfCheck(numBad, deps);
    assert.equal(repNum.overall, 'rejected');
    assert.ok(repNum.checks.some((c) => c.code === 'evidence-anchor' && !c.ok && /数字|数值/.test(c.reason)));

    // Chinese numeral in excerpt passes numeric matching (三十五 → 35).
    const cnNum = structuredClone(numBad);
    cnNum.claims[0].evidence[0].excerpt = '核定计期已达三十五个工作日且未超期说法有误';
    cnNum.caseMaterials = [{ id: 'm-num', text: `台账原文：核定计期已达三十五个工作日且未超期说法有误；档案室确认未收到负责人批准延长十日的书面批复文件。` }];
    const repCn = await runSelfCheck(cnNum, deps);
    assert.ok(!repCn.checks.some((c) => c.code === 'evidence-anchor' && !c.ok), repCn.textDiagnostic.slice(0, 800));

    // Unknown param undetermined/null exempt from excerpt requirement; formula stays established via lit or.
    const unk = {
      conclusion: 'established',
      claims: [{
        id: 'u1',
        modelId: mId,
        args: [null, 'undetermined'],
        expectedResult: (await deps.bridge.run(mId, [null, 'undetermined'])).result,
      }],
      logic: { op: 'or', args: [{ op: 'var', id: 'u1' }, { op: 'lit', value: 'established' }] },
      quotes: [q],
      caseMaterials: [{ id: 'm-u', text: '本材料只用于格式测试占位，未知参数不需要原话摘录。' }],
    };
    // logic 为 or(lit established) 恒真，即使引文 q 未改，模型值与 C 可能一致也可能不一致；这里只看 evidence-anchor 全过。
    const repUnk = await runSelfCheck(unk, deps);
    assert.ok(repUnk.checks.filter((c) => c.code === 'evidence-anchor').every((c) => c.ok), '未知参数豁免原话证据且 evidence 项全部 ok');
  }

  assert.throws(() => validateSelfCheckRequest({ conclusion: 'bad', claims: [], logic: {}, quotes: [] }), /conclusion/);
});

test('代码中不再存在关键词计数核验或旧关键词工具逻辑', () => {
  const roots = ['lib', 'web', 'cli'];
  const banned = ['CLAIM_KEYWORDS', 'verifyAgentAnswer', 'legal_verify_answer_text', 'verifyClaim'];
  const hits = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(rel);
      else if (/\.(ts|tsx|mjs)$/.test(ent.name)) {
        const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        for (const b of banned) if (text.includes(b)) hits.push(`${rel}: ${b}`);
      }
    }
  }
  for (const r of roots) walk(r);
  assert.deepEqual(hits, [], `禁用关键词残留：${hits.join(', ')}`);
});

test('新类型接入：含 enum 参数的可算模型自证可 pass，篡改声称后被打回 rejected', async () => {
  const deps = await getDeps();
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const candidates = (manifest.models || []).filter((m) =>
    m.supported === true && m.result && m.result.kind === 'tri' && Array.isArray(m.params)
    && m.params.length >= 1 && m.params.length <= 4 && m.params.some((p) => p.kind === 'enum'),
  );
  assert.ok(candidates.length > 0, '应存在含 enum 参数且返回三值的可算模型');

  const matText = '虚构卷宗核查台账记载：本案相关事实已逐项核对并登记在案，承办人员核对签名确认无误，记录完整可查。';
  const baseExcerpt = '本案相关事实已逐项核对';
  let passedOnce = false;

  for (const m of candidates.slice(0, 150)) {
    const samples = generateSchemaSamples(m, 8);
    for (const sv of samples) {
      const r = await deps.bridge.run(m.id, sv.args);
      if (r.status !== 'ok' || r.result !== 'established') continue;
      const evidence = m.params
        .map((_, idx) => ({ argIndex: idx, excerpt: baseExcerpt, materialId: 'mat-enum-1' }));
      const req = {
        conclusion: 'established',
        claims: [{
          id: 'c1', modelId: m.id, args: sv.args,
          expectedResult: 'established', expectedConclusion: 'established', evidence,
        }],
        logic: { op: 'var', id: 'c1' },
        quotes: [],
        caseMaterials: [{ id: 'mat-enum-1', title: '虚构核查台账', text: matText }],
      };
      const rep = await runSelfCheck(req, deps);
      assert.equal(rep.overall, 'pass', `enum 参数模型 ${m.id} 真实参数自证应通过：${rep.textDiagnostic}`);
      assertConsistency(rep);

      const badReq = structuredClone(req);
      badReq.claims[0].expectedResult = 'negated';
      badReq.claims[0].expectedConclusion = 'negated';
      const repBad = await runSelfCheck(badReq, deps);
      assert.equal(repBad.overall, 'rejected', '篡改 expectedResult/expectedConclusion 后必须被打回');
      assertConsistency(repBad);
      passedOnce = true;
      break;
    }
    if (passedOnce) break;
  }
  assert.ok(passedOnce, '至少应找到一个能以 established 通过的 enum 参数模型完成自证闭环');
});

const NC_MAT_ID = 'mat-new-class-1';
const NC_EXCERPT = '本案相关事实已逐项核对';
const NC_BASE_TEXT = '虚构卷宗核查台账记载：本案相关事实已逐项核对并登记在案，承办人员核对签名确认无误，记录完整可查。';
function ncEvidence(args, params) {
  const excerpts = [];
  const evidence = [];
  args.forEach((val, idx) => {
    if (typeof val === 'number' && Number.isFinite(val)) {
      const suffix = { none: '', yuan: '元整', fen: '分钱', day: '日', workday: '个工作日', hour: '小时', month: '个月' };
      const ex = `经核定登记数值为${val}${suffix[params[idx].unit] ?? ''}`;
      excerpts.push(ex);
      evidence.push({ argIndex: idx, excerpt: ex, materialId: NC_MAT_ID });
    } else {
      excerpts.push(NC_EXCERPT);
      evidence.push({ argIndex: idx, excerpt: NC_EXCERPT, materialId: NC_MAT_ID });
    }
  });
  const text = NC_BASE_TEXT + [...new Set(excerpts)].map((e) => `${e}。`).join('');
  // The introductory sentence repeats the generic fact. Cite its separate
  // entry explicitly so this fixture keeps exercising the model signature.
  for (const ev of evidence) {
    const start = text.lastIndexOf(ev.excerpt);
    ev.span = { start, end: start + ev.excerpt.length };
  }
  return { text, evidence };
}

function hasNegNumber(args) {
  return args.some((v) => typeof v === 'number' && v < 0);
}

function ncBuildReq(m, args, rResult, extract) {
  const { text, evidence } = ncEvidence(args, m.params);
  const triVal = extractClaimTriValue(rResult, extract);
  const claim = {
    id: 'c1', modelId: m.id, args,
    expectedResult: structuredClone(rResult),
    expectedConclusion: triVal,
    evidence,
  };
  if (extract) claim.extract = extract;
  const logic = extract ? { op: 'var', id: 'c1', extract } : { op: 'var', id: 'c1' };
  return {
    conclusion: triVal,
    claims: [claim],
    logic,
    quotes: [],
    caseMaterials: [{ id: NC_MAT_ID, title: '虚构核查台账', text }],
  };
}

function ncExtractOptions(m) {
  const opts = [];
  if (m.result && m.result.kind === 'tri') opts.push(undefined);
  if (m.result && typeof m.result.triField === 'string' && m.result.triField) opts.push({ field: m.result.triField });
  for (const f of (m.result && m.result.triFields) || []) {
    if (typeof f === 'string' && !opts.some((o) => o && o.field === f)) opts.push({ field: f });
  }
  if (opts.length === 0) opts.push(undefined);
  return opts;
}

async function assertNcPassAndReject(req, label) {
  const deps = await getDeps();
  const rep = await runSelfCheck(req, deps);
  assert.equal(rep.overall, 'pass', `${label} 自证应通过：${rep.textDiagnostic}`);
  assert.ok(rep.checks.some(c => c.origin === 'automatic' && c.modelIds.includes(req.claims[0].modelId)));
  assertConsistency(rep);

  const bad = structuredClone(req);
  bad.conclusion = bad.conclusion === 'established' ? 'negated' : 'established';
  bad.claims[0].expectedConclusion = bad.conclusion;
  const repBad = await runSelfCheck(bad, deps);
  assert.equal(repBad.overall, 'rejected', `${label} 篡改声称后必须 rejected`);
  assertConsistency(repBad);
}

test('全库目录 100% 可算：catalog 无 supported:false 且 manifest 数与全库一致', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/catalog.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  assert.ok(catalog.totalModels >= 24503, `catalog 总数 ${catalog.totalModels}`);
  assert.equal(catalog.supportedCount, catalog.totalModels, 'supportedCount 应等于 totalModels');
  assert.equal(catalog.models.filter((m) => m.supported === false).length, 0, 'catalog 中 supported:false 必须为 0');
  assert.equal(manifest.models.length, catalog.totalModels, 'manifest 可算模型数应等于全库总数');
});

test('新类型接入①：Subtype 白名单参数模型自证可 pass，篡改声称后 rejected', async () => {
  const deps = await getDeps();
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const candidates = (manifest.models || []).filter((m) =>
    m.supported === true && Array.isArray(m.params) && m.params.length >= 1 && m.params.length <= 6
    && m.params.some((p) => (p.kind === 'enum' && p.typeLabel === 'SubtypeEnum') || (Array.isArray(p.allowedNumbers) && p.allowedNumbers.length > 0)),
  );
  assert.ok(candidates.length > 0, '应存在含 Subtype 白名单参数的可算模型');
  let done = false;
  for (const m of candidates.slice(0, 120)) {
    for (const sv of generateSchemaSamples(m, 8)) {
      if (hasNegNumber(sv.args)) continue;
      const r = await deps.bridge.run(m.id, sv.args);
      if (r.status !== 'ok') continue;
      for (const ex of ncExtractOptions(m)) {
        const tv = extractClaimTriValue(r.result, ex);
        if (tv !== 'established' && tv !== 'negated') continue;
        await assertNcPassAndReject(ncBuildReq(m, sv.args, r.result, ex), `Subtype 模型 ${m.id}`);
        done = true;
        break;
      }
      if (done) break;
    }
    if (done) break;
  }
  assert.ok(done, '至少一个 Subtype 白名单参数模型完成 pass + rejected 自证');
});

test('新类型接入②：Prop 输出判定三值模型（art50Model 罚款区间）按输入区分真假且自证闭环', async () => {
  const deps = await getDeps();
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const art50 = (manifest.models || []).find((m) => m.id === 'CnLaw.Semantics.FilmIndustry.art50Model' && m.supported === true);
  assert.ok(art50, 'art50Model 应为可算模型');
  assert.equal(art50.result.kind, 'tri');
  assert.equal(art50.result.fromProp, true);

  const inputPairs = [
    [6000000, 20000000], [20000000, 6000000], [100, 100], [1000000, 5000000],
    [50000000, 1000000], [0, 0], [10000000, 30000000], [80000000, 2000000],
  ];
  let estPair = null;
  let negPair = null;
  let estRes = null;
  for (const args of inputPairs) {
    const r = await deps.bridge.run(art50.id, args);
    assert.equal(r.status, 'ok');
    if (r.result === 'established' && !estPair) { estPair = args; estRes = r.result; }
    if (r.result === 'negated' && !negPair) negPair = args;
  }
  assert.ok(estPair && negPair, 'art50Model 对不同输入应真实产出 established 与 negated 两种判定');
  await assertNcPassAndReject(ncBuildReq(art50, estPair, estRes, undefined), 'art50Model Prop 判定');

  const swapped = ncBuildReq(art50, negPair, estRes, undefined);
  const repSwap = await runSelfCheck(swapped, deps);
  assert.equal(repSwap.overall, 'rejected', '换成结论为 negated 的输入但仍声称 established 必须打回');
});

test('新类型接入③：返回 Candidate 点求值模型自证可 pass，篡改结论与结果后 rejected', async () => {
  const deps = await getDeps();
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const candidates = (manifest.models || []).filter((m) =>
    m.supported === true && m.result && m.result.kind === 'struct'
    && Array.isArray(m.result.fields) && m.result.fields.some((f) => f === 'holds' || f === 'applies' || f === 'violated'),
  );
  assert.ok(candidates.length > 0, '应存在含 holds/applies 等字段的 Candidate 结构返回模型');
  let done = false;
  for (const m of candidates.slice(0, 200)) {
    const fieldsToTry = [...new Set(['violated', 'holds', 'applies', ...(m.result.triFields || [])])]
      .filter((f) => m.result.fields.includes(f));
    for (const sv of generateSchemaSamples(m, 8)) {
      if (hasNegNumber(sv.args)) continue;
      const r = await deps.bridge.run(m.id, sv.args);
      if (r.status !== 'ok') continue;
      for (const field of fieldsToTry) {
        const ex = { field };
        const tv = extractClaimTriValue(r.result, ex);
        if (tv !== 'established' && tv !== 'negated') continue;
        const req = ncBuildReq(m, sv.args, r.result, ex);
        await assertNcPassAndReject(req, `Candidate 点求值模型 ${m.id} 字段 ${field}`);

        const badField = structuredClone(req);
        badField.claims[0].expectedResult = { ...badField.claims[0].expectedResult, [field]: 'undetermined' };
        const repBadField = await runSelfCheck(badField, deps);
        assert.equal(repBadField.overall, 'rejected', '篡改模型结果字段值后必须 rejected');
        done = true;
        break;
      }
      if (done) break;
    }
    if (done) break;
  }
  assert.ok(done, '至少一个 Candidate 点求值模型完成 pass + rejected 自证');
});

test('新类型接入④：fn-expr 函数参数模型传合法 JSON 公式通过、篡改公式使结论不符或篡改声称被打回', async () => {
  const deps = await getDeps();
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const candidates = (manifest.models || []).filter((m) =>
    m.supported === true && Array.isArray(m.params) && m.params.some((p) => p.kind === 'fn-expr'),
  );
  assert.ok(candidates.length > 0, '应存在含 fn-expr 参数的可算模型');

  function formulaPool(p) {
    const rk = p.ret && p.ret.kind;
    if (rk === 'tri') {
      return [
        { op: 'lit', value: 'established' },
        { op: 'lit', value: 'negated' },
        { op: 'not', arg: { op: 'lit', value: 'negated' } },
      ];
    }
    if (rk === 'bool') return [{ op: 'lit', value: true }, { op: 'lit', value: false }];
    if (rk === 'enum' && Array.isArray(p.ret.values) && p.ret.values.length >= 2) {
      return [{ op: 'lit', value: p.ret.values[0] }, { op: 'lit', value: p.ret.values[p.ret.values.length - 1] }];
    }
    return [{ op: 'lit', value: 0 }, { op: 'lit', value: 1 }, { op: 'lit', value: 10 }];
  }

  let done = false;
  for (const m of candidates.slice(0, 250)) {
    const fi = m.params.findIndex((p) => p.kind === 'fn-expr');
    const pool = formulaPool(m.params[fi]);
    for (const sv of generateSchemaSamples(m, 8)) {
      if (hasNegNumber(sv.args)) continue;
      const runs = [];
      for (const f of pool) {
        const args = sv.args.map((a, idx) => (idx === fi ? structuredClone(f) : a));
        const r = await deps.bridge.run(m.id, args);
        if (r.status === 'ok') runs.push({ formula: f, args, result: r.result });
      }
      for (let i = 0; i < runs.length && !done; i += 1) {
        for (let j = 0; j < runs.length && !done; j += 1) {
          if (i === j) continue;
          if (JSON.stringify(runs[i].result) === JSON.stringify(runs[j].result)) continue;
          for (const ex of ncExtractOptions(m)) {
            const tv = extractClaimTriValue(runs[i].result, ex);
            if (tv !== 'established' && tv !== 'negated') continue;
            const req = ncBuildReq(m, runs[i].args, runs[i].result, ex);
            await assertNcPassAndReject(req, `fn-expr 模型 ${m.id}`);

            const tamperFormula = structuredClone(req);
            tamperFormula.claims[0].args = runs[j].args.map((a, idx) => (idx === fi ? structuredClone(runs[j].formula) : structuredClone(runs[i].args[idx])));
            const repTf = await runSelfCheck(tamperFormula, deps);
            assert.equal(repTf.overall, 'rejected', '篡改 fn-expr 公式使模型结果与声称不符时必须 rejected');
            assertConsistency(repTf);
            done = true;
            break;
          }
        }
      }
      if (done) break;
    }
    if (done) break;
  }
  assert.ok(done, '至少一个 fn-expr 模型完成公式驱动结果变化验证与 pass/rejected 闭环');
});

test('docs/bridge-mapping.md 内 JSON 示例块均通过真实 schema 校验与 WASM 现场真算', async () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/bridge-mapping.md'), 'utf8');
  const mStart = doc.indexOf('<!-- DOC_EXAMPLES_START -->');
  const mEnd = doc.indexOf('<!-- DOC_EXAMPLES_END -->');
  assert.ok(mStart >= 0 && mEnd > mStart, 'bridge-mapping.md 应包含 DOC_EXAMPLES 示例标记区');
  const section = doc.slice(mStart, mEnd);
  const blocks = [...section.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.ok(blocks.length >= 4, `示例块数量应 ≥4（实得 ${blocks.length}）`);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-data/manifest.json'), 'utf8'));
  const byId = new Map(manifest.models.map((m) => [m.id, m]));
  const deps = await getDeps();
  for (const ex of blocks) {
    assert.equal(typeof ex.modelId, 'string');
    assert.ok(Array.isArray(ex.args));
    const spec = byId.get(ex.modelId);
    assert.ok(spec && spec.supported === true, `示例模型 ${ex.modelId} 应为 supported:true`);
    assert.equal(validateArgsAgainstSchema(spec.params, ex.args), null, `示例模型 ${ex.modelId} args 应通过 schema 校验`);
    const r = await deps.bridge.run(ex.modelId, ex.args);
    assert.equal(r.status, 'ok', `示例模型 ${ex.modelId} args 经 WASM 真算应返回 status=ok`);
  }
});
