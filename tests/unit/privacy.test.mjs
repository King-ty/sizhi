import test from 'node:test';
import assert from 'node:assert/strict';
import { scanText } from '../../scripts/check-source-privacy.mjs';

test('privacy scanner catches personal mac paths and tokens without false positives on clean code', () => {
  const badPath = '/Us' + 'ers/someone/project/file.ts';
  const badToken = 'ghp_' + 'a'.repeat(30);
  assert.equal(scanText(`const p = "${badPath}";`, 'a.ts').some((f) => f.rule === 'personal-mac-path'), true);
  assert.equal(scanText(`token = "${badToken}"`, 'a.ts').some((f) => f.rule === 'github-token'), true);
  assert.equal(scanText('import fs from "node:fs";\nconst x = 1;', 'clean.ts').length, 0);
  assert.equal(scanText('见 LICENSE 文件', 'README.md').length, 0);
});

test('privacy scanner flags .env but allows .env.example', () => {
  assert.equal(scanText('FOO=bar', 'dir/.env')[0]?.rule, 'env-file-present');
  assert.equal(scanText('FOO=', 'dir/.env.example').length, 0);
});

test('documentation ellipsis placeholders do not trigger personal-path rule', () => {
  assert.equal(scanText('严禁写死 `/Us' + 'ers/...` 或 `/Us' + 'ers/<用户名>`', 'AGENTS.md').length, 0);
  assert.equal(scanText('路径 `/Us' + 'ers/zhangsan/work/a.ts`', 'a.md').some((f) => f.rule === 'personal-mac-path'), true);
});
