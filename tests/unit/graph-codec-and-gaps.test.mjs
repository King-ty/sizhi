import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encodeArticleBucket, encodeModelBucket, decodeArticleBucket, decodeModelBucket, hashBucketKey } from '../../lib/graph/codec.ts';
import { ShardedLawGraphEngine, hashGraphPackForCheck, parseGraphPackManifest } from '../../lib/graph/law-graph.ts';
import { formatArticleDisplay } from '../../lib/graph/types.ts';
import { checkGraphGaps } from '../../lib/graph/gaps.ts';

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

const knownModelIds = new Set(['A', 'B', 'M_art1']);

test('图二进制编解码往返一致（中文、长字符串、none role、空数组）与坏文件拒绝、分桶哈希确定性', () => {
  const mItems = [
    { modelId: 'M.alpha', links: [{ edgeKind: 'model-main', targetArticleKey: 'corpus/甲/第001条.md', targetLawTitle: '甲法', targetArticle: '1', role: 'none', roles: ['none'], evidence: '' }] },
    { modelId: 'M.beta', links: [{ edgeKind: 'model-supporting', targetArticleKey: 'corpus/乙/第042条.md', targetLawTitle: '乙法长标题测试用名称甲', targetArticle: '42', role: 'relatedProvision', roles: ['relatedProvision', 'companionNorm'], evidence: '证据片段'.repeat(30) }, { edgeKind: 'scope-note-mention', targetArticleKey: 'external:cn_x#0', targetLawTitle: '外部规范', targetArticle: '0', role: 'none', roles: ['none'], evidence: '' }] },
  ];
  const mEnc = encodeModelBucket(mItems);
  const mDec = decodeModelBucket(mEnc);
  assert.deepEqual([...mDec].map((x) => x.modelId).sort(), ['M.alpha', 'M.beta']);
  const byId = new Map(mDec.map((x) => [x.modelId, x.links]));
  for (const it of mItems) {
    assert.deepEqual([...byId.get(it.modelId)].sort((a, b) => a.targetArticleKey.localeCompare(b.targetArticleKey, 'en')), [...it.links].sort((a, b) => a.targetArticleKey.localeCompare(b.targetArticleKey, 'en')));
  }
  const betaSup = byId.get('M.beta').find((l) => l.edgeKind === 'model-supporting');
  assert.deepEqual(betaSup.roles, ['relatedProvision', 'companionNorm'], '多角色 roles 数组须完整保留');
  assert.deepEqual(Buffer.from(encodeModelBucket(mDec)), Buffer.from(mEnc), '重编码须字节级确定性一致');

  const aItems = [
    { articleKey: 'corpus/甲/第001条.md', lawTitle: '甲法', article: '1', mainModelIds: ['M.alpha'], citesOut: [{ articleKey: 'corpus/乙/第042条.md', article: '42', srcArticle: '1' }], citedBy: [] },
    { articleKey: 'corpus/乙/第042条.md', lawTitle: '乙法长标题测试用名称甲', article: '42', mainModelIds: [], citesOut: [], citedBy: [{ articleKey: 'corpus/甲/第001条.md', article: '1', srcArticle: '42' }] },
  ];
  const aDec = decodeArticleBucket(encodeArticleBucket(aItems));
  const aByKey = new Map(aDec.map((x) => [x.articleKey, x]));
  for (const it of aItems) assert.deepEqual(aByKey.get(it.articleKey), it);

  const good = encodeModelBucket(mItems);
  assert.throws(() => { const b = good.slice(); b[0] = 0; decodeModelBucket(b); }, /magic/);
  assert.throws(() => { const b = good.slice(); b[4] = 99; decodeModelBucket(b); }, /版本/);
  assert.throws(() => decodeModelBucket(good.subarray(0, good.length - 3)), /截断|越界/);
  assert.throws(() => { const b = new Uint8Array(good.length + 2); b.set(good); decodeModelBucket(b); }, /多余尾部字节/);
  assert.throws(() => decodeArticleBucket(encodeModelBucket(mItems)), /法条分桶/);

  for (const k of ['abc', '模型A', 'corpus/x.md']) {
    const h = hashBucketKey(k, 64);
    assert.ok(Number.isInteger(h) && h >= 0 && h < 64);
    assert.equal(h, hashBucketKey(k, 64));
  }
});

