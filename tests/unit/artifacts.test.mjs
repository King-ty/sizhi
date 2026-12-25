import test from 'node:test';
import assert from 'node:assert/strict';
import { validateArchiveEntriesList } from '../../scripts/fetch-artifacts.mjs';

test('产物压缩包成员路径白名单校验：拒绝绝对路径与 .. 穿越与非预期目录', () => {
  assert.doesNotThrow(() => validateArchiveEntriesList(['model-data/manifest.json', 'wasm/bridge_models.wasm']));
  assert.throws(() => validateArchiveEntriesList(['../../evil.sh']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList(['/etc/passwd']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList(['model-data/../../evil']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList(['.github/workflows/evil.yml']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList([]), /为空/);
});
