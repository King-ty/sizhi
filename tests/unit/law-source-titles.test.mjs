import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isValidChineseLawTitle,
  buildLawTitleRegistries,
  loadUpstreamLawRegistries,
  resolveLawTitleForModel,
  resolveLawTitlesOrThrow,
  quoteVerbatimCorpusCandidates,
} from '../../scripts/law-source-titles.mjs';
import { IndexModelBridge } from '../../lib/bridge/index-model-bridge.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function fixtureRegistries(overrides = {}) {
  return buildLawTitleRegistries({
    nationalTitleMap: new Map([
      ['cn_04_043', '中华人民共和国行政许可法'],
      ['cn_02_035', '中华人民共和国立法法'],
      ['cn_03_007', '中华人民共和国公司法'],
    ]),
    nationalDirSet: new Set(['cn_04_043', 'cn_02_035', 'cn_03_007']),
    skeletonStatutes: [
      { law_id: 'cn_01_001', title_zh: '中华人民共和国宪法', short_title: '宪法' },
      { law_id: 'cn_03_001', title_zh: '中华人民共和国民法典', short_title: '民法典' },
      { law_id: 'cn_03_007', title_zh: '中华人民共和国公司法（骨架别名）', short_title: '公司法' },
    ],
    citationCorpora: {
      beneficial_ownership_measures: { law_id: 'beneficial_ownership_measures', title_zh: '受益所有人信息管理办法' },
      part_a: { law_id: 'civil_code', title_zh: '中华人民共和国民法典（第一编 总则）' },
      part_b: { law_id: 'civil_code', title_zh: '中华人民共和国民法典（第二编 物权）' },
    },
    adminRegLock: {
      instruments: [
        { official_match: { law_id: '1679', title: '中华人民共和国烟草专卖法实施条例' } },
        { official_match: { law_id: '610', title: '工伤保险条例' } },
      ],
    },
    identityLinks: [{ corpus_id: 'legislation_law', national_law_id: 'cn_02_035' }],
    ...overrides,
  });
}

test('lawTitle：.pending 直接用模型自带的 officialTitle，每个模型读各自绑定值，lawId 原值不改', () => {
  const reg = fixtureRegistries();
  const r1 = resolveLawTitleForModel({
    id: 'M.a', lawId: 'pending:moj-345', lawRegKind: 'pending', lawOfficialTitle: '中华人民共和国集会游行示威法实施条例',
  }, reg, {});
  assert.deepEqual(r1, { lawTitle: '中华人民共和国集会游行示威法实施条例', lawTitleSource: 'pending-officialTitle', lawRegKind: 'pending' });

  const a = resolveLawTitleForModel({ id: 'M.b', lawId: 'pending:k1', lawRegKind: 'pending', lawOfficialTitle: '标题版本甲' }, reg, {});
  const b = resolveLawTitleForModel({ id: 'M.c', lawId: 'pending:k1', lawRegKind: 'pending', lawOfficialTitle: '标题版本乙' }, reg, {});
  assert.equal(a.lawTitle, '标题版本甲');
  assert.equal(b.lawTitle, '标题版本乙');
});

test('lawTitle：.registered 按优先级走精确权威来源，已有 national 中文名不被覆盖，歧义 citation law_id 不乱选', () => {
  const reg = fixtureRegistries();
  const byNat = resolveLawTitleForModel({ id: 'M.1', lawId: 'cn_03_007', lawRegKind: 'registered' }, reg, {});
  assert.equal(byNat.lawTitle, '中华人民共和国公司法', 'national source.json title_zh 优先于骨架表');
  assert.equal(byNat.lawTitleSource, 'national-dir');

  const byLink = resolveLawTitleForModel({ id: 'M.2', lawId: 'legislation_law', lawRegKind: 'registered' }, reg, {});
  assert.deepEqual(byLink, { lawTitle: '中华人民共和国立法法', lawTitleSource: 'identity-link', lawRegKind: 'registered' });

  const xianfa = resolveLawTitleForModel({ id: 'M.3', lawId: 'cn_01_001', lawRegKind: 'registered' }, reg, {});
  assert.equal(xianfa.lawTitle, '中华人民共和国宪法');
  assert.equal(xianfa.lawTitleSource, 'skeleton');

  const byCitKey = resolveLawTitleForModel({ id: 'M.4', lawId: 'beneficial_ownership_measures', lawRegKind: 'registered' }, reg, {});
  assert.equal(byCitKey.lawTitle, '受益所有人信息管理办法');
  assert.equal(byCitKey.lawTitleSource, 'citation-key');

  const ambig = resolveLawTitleForModel({ id: 'M.5', lawId: 'civil_code', lawRegKind: 'registered' }, reg, {});
  assert.ok(ambig.error, 'civil_code 在 citation_index 对应 8 个分编标题，属于歧义 law_id，不得任取其一');

  const byLock = resolveLawTitleForModel({ id: 'M.6', lawId: '1679', lawRegKind: 'registered' }, reg, {});
  assert.deepEqual(byLock, { lawTitle: '中华人民共和国烟草专卖法实施条例', lawTitleSource: 'admin-lock', lawRegKind: 'registered' });
});