test('ShardedLawGraphEngine 只按需拉取目标桶、缓存不重复拉取、SHA-256 篡改 fail-closed、dataBase 前缀拼接与环路径不死循环', async () => {
  const modelEntries = [
    { modelId: 'model-x', links: [{ edgeKind: 'model-main', targetArticleKey: 'A1', targetLawTitle: '甲', targetArticle: '1', role: 'none', evidence: '' }] },
    { modelId: 'model-y', links: [] },
  ];
  const articleEntries = [
    { articleKey: 'A1', lawTitle: '甲', article: '1', mainModelIds: ['model-x'], citesOut: [{ articleKey: 'A2', article: '2' }], citedBy: [] },
    { articleKey: 'A2', lawTitle: '甲', article: '2', mainModelIds: [], citesOut: [{ articleKey: 'A1', article: '1' }], citedBy: [] },
  ];
  // Place all into bucket of model-x by using bucketCount 1 for deterministic single-bucket assertions, plus 4-bucket lazy check below
  const mBucketIdx = hashBucketKey('model-x', 2);
  const mOtherIdx = 1 - mBucketIdx;
  const otherModelEntries = modelEntries.filter((e) => e.modelId !== 'model-x');
  const bOtherM = encodeModelBucket(otherModelEntries);
  const bThisM = encodeModelBucket(modelEntries.filter((e) => e.modelId === 'model-x'));
  const modelMap = {
    [String(mBucketIdx)]: { file: 'graph-packs/m.bin', sha256: sha256(bThisM), bytes: bThisM.length },
    [String(mOtherIdx)]: { file: 'graph-packs/other.bin', sha256: sha256(bOtherM), bytes: bOtherM.length },
  };
  const artGroups = [[], []];
  for (const it of articleEntries) artGroups[hashBucketKey(it.articleKey, 2)].push(it);
  const artBufs = artGroups.map((g) => encodeArticleBucket(g));
  const articleMap = {};
  artBufs.forEach((buf, i) => { articleMap[String(i)] = { file: `graph-packs/art${i}.bin`, sha256: sha256(buf), bytes: buf.length }; });

  const manifest = { format: 'sizhi-law-graph-packs', version: 2, upstreamCommit: 'c1', bucketCount: 2, modelBuckets: modelMap, articleBuckets: articleMap };
  assert.equal(parseGraphPackManifest(manifest), manifest);
  assert.throws(() => parseGraphPackManifest({ ...manifest, version: 1 }), /版次/);
  const readCalls = [];
  const resources = {
    async readBytes(rel) {
      readCalls.push(rel);
      if (rel === 'model-data/graph-packs/m.bin') return bThisM;
      if (rel === 'model-data/graph-packs/art0.bin') return artBufs[0];
      if (rel === 'model-data/graph-packs/art1.bin') return artBufs[1];
      throw new Error(`不应拉取未触达分片：${rel}`);
    },
  };

  const eng = new ShardedLawGraphEngine({ resources, manifest, sha256HexFn: sha256 });
  const r1 = await eng.getModelLinks(['model-x']);
  assert.equal(r1.get('model-x')[0].targetArticleKey, 'A1');
  assert.ok(readCalls.every((p) => p.startsWith('model-data/')), '分片读取须拼接 dataBase=model-data 前缀');
  assert.ok(!readCalls.includes('model-data/graph-packs/other.bin'), '不得拉取未请求模型所在桶');
  const before = readCalls.length;
  await eng.getModelLinks(['model-x']);
  assert.equal(readCalls.length, before, '已缓存分桶不得重复读取');

  const paths = await eng.findArticlePaths(['A1'], 3, 50);
  assert.ok(paths.length > 0);
  for (const p of paths) {
    assert.equal(new Set(p.pathKeys).size, p.pathKeys.length, '路径内不得有重复节点');
    assert.ok(p.pathKeys.length - 1 <= 3);
  }

  assert.throws(() => hashGraphPackForCheck(new Uint8Array([1, 2]), 'bad', sha256), /SHA-256/);
  const engBad = new ShardedLawGraphEngine({ resources: { ...resources, async readBytes() { return new Uint8Array([1, 2, 3]); } }, manifest, sha256HexFn: sha256 });
  await assert.rejects(() => engBad.getModelLinks(['model-x']), /SHA-256/);
});

