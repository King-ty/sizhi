import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { diffChars, extractQuoteCandidates, matchQuoteText } from '../../lib/verify/quick.ts';
import { normWs } from '../../lib/verify/text.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function loadBundle() {
  const p = path.join(ROOT, 'public/model-data/corpus-bundle.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

test('diffChars 满足重组不变量（删 add 得原文，删 del 得目标文）', () => {
  const a = '行政机关应当自受理之日起三十日内作出决定';
  const b = '行政机关应当自受理行政许可申请之日起二十日内作出决定';
  const segs = diffChars(a, b);
  assert.equal(segs.filter((s) => s.type !== 'add').map((s) => s.text).join(''), a);
  assert.equal(segs.filter((s) => s.type !== 'del').map((s) => s.text).join(''), b);
  assert.ok(segs.some((s) => s.type === 'del' || s.type === 'add'));
});

test('法条速查：真实原文命中 hit，漏「不」或改天数标 miss/partial 并给出原文参考', () => {
  const bundle = loadBundle();
  const hit = matchQuoteText('行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定', bundle);
  assert.equal(hit.status, 'hit');
  assert.ok(hit.matchedFile.endsWith('.md'));

  const wrong = matchQuoteText('行政机关应当自受理行政许可申请之日起三十日内作出行政许可决定', bundle);
  assert.notEqual(wrong.status, 'hit');
  assert.ok(wrong.referenceSnippet && wrong.referenceSnippet.length > 10);
  assert.ok(wrong.matchedFile);

  assert.equal(matchQuoteText('   ', bundle).status, 'empty');
});

test('中文段落引文提取去重并识别引号与带条号句子', () => {
  const para = '有观点称“行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定”。另外《行政许可法》第四十二条也规定了期限。短句「太短」忽略。';
  const cands = extractQuoteCandidates(para);
  assert.ok(cands.length >= 1);
  assert.ok(cands.some((c) => c.includes('二十日内')));
});

test('Skill 自带示例文件用 CLI 真跑 WASM 模型得到 verified（退出码 0）', () => {
  const examplePath = path.join(ROOT, 'skills/legal-verifier/examples/claim.example.json');
  const r = spawnSync(process.execPath, [
    '--experimental-strip-types', '--no-warnings',
    path.join(ROOT, 'cli/verify.mjs'), 'verify', examplePath, '--compact',
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.overall, 'verified', JSON.stringify(rep.feedbackForAgent));
  assert.ok(rep.counts.pass >= 4);
});

test('normWs 对全角空格与普通空白一致处理', () => {
  assert.equal(normWs('　第 四十二条\u00a0'), '第四十二条');
});