test('lawTitle：新不认识 lawId 一律 fail loud，绝不回退用编号冒充中文名；人工映射表可显式救援但须合法中文', () => {
  const reg = fixtureRegistries();
  const models = [
    { id: 'M.ok', lawId: 'cn_04_043', lawRegKind: 'registered' },
    { id: 'M.new1', lawId: 'cn_99_999', lawRegKind: 'registered', article: '3', quote: '示例法条片段文字' },
    { id: 'M.new2', lawId: 'cn_99_999', lawRegKind: 'registered', article: '4', quote: '另一段引文' },
  ];
  assert.throws(
    () => resolveLawTitlesOrThrow(models, reg, {}),
    (err) => {
      assert.match(err.message, /fail loud/);
      assert.match(err.message, /cn_99_999/);
      assert.match(err.message, /M\.new1/);
      assert.equal(err.message.includes('lawId="M.ok"'), false);
      return true;
    },
  );

  const rescued = resolveLawTitlesOrThrow(models, reg, { 'cn_99_999': '测试专用示例条例' });
  assert.equal(rescued.get('M.new1').lawTitle, '测试专用示例条例');
  assert.equal(rescued.get('M.new1').lawTitleSource, 'manual-override');

  assert.throws(
    () => resolveLawTitlesOrThrow(models, reg, { 'cn_99_999': 'pending:仍带前缀' }),
    /不是合法中文法名/,
  );
  assert.throws(
    () => resolveLawTitlesOrThrow(models, reg, { 'cn_99_999': 'Only English Code' }),
    /不是合法中文法名/,
  );
  assert.throws(
    () => resolveLawTitlesOrThrow([{ id: 'M.bad', lawId: '', lawRegKind: 'registered', typeSupported: true }], reg, {}),
    /fail loud/,
  );
});