test('checkGraphGaps strict/advisory 口径、候选排除输入、弱关系不计严格缺口、截断不影响 strictGapCount/totalGaps', async () => {
  const linksByModel = new Map([
    ['A', [
      { edgeKind: 'model-main', targetArticleKey: 'MainA', targetLawTitle: '主法甲', targetArticle: '1', role: 'none', evidence: '' },
      { edgeKind: 'model-supporting', targetArticleKey: 'T', targetLawTitle: '支撑法', targetArticle: '9', role: 'relatedProvision', evidence: '支撑说明' },
      { edgeKind: 'model-supporting', targetArticleKey: 'external:cn_x#3', targetLawTitle: '外部规范', targetArticle: '3', role: 'companionNorm', evidence: '' },
      { edgeKind: 'scope-note-mention', targetArticleKey: 'W', targetLawTitle: '弱提示法', targetArticle: '2', role: 'none', evidence: '提及第2条' },
    ]],
    ['B', [{ edgeKind: 'model-main', targetArticleKey: 'T', targetLawTitle: '支撑法', targetArticle: '9', role: 'none', evidence: '' }]],
  ]);
  const articles = new Map([
    ['MainA', { articleKey: 'MainA', lawTitle: '主法甲', article: '1', mainModelIds: ['A'], citesOut: [{ articleKey: 'C1', article: '5' }, { articleKey: 'C1', article: '6' }], citedBy: [] }],
    ['T', { articleKey: 'T', lawTitle: '支撑法', article: '9', mainModelIds: ['B', 'B2'], citesOut: [], citedBy: [] }],
    ['W', { articleKey: 'W', lawTitle: '弱提示法', article: '2', mainModelIds: ['W1'], citesOut: [], citedBy: [] }],
    ['C1', { articleKey: 'C1', lawTitle: '引用法', article: '3', mainModelIds: ['C1M'], citesOut: [], citedBy: [] }],
  ]);
  const engine = {
    async getModelLinks(ids) { const m = new Map(); for (const id of ids) m.set(id, linksByModel.get(id) || []); return m; },
    async getArticleNodes(keys) { const m = new Map(); for (const k of keys) if (articles.has(k)) m.set(k, articles.get(k)); return m; },
    async findArticlePaths() { return []; },
  };
  articles.get('T').mainModelIds = ['B', 'B2'];
  const describeModel = async (id) => ({ lawTitle: '支撑法', article: id === 'B' || id === 'B2' ? '9' : '2', summary: '摘要' });

  const r1 = await checkGraphGaps({ modelIds: ['A'], strict: false, limit: 30 }, { knownModelIds, engine, describeModel });
  assert.equal(r1.strictEnabled, false);
  assert.equal(r1.strictOk, null);
  assert.equal(r1.strictGapCount, 1, 'external 目标不计入严格缺口，只有 T 计入');
  const gT = r1.gaps.find((g) => g.targetArticleKey === 'T');
  assert.ok(gT && gT.kind === 'supporting-source' && gT.candidateModels.some((c) => c.modelId === 'B'));
  assert.ok(r1.gaps.some((g) => g.kind === 'scope-note-mention'));

  const r2 = await checkGraphGaps({ modelIds: ['A', 'B'], strict: false }, { knownModelIds, engine, describeModel });
  const gT2 = r2.gaps.find((g) => g.targetArticleKey === 'T');
  assert.ok(!gT2.candidateModels.some((c) => c.modelId === 'B'), '候选必须排除输入已选模型');

  const r3 = await checkGraphGaps({ modelIds: ['A'], strict: true }, { knownModelIds, engine, describeModel });
  assert.equal(r3.strictEnabled, true);
  assert.equal(r3.strictOk, false);
  const r4 = await checkGraphGaps({ modelIds: ['A', 'B'], strict: true }, { knownModelIds, engine, describeModel });
  assert.equal(r4.strictOk, true, '输入已含支撑目标模型时 strictOk=true，即便弱提示仍在');
  assert.ok(r4.gaps.some((g) => g.kind === 'scope-note-mention'), '弱提示缺口在 strict 下仍作提示保留');

  for (const target of [[], [{ ...linksByModel.get('B')[0], targetArticle: '' }],
    [{ ...linksByModel.get('B')[0], targetArticle: '8' }]]) {
    linksByModel.set('B', target);
    const result = await checkGraphGaps({ modelIds: ['A', 'B'], strict: true }, { knownModelIds, engine, describeModel });
    assert.equal(result.strictGapCount, 1, '反向索引和目录条号不能代替定位到同版同条的主条连接');
  }

  // Truncation independence
  const linksMany = [
    { edgeKind: 'model-main', targetArticleKey: 'MainA', targetLawTitle: '主法甲', targetArticle: '1', role: 'none', evidence: '' },
    ...Array.from({ length: 5 }, (_, i) => ({ edgeKind: 'model-supporting', targetArticleKey: `ST${i}`, targetLawTitle: '多支撑法', targetArticle: String(i + 1), role: 'companionNorm', evidence: '' })),
  ];
  const engMany = {
    async getModelLinks() { return new Map([['A', linksMany]]); },
    async getArticleNodes(keys) {
      const m = new Map();
      for (const k of keys) {
        if (/^ST\d$/.test(k)) m.set(k, { articleKey: k, lawTitle: '多支撑法', article: k.slice(2), mainModelIds: [`${k}M1`, `${k}M2`], citesOut: [], citedBy: [] });
      }
      return m;
    },
    async findArticlePaths() { return []; },
  };
  const rMany = await checkGraphGaps({ modelIds: ['A'], strict: true, limit: 2, perGapModelLimit: 1 }, { knownModelIds, engine: engMany });
  assert.equal(rMany.totalGaps, 5);
  assert.equal(rMany.gapCount, 2);
  assert.equal(rMany.truncated, true);
  assert.equal(rMany.strictGapCount, 5, 'strictGapCount 必须按全部未截断缺口统计');
  assert.ok(rMany.gaps.every((g) => g.candidateModels.length <= 1 && g.totalCandidateModels === 2));

  await assert.rejects(() => checkGraphGaps({ modelIds: [] }, { knownModelIds, engine }), /至少需要一个模型/);
});

