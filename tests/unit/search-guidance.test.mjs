import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ScanSearchEngine } from '../../lib/search/scan-engine.ts';
import { FTS5_DDL_VERSION, SqliteFts5Engine } from '../../lib/search/sqlite-fts5-engine.ts';
import { computeSearchGuidance, applySearchGuidance, parseLawBasisPack } from '../../lib/search/guidance.ts';
import { loadLawBasisPack, clearLawBasisPackCache, LawBasisPackUnavailableError } from '../../adapters/law-basis-pack.ts';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { sha256Hex } from '../../lib/selfcheck/sha256.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

function makeWirePack() {
  return {
    format: 'sizhi-law-basis-pack',
    version: 1,
    upstreamCommit: 'test-commit',
    laws: [
      {
        lawTitle: '虚构安全管理条例',
        normLevel: 'adminRegulation',
        normLevelSource: 'admin-lock',
        statutoryBasis: [
          {
            targetTitle: '虚构安全法',
            clause: '根据《虚构安全法》的规定，制定本条例',
            suggestedCall: { query: '责任', lawTitle: '虚构安全法', exactLawTitle: true, scope: 'all' },
          },
        ],
      },
      {
        lawTitle: '虚构处罚实施办法',
        normLevel: 'departmentalRule',
        normLevelSource: 'manifest.norm_level',
        statutoryBasis: [
          {
            targetTitle: '中华人民共和国行政处罚法',
            clause: '根据《中华人民共和国行政处罚法》，制定本办法',
            suggestedCall: { query: '从轻', lawTitle: '中华人民共和国行政处罚法', exactLawTitle: true, scope: 'all' },
          },
        ],
      },
      {
        lawTitle: '虚构司法解释规则',
        normLevel: 'judicialInterpretation',
        normLevelSource: 'manifest.norm_level',
        statutoryBasis: [],
      },
      {
        lawTitle: '虚构国家法',
        normLevel: 'nationalLaw',
        normLevelSource: 'manifest.norm_level',
        statutoryBasis: [],
      },
    ],
    stats: {
      totalInstrumentsInLock: 10,
      instrumentsWithStatutoryBasis: 2,
      matchedLawTitles: 2,
      conflictSkippedLawTitles: 0,
      lawTitlesWithStatutoryBasis: 2,
      modelsCoveredByStatutoryBasis: 5,
      statutoryBasisLinks: 2,
      followupResolvedLinks: 2,
      nonNationalLawNormLevelLawTitles: 3,
    },
  };
}

const fakeRes = (overrides = {}) => ({
  engine: 'scan',
  query: '测试',
  scope: 'all',
  articleHits: [],
  modelHits: [],
  stats: { scannedRecords: 1, matchedRecords: 0 },
  ...overrides,
});

test('parseLawBasisPack：合法包解析为索引，拒绝坏 format/version/重复 lawTitle/非法 suggestedCall', () => {
  const idx = parseLawBasisPack(makeWirePack());
  assert.equal(idx.upstreamCommit, 'test-commit');
  assert.equal(idx.byLawTitle.size, 4);
  assert.equal(idx.byLawTitle.get('虚构安全管理条例').statutoryBasis[0].suggestedCall.lawTitle, '虚构安全法');

  assert.throws(() => parseLawBasisPack({ ...makeWirePack(), format: 'bad' }), /元信息不匹配/);
  assert.throws(() => parseLawBasisPack({ ...makeWirePack(), version: 99 }), /元信息不匹配/);
  const dup = makeWirePack();
  dup.laws.push({ ...dup.laws[0] });
  assert.throws(() => parseLawBasisPack(dup), /重复 lawTitle/);
  const badSc = makeWirePack();
  badSc.laws[0].statutoryBasis[0].suggestedCall = { query: '' };
  assert.throws(() => parseLawBasisPack(badSc), /suggestedCall/);
});