test('lawTitle：config/upstream.json 的 lawTitles 人工表保持最小必要（任何条目都不能与上游自动来源重复）', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const subRoot = path.join(ROOT, cfg.submodulePath);
  const idx = parseModelsIndex(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/model-data/models-index.json'), 'utf8')));
  const dirs = new Set(Object.values(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/model-data/corpus-registry.json'), 'utf8')).laws.map((l) => l.key)));
  const natRoot = path.join(subRoot, 'corpus/national');
  const nationalTitleMap = new Map();
  for (const d of fs.readdirSync(natRoot).sort()) {
    const p = path.join(natRoot, d, 'source.json');
    if (!fs.existsSync(p)) continue;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const m = Array.isArray(j) ? j[0] : j;
    if (m && m.title_zh) nationalTitleMap.set(d, m.title_zh);
    dirs.add(d);
  }
  const reg = loadUpstreamLawRegistries(subRoot, nationalTitleMap, dirs);
  const overrides = cfg.lawTitles || {};

  for (const [k, v] of Object.entries(overrides)) {
    assert.ok(isValidChineseLawTitle(v), `lawTitles[${k}] 须为合法中文法名`);
    const autoOnly = resolveLawTitleForModel({ id: `probe.${k}`, lawId: k, lawRegKind: k.startsWith('pending:') ? 'pending' : 'registered' }, reg, {});
    assert.ok(autoOnly.error, `config/upstream.json lawTitles 中的 ${JSON.stringify(k)} 已能被上游自动来源解析，属于冗余人工映射，请从 lawTitles 删除以保持最小`);
  }

  for (const [lid, expected] of [
    ['cn_04_043', '中华人民共和国行政许可法'],
    ['cn_04_023', '中华人民共和国人民警察法'],
    ['cn_04_026', '中华人民共和国行政处罚法'],
    ['cn_02_043', '中华人民共和国监察法'],
    ['cn_03_007', '中华人民共和国公司法'],
  ]) {
    const r = resolveLawTitleForModel({ id: `probe.${lid}`, lawId: lid, lawRegKind: 'registered' }, reg, overrides);
    assert.equal(r.lawTitle, expected, `原有人工 lawTitles 键 ${lid} 在清空人工映射后仍须解析为相同中文名`);
    assert.notEqual(r.lawTitleSource, 'manual-override', `${lid} 必须由上游自动来源解析而非人工表`);
  }
  assert.ok(Array.isArray(idx.models) && idx.models.length > 0);
});

test('quoteVerbatim 语料候选目录：保留 lawId 直配优先，关联目录与唯一同名中文目录次之，pending 不乱配', () => {
  const reg = fixtureRegistries();
  const mLeg = { lawId: 'legislation_law', lawRegKind: 'registered' };
  assert.deepEqual(quoteVerbatimCorpusCandidates(mLeg, { lawTitle: '中华人民共和国立法法', lawRegKind: 'registered' }, reg), ['cn_02_035']);
  const mNat = { lawId: 'cn_04_043', lawRegKind: 'registered' };
  assert.deepEqual(quoteVerbatimCorpusCandidates(mNat, { lawTitle: '中华人民共和国行政许可法', lawRegKind: 'registered' }, reg), ['cn_04_043']);
  const mPend = { lawId: 'pending:x', lawRegKind: 'pending' };
  assert.deepEqual(quoteVerbatimCorpusCandidates(mPend, { lawTitle: '中华人民共和国行政许可法', lawRegKind: 'pending' }, reg), []);
});

test('真实构建的全库 models-index：全部 lawTitle 为合法中文，中文检索「宪法」「民法典」等真实命中且 getModelSpec 返回中文法名', async () => {
  const idxPath = path.join(ROOT, 'public/model-data/models-index.json');
  const idx = parseModelsIndex(JSON.parse(fs.readFileSync(idxPath, 'utf8')));
  const bad = idx.models.filter((m) => !isValidChineseLawTitle(m.lawTitle));
  assert.deepEqual(bad.slice(0, 5).map((m) => ({ id: m.id, lawId: m.lawId, lawTitle: m.lawTitle })), [], `存在 ${bad.length} 个非中文 lawTitle，禁止代号兜底`);

  const byLawIdTitle = (lid) => new Set(idx.models.filter((m) => m.lawId === lid).map((m) => m.lawTitle));
  assert.deepEqual([...byLawIdTitle('cn_01_001')], ['中华人民共和国宪法']);
  assert.deepEqual([...byLawIdTitle('cn_03_001')], ['中华人民共和国民法典']);
  assert.deepEqual([...byLawIdTitle('1679')], ['中华人民共和国烟草专卖法实施条例']);
  assert.deepEqual([...byLawIdTitle('1680')], ['中华人民共和国母婴保健法实施办法']);
  assert.deepEqual([...byLawIdTitle('1825')], ['民用建筑节能条例']);
  assert.deepEqual([...byLawIdTitle('513')], ['地震预报管理条例']);
  assert.deepEqual([...byLawIdTitle('610')], ['工伤保险条例']);

  const source = {
    async readJson(rel) {
      return JSON.parse(fs.readFileSync(path.join(ROOT, 'public', rel), 'utf8'));
    },
  };
  const bridge = new IndexModelBridge({ source });
  const xianfa = await bridge.listModels({ text: '宪法' });
  assert.ok(xianfa.length >= 1000, `搜「宪法」应命中至少 1000 个模型，实际 ${xianfa.length}`);
  assert.ok(xianfa.every((m) => m.lawTitle.includes('宪法')));
  const minfa = await bridge.listModels({ text: '民法典' });
  assert.ok(minfa.length >= 400, `搜「民法典」应命中至少 400 个模型，实际 ${minfa.length}`);
  const xingzheng = await bridge.listModels({ text: '行政许可' });
  assert.ok(xingzheng.length >= 16, `搜「行政许可」应至少命中原有 16 个行政许可法模型，实际 ${xingzheng.length}`);

  const spec = await bridge.getModelSpec(xianfa[0].id);
  assert.ok(spec.lawTitle.includes('宪法'), 'getModelSpec 返回的 spec.lawTitle 应为中文法名');
});