test('formatArticleDisplay 展示归一化（0 显示为非条文化正文、37_1 显示为第37条之一）', () => {
  assert.equal(formatArticleDisplay('0'), '非条文化正文');
  assert.equal(formatArticleDisplay('37_1'), '第37条之一');
  assert.equal(formatArticleDisplay('42'), '第42条');
  assert.equal(formatArticleDisplay(''), '');
});

test('checkGraphGaps：主法条 citesOut 同一文件内第5条与第6条是不同缺口不合并，且法名标签补齐', async () => {
  const linksByModel = new Map([
    ['A', [
      { edgeKind: 'model-main', targetArticleKey: 'MainA', targetLawTitle: '主法甲', targetArticle: '1', role: 'none', roles: ['none'], evidence: '' },
    ]],
  ]);
  const articles = new Map([
    ['MainA', { articleKey: 'MainA', lawTitle: '主法甲', article: '1', mainModelIds: ['A'], citesOut: [{ articleKey: 'Doc1', article: '5' }, { articleKey: 'Doc1', article: '6' }], citedBy: [] }],
    ['Doc1', { articleKey: 'Doc1', lawTitle: '整编目标法', article: '', mainModelIds: [], citesOut: [], citedBy: [] }],
  ]);
  const engine = {
    async getModelLinks(ids) { const m = new Map(); for (const id of ids) m.set(id, linksByModel.get(id) || []); return m; },
    async getArticleNodes(keys) { const m = new Map(); for (const k of keys) if (articles.has(k)) m.set(k, articles.get(k)); return m; },
    async findArticlePaths() { return []; },
  };
  const r = await checkGraphGaps({ modelIds: ['A'], strict: false }, { knownModelIds, engine });
  const arts = r.gaps.map((g) => g.targetArticle).sort();
  assert.deepEqual(arts, ['5', '6'], '同文件第5条和第6条引用提示必须各自独立成缺口');
  assert.ok(r.gaps.every((g) => g.targetLawTitle === '整编目标法'));
});