test('applySearchGuidance：默认带 guidance 数组，includeGuidance=false 原样返回且不写 guidance 键', () => {
  const pack = parseLawBasisPack(makeWirePack());
  const res = fakeRes({ query: '不可抗力' });
  const off = applySearchGuidance({ query: '不可抗力', includeGuidance: false }, res, pack);
  assert.strictEqual(off, res, '关闭时应直接返回原响应引用');
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'guidance'), false);

  const def = applySearchGuidance({ query: '不可抗力' }, res, pack);
  assert.notStrictEqual(def, res);
  assert.ok(Array.isArray(def.guidance));
  assert.equal(def.guidance.length, 0, '无场景命中且无来源时 guidance 为空数组');
  assert.deepEqual(res, fakeRes({ query: '不可抗力' }), '原响应不得被原地修改');
});

test('computeSearchGuidance：A 层附原句与 suggestedCall，A 已覆盖母法时去重 B 场景，非法律位阶提醒无补查参数，pack 缺失优雅降级', () => {
  const pack = parseLawBasisPack(makeWirePack());
  // A 层与场景规则同指《行政处罚法》：A 保留、B 去重，但同 query 中的「许可」场景不受影响
  const g = computeSearchGuidance({
    query: '处罚 许可',
    lawTitle: '虚构处罚实施办法',
    articleHits: [],
    modelHits: [{ lawTitle: '虚构处罚实施办法' }],
    pack,
  });
  const aItems = g.filter((x) => x.kind === 'statutory-basis');
  assert.equal(aItems.length, 1);
  assert.equal(aItems[0].targetLawTitle, '中华人民共和国行政处罚法');
  assert.ok(aItems[0].clause.includes('制定本办法'));
  assert.equal(aItems[0].suggestedCall.exactLawTitle, true);
  assert.equal(g.some((x) => x.kind === 'scenario' && x.targetLawTitle === '中华人民共和国行政处罚法'), false, 'A 已覆盖同母法时 B 场景须去重');
  assert.ok(g.some((x) => x.kind === 'scenario' && x.targetLawTitle === '中华人民共和国行政许可法'), '其他场景提示仍保留');
  const nl = g.filter((x) => x.kind === 'non-law-level');
  assert.equal(nl.length, 1, '非法律层级汇总提醒最多一条');
  assert.ok(nl[0].note.includes('departmentalRule'));
  assert.equal(nl[0].suggestedCall, undefined);

  // nationalLaw 不触发 non-law-level；缺 target 语料时不给 suggestedCall 并在 note 说明
  const pack2 = makeWirePack();
  pack2.laws[0].statutoryBasis[0] = { targetTitle: '虚构未收录母法', clause: '根据《虚构未收录母法》制定本条例' };
  pack2.laws[0].statutoryBasis.push({ targetTitle: '虚构国家法', clause: '参照《虚构国家法》' });
  const idx2 = parseLawBasisPack(pack2);
  const g2 = computeSearchGuidance({ query: '普通词', lawTitle: '虚构国家法', articleHits: [{ lawTitle: '虚构国家法' }], modelHits: [], pack: idx2 });
  assert.equal(g2.filter((x) => x.kind === 'statutory-basis').length, 0, '虚构国家法自身无 statutoryBasis');
  const g2b = computeSearchGuidance({ query: '普通词', articleHits: [{ lawTitle: '虚构安全管理条例' }], modelHits: [], pack: idx2 });
  assert.equal(g2b.filter((x) => x.kind === 'statutory-basis').length, 2);
  assert.equal(g2.some((x) => x.kind === 'non-law-level'), false, 'nationalLaw 不计入非法律层级提醒');
  const noSc = g2b.find((x) => x.targetLawTitle === '虚构未收录母法');
  assert.equal(noSc.suggestedCall, undefined);
  assert.ok(noSc.note.includes('未以该独立法名收录'));

  // pack = null 降级：只保留场景兜底
  const degraded = computeSearchGuidance({ query: '查封', lawTitle: '虚构安全管理条例', articleHits: [], modelHits: [], pack: null });
  assert.ok(degraded.length > 0 && degraded.every((x) => x.kind === 'scenario'));
});

