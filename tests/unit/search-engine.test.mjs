import test from 'node:test';
import assert from 'node:assert/strict';
import { chineseNumeralToInt, normalizeArticleNumbers, normalizeSearchText, splitQueryTerms } from '../../lib/search/normalize.ts';
import { ScanSearchEngine } from '../../lib/search/scan-engine.ts';
import { bigramTokens, ftsMatchExpressionFromQuery, FTS5_DDL_VERSION, SqliteFts5Engine } from '../../lib/search/sqlite-fts5-engine.ts';

test('中文条号数字解析与检索归一化（十百千两/阿拉伯数字互转一致、空白忽略）', () => {
  assert.equal(chineseNumeralToInt('四十二'), 42);
  assert.equal(chineseNumeralToInt('一百零五'), 105);
  assert.equal(chineseNumeralToInt('一千二百三十四'), 1234);
  assert.equal(chineseNumeralToInt('两百'), 200);
  assert.equal(chineseNumeralToInt('42'), 42);
  assert.equal(chineseNumeralToInt('xyz'), null);
  assert.equal(normalizeArticleNumbers('第四十二条'), '第42条');
  assert.equal(normalizeArticleNumbers('第一百零五条'), '第105条');
  assert.equal(normalizeArticleNumbers('第42条'), '第42条');
  assert.equal(normalizeSearchText(' 第 四十二 条　Ban '), '第42条ban');
  assert.deepEqual(splitQueryTerms('哺乳  假期'), ['哺乳', '假期']);
  assert.throws(() => splitQueryTerms('   '), /不能为空/);
});

test('ScanSearchEngine：虚构语料子串命中、多词 AND、scope/lawTitle/limit/offset、确定排序、matchReason、大小写无关、空查询报错', async () => {
  const engine = new ScanSearchEngine({
    articles: [
      { ref: 'f1.md', lawTitle: '虚构哺乳保护条例', article: '5', edition: '2024-01-01', text: '第五条 用人单位应当给予哺乳期女职工每天一小时哺乳时间。' },
      { ref: 'f2.md', lawTitle: '虚构安全条例', article: '42', edition: '2024-01-01', text: '第四十二条 安全生产工作应当以人为本，Alpha 指标达标。' },
      { ref: 'f3.md', lawTitle: '虚构安全条例', article: '43', edition: '2024-01-01', text: '第四十三条 其他一般条款不涉及特定关键词。' },
    ],
    models: [
      { modelId: 'M.a', lawTitle: '虚构哺乳保护条例', article: '5', text: '哺乳假期计算规则结论' },
      { modelId: 'M.b', lawTitle: '虚构安全条例', article: '42', text: 'Alpha 参数校验与安全规则' },
    ],
  });

  const r1 = await engine.search({ query: '哺乳' });
  assert.equal(r1.engine, 'scan');
  assert.ok(r1.articleHits.length >= 1);
  assert.ok(r1.articleHits[0].matchReason.length > 0);
  assert.ok(r1.articleHits.some((h) => h.snippet.includes('哺乳')));

  const rAnd = await engine.search({ query: '哺乳 时间' });
  assert.ok(rAnd.articleHits.every((h) => h.lawTitle.includes('哺乳') || h.snippet.includes('时间')));
  assert.equal((await engine.search({ query: '哺乳 不存在词xyz' })).articleHits.length, 0);

  assert.equal((await engine.search({ query: '哺乳', scope: 'articles' })).modelHits.length, 0);
  assert.equal((await engine.search({ query: '哺乳', scope: 'models' })).articleHits.length, 0);
  const rLaw = await engine.search({ query: '条例', lawTitle: '安全条例' });
  assert.ok(rLaw.articleHits.every((h) => h.lawTitle.includes('安全条例')));
  const rPage1 = await engine.search({ query: '条例', scope: 'articles', limit: 1, offset: 0 });
  const rPage2 = await engine.search({ query: '条例', scope: 'articles', limit: 1, offset: 1 });
  assert.equal(rPage1.articleHits.length, 1);
  assert.equal(rPage2.articleHits.length, 1);
  assert.notEqual(rPage1.articleHits[0].ref, rPage2.articleHits[0].ref);

  const rCase1 = await engine.search({ query: 'alpha', scope: 'articles' });
  const rCase2 = await engine.search({ query: 'ALPHA', scope: 'articles' });
  assert.equal(rCase1.articleHits.length, 1);
  assert.deepEqual(rCase1.articleHits, rCase2.articleHits);
  await assert.rejects(() => engine.search({ query: '   ' }), /不能为空/);
});