test('checkGraphGaps：整编文件模型只继承自己条号(srcArticle)的引用，不继承同文件其它条的引用（防超级假枢纽）', async () => {
  const engine = {
    async getModelLinks() {
      return new Map([['M_art1', [{ edgeKind: 'model-main', targetArticleKey: 'WholeDoc', targetLawTitle: '整编法', targetArticle: '1', role: 'none', roles: ['none'], evidence: '' }]]]);
    },
    async getArticleNodes(keys) {
      const m = new Map();
      const all = new Map([
        ['WholeDoc', { articleKey: 'WholeDoc', lawTitle: '整编法', article: '', mainModelIds: ['M_art1'], citesOut: [{ articleKey: 'T5', article: '5', srcArticle: '1' }, { articleKey: 'T6', article: '6', srcArticle: '2' }], citedBy: [] }],
        ['T5', { articleKey: 'T5', lawTitle: '目标法', article: '5', mainModelIds: [], citesOut: [], citedBy: [] }],
        ['T6', { articleKey: 'T6', lawTitle: '目标法', article: '6', mainModelIds: [], citesOut: [], citedBy: [] }],
      ]);
      for (const k of keys) if (all.has(k)) m.set(k, all.get(k));
      return m;
    },
    async findArticlePaths() { return []; },
  };
  const r = await checkGraphGaps({ modelIds: ['M_art1'] }, { knownModelIds, engine });
  assert.ok(r.gaps.some((g) => g.targetArticleKey === 'T5'), '第1条自己的引用必须出现');
  assert.ok(!r.gaps.some((g) => g.targetArticleKey === 'T6'), '同文件第2条的引用不得算到第1条模型头上');
});

test('目录中无边、无效 ID 与图资源失败互相区分，不能因无边误拒或因无效 ID 通过', async () => {
  const received = [];
  const engine = {
    async getModelLinks(ids) { received.push(ids); return new Map(); },
    async getArticleNodes() { return new Map(); },
  };
  const ok = await checkGraphGaps({ modelIds: ['B'], strict: true }, { knownModelIds, engine });
  assert.deepEqual(ok.checkedModelIds, ['B']);
  assert.equal(ok.complete, true);
  assert.equal(ok.strictOk, true);

  const missing = await checkGraphGaps({ modelIds: ['BX', 'B', 'BX'], strict: true }, { knownModelIds, engine });
  assert.equal(missing.strictGapCount, 0);
  assert.equal(missing.strictOk, false);
  assert.equal(missing.complete, false);
  assert.equal(missing.inputModelCount, 2);
  assert.deepEqual(missing.invalidModelIds, ['BX']);
  assert.deepEqual(received, [['B'], ['B']]);
  await assert.rejects(checkGraphGaps({ modelIds: ['A'], strict: true }, {
    knownModelIds,
    engine: { ...engine, async getModelLinks() { throw new Error('图分包损坏'); } },
  }), /图分包损坏/);
});