test('exactLawTitle 过滤：scan 与 sqlite-fts5 引擎都只保留精确法名、排除实施条例，缺 lawTitle 明确报错', async () => {
  const scan = new ScanSearchEngine({
    articles: [
      { ref: 'a1', lawTitle: '虚构道路交通安全法', article: '1', edition: '2024', text: '第一条 虚构道路通行安全一般规定。' },
      { ref: 'a2', lawTitle: '虚构道路交通安全法实施条例', article: '1', edition: '2024', text: '第一条 虚构道路通行安全实施细则。' },
    ],
    models: [
      { modelId: 'M.impl', lawTitle: '虚构道路交通安全法实施条例', article: '2', text: '道路通行细则模型' },
      { modelId: 'M.main', lawTitle: '虚构道路交通安全法', article: '2', text: '道路通行主法模型' },
    ],
  });
  const sub = await scan.search({ query: '道路', lawTitle: '虚构道路交通安全法', scope: 'all' });
  assert.equal(sub.articleHits.length, 2, '默认子串匹配应包含实施条例');
  const exact = await scan.search({ query: '道路', lawTitle: '虚构道路交通安全法', exactLawTitle: true, scope: 'all' });
  assert.equal(exact.articleHits.length, 1);
  assert.equal(exact.modelHits.length, 1);
  assert.ok(exact.articleHits.every((h) => h.lawTitle === '虚构道路交通安全法'));
  assert.ok(exact.modelHits.every((h) => h.modelId === 'M.main'));
  await assert.rejects(() => scan.search({ query: '道路', exactLawTitle: true }), /lawTitle/);

  const mockExec = async (sql, params) => {
    if (sql.includes('pack_info')) return params[0] === 'schemaVersion' ? [{ v: String(FTS5_DDL_VERSION) }] : [{ v: 'c1' }];
    return [
      { ref: 'r1', lawTitle: '虚构道路交通安全法', article: '1', edition: '', content: '第一条 道路通行规定', rank: -1 },
      { ref: 'r2', lawTitle: '虚构道路交通安全法实施条例', article: '1', edition: '', content: '第一条 道路通行实施细则', rank: -1.5 },
    ];
  };
  const fts = new SqliteFts5Engine({ modelsExecutor: mockExec, articlesExecutor: mockExec, expectedUpstreamCommit: 'c1' });
  const ftsSub = await fts.search({ query: '道路', lawTitle: '虚构道路交通安全法', scope: 'articles' });
  assert.equal(ftsSub.articleHits.length, 2);
  const ftsExact = await fts.search({ query: '道路', lawTitle: '虚构道路交通安全法', exactLawTitle: true, scope: 'articles' });
  assert.equal(ftsExact.articleHits.length, 1);
  assert.equal(ftsExact.articleHits[0].ref, 'r1');
  await assert.rejects(() => fts.search({ query: '道路', exactLawTitle: true }), /lawTitle/);
});

function makeMemSource(files) {
  return {
    name: `mem-${Math.random().toString(36).slice(2)}`,
    async readBytes(rel) {
      const v = files[rel];
      if (!v) throw new Error(`missing ${rel}`);
      return typeof v === 'string' ? new TextEncoder().encode(v) : v;
    },
    async readJson(rel) {
      const v = files[rel];
      if (!v) throw new Error(`missing ${rel}`);
      return JSON.parse(typeof v === 'string' ? v : new TextDecoder().decode(v));
    },
  };
}