test('bigram 分词与 FTS5 MATCH 表达式（防注入双引号转义、中文条号统一）', () => {
  assert.ok(bigramTokens('哺乳假期').includes('哺乳'));
  assert.equal(bigramTokens('第四十二条').join(' '), bigramTokens('第42条').join(' '));
  const inj = ftsMatchExpressionFromQuery("' OR 1=1 --");
  assert.ok(!inj.includes("' OR 1=1"), inj);
  assert.ok(inj.startsWith('"'));
});

test('SqliteFts5Engine：参数化 ? 绑定 MATCH、lawTitle 绑定转义、字段映射、版本不一致 fail-closed、空查询抛错', async () => {
  const calls = [];
  const articlesExec = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('pack_info')) {
      if (params[0] === 'schemaVersion') return [{ v: String(FTS5_DDL_VERSION) }];
      if (params[0] === 'upstreamCommit') return [{ v: 'commit-expected' }];
    }
    return [{ ref: 'f1.md', lawTitle: '虚构劳动法', article: '5', edition: '2024', content: '第五条 哺乳假每天一小时', rank: -2.5 }];
  };
  const modelsExec = async (sql, params) => {
    if (sql.includes('pack_info')) {
      if (params[0] === 'schemaVersion') return [{ v: String(FTS5_DDL_VERSION) }];
      return [{ v: 'commit-expected' }];
    }
    return [{ ref: 'M1', lawTitle: '虚构劳动法', article: '5', edition: '', content: '哺乳假模型结论', rank: -1.2 }];
  };
  const eng = new SqliteFts5Engine({ modelsExecutor: modelsExec, articlesExecutor: articlesExec, expectedUpstreamCommit: 'commit-expected' });
  const r = await eng.search({ query: '哺乳', lawTitle: '劳动', scope: 'all' });
  const matchCall = calls.find((c) => c.sql.includes('MATCH ?'));
  assert.ok(matchCall, '必须使用参数化 MATCH ? 绑定');
  assert.equal(matchCall.params[0], '"哺乳"');
  assert.ok(matchCall.params.includes('%劳动%'), 'lawTitle 过滤须走 ? 参数绑定');
  assert.equal(r.engine, 'sqlite-fts5');
  assert.equal(r.articleHits[0].ref, 'f1.md');
  assert.equal(r.modelHits[0].modelId, 'M1');

  const injRes = await eng.search({ query: "' OR 1=1 --", lawTitle: "100%_\\", scope: 'articles' });
  assert.equal(injRes.engine, 'sqlite-fts5');
  const injCalls = calls.filter((c) => c.sql.includes('WHERE'));
  // The cross-article fallback may issue an additional paged read of meta.
  assert.ok(injCalls.every(c => !c.sql.includes('1=1') && !c.sql.includes('100%_')));
  const lastCall = injCalls.filter(c => c.sql.includes('MATCH ?') || c.sql.includes('LIKE ?')).at(-1);
  assert.ok(lastCall.sql.includes('MATCH ?') || lastCall.sql.includes('LIKE ?'), '注入型输入只能作为 ? 参数值传入，不得拼接进 SQL 语法');
  assert.ok(!lastCall.sql.includes('1=1'), 'SQL 语句文本中绝不允许出现用户注入片段');
  assert.ok(lastCall.params.some((p) => typeof p === 'string' && p.includes('100\\%\\_\\\\')), 'lawTitle LIKE 参数须转义 %/_ 与反斜杠');
  await assert.rejects(() => eng.search({ query: '' }), /不能为空/);

  const badExec = async (sql, params) => {
    if (sql.includes('pack_info')) {
      return params[0] === 'schemaVersion' ? [{ v: String(FTS5_DDL_VERSION) }] : [{ v: 'commit-OTHER' }];
    }
    return [];
  };
  const badEng = new SqliteFts5Engine({ modelsExecutor: badExec, articlesExecutor: badExec, expectedUpstreamCommit: 'commit-expected' });
  await assert.rejects(() => badEng.search({ query: '哺乳' }), /不一致/);
});