test('loadLawBasisPack 适配器：SHA-256 fail-closed、篡改拒绝后失败清缓存可重试、缺包抛专用错误码', async () => {
  const rel = 'model-data/law-basis.json';
  const goodText = `${JSON.stringify(makeWirePack())}\n`;
  const goodBytes = new TextEncoder().encode(goodText);
  const goodHash = sha256Hex(goodBytes);
  clearLawBasisPackCache();

  const files = {
    [rel]: goodBytes,
    'model-data/resource-hashes.json': JSON.stringify({ hashes: { [rel]: goodHash } }),
  };
  const ok = await loadLawBasisPack({ resources: makeMemSource(files) });
  assert.ok(ok.byLawTitle.has('虚构安全管理条例'));

  // 篡改字节 + 不匹配哈希 → fail-closed；恢复正确文件后同 source 名重试能成功（失败已清缓存）
  const badFiles = { ...files, [rel]: `${goodText}\n` };
  const badSrc = makeMemSource(badFiles);
  await assert.rejects(() => loadLawBasisPack({ resources: badSrc }), /SHA-256 校验失败/);
  const fixedSrc = makeMemSource(files);
  fixedSrc.name = badSrc.name;
  const recovered = await loadLawBasisPack({ resources: fixedSrc });
  assert.ok(recovered.byLawTitle.has('虚构安全管理条例'));

  const missingSrc = makeMemSource({});
  await assert.rejects(
    () => loadLawBasisPack({ resources: missingSrc }),
    (e) => e instanceof LawBasisPackUnavailableError && e.code === 'LAW_BASIS_PACK_UNAVAILABLE',
  );
});

test('真实构建产物 law-basis.json：哈希锁定、upstreamCommit 一致、全部建议补查参数在真语料非空且不串法、includeGuidance=false 零差异', async () => {
  const rel = 'model-data/law-basis.json';
  assert.ok(fs.existsSync(path.join(PUBLIC_DIR, rel)), '缺少 model-data/law-basis.json（请先 npm run build:models）');
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/upstream.json'), 'utf8'));
  const hashes = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'model-data/resource-hashes.json'), 'utf8')).hashes;
  assert.equal(sha256Hex(fs.readFileSync(path.join(PUBLIC_DIR, rel))), hashes[rel], 'law-basis.json 必须纳入哈希清单且一致');

  const resources = new LocalFsSource(PUBLIC_DIR);
  const index = await loadLawBasisPack({ resources });
  assert.equal(index.upstreamCommit, cfg.commit);
  assert.ok(index.stats.statutoryBasisLinks > 0, '当前上游应有可精确对齐的明文制定依据链接');
  assert.equal(index.stats.followupResolvedLinks, index.stats.statutoryBasisLinks, '当前上游已精确对齐的明文依据均应有非空补查参数');

  const { loadSearchTextPacks } = await import('../../adapters/search-text-packs.ts');
  const packs = await loadSearchTextPacks({ resources });
  const engine = new ScanSearchEngine(packs);

  let checked = 0;
  for (const law of index.byLawTitle.values()) {
    for (const sb of law.statutoryBasis) {
      if (!sb.suggestedCall) continue;
      const sc = sb.suggestedCall;
      const r = await engine.search(sc);
      assert.ok(r.articleHits.length + r.modelHits.length > 0, `补查参数须非空：${JSON.stringify(sc)}`);
      assert.ok(r.articleHits.every((h) => h.lawTitle === sc.lawTitle), `补查法条不得混入子串同名实施条例：${sc.lawTitle}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 30, `应验证较多明文依据补查项，实得 ${checked}`);

  // 场景固定建议词在真语料下全部非空
  for (const q of ['处罚', '许可', '强制']) {
    const g = computeSearchGuidance({ query: q, articleHits: [], modelHits: [], pack: index });
    const scItems = g.filter((x) => x.kind === 'scenario');
    assert.ok(scItems.length > 0, `场景「${q}」应有建议`);
    for (const it of scItems) {
      const r = await engine.search(it.suggestedCall);
      assert.ok(r.articleHits.length + r.modelHits.length > 0, `场景建议词须非空：${JSON.stringify(it.suggestedCall)}`);
    }
  }

  // 端到端真实检索：搜「道路交通安全法实施条例」应触发《道路交通安全法》明文制定依据
  const raw = await engine.search({ query: '道路交通安全法实施条例', limit: 20 });
  const withG = applySearchGuidance({ query: '道路交通安全法实施条例' }, raw, index);
  assert.ok(withG.guidance.some((g) => g.kind === 'statutory-basis' && g.targetLawTitle === '中华人民共和国道路交通安全法'));
  const offG = applySearchGuidance({ query: '道路交通安全法实施条例', includeGuidance: false }, raw, index);
  assert.equal(Object.prototype.hasOwnProperty.call(offG, 'guidance'), false);
});
