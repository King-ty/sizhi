import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installAgentIntegration as install, planInstall, planUninstall,
  runInstallCli, uninstallAgentIntegration as uninstall } from '../../cli/install.mjs';

function setup(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-discovery-'));
  const projectDir = path.join(homeDir, 'project');
  const old = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = path.join(homeDir, 'prefs');
  t.after(() => {
    if (old === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = old;
    fs.rmSync(homeDir, { recursive: true, force: true });
  });
  const base = { scope: 'project', homeDir, projectDir, optionalMcp: true,
    processEnv: {}, executablePath: path.join(homeDir, 'sizhi') };
  const args = ['--scope', 'project', '--project-dir', projectDir];
  return { base, args };
}
const exists = fs.existsSync;

test('只有 Skill 也能按回执升级、预览和卸载，不选择其他客户端的外部配置', t => {
  const { base } = setup(t);
  const cursor = install({ ...base, agent: 'cursor' });
  assert.equal(exists(cursor.configPath), false);
  const elsewhere = install({ ...base, agent: 'vscode', scope: 'user' });
  const foreign = path.join(base.projectDir, '.mcp.json');
  fs.writeFileSync(foreign, '{"other":true}');
  assert.equal(planInstall(base).receiptPath, cursor.receiptPath);
  assert.equal(planUninstall(base).receiptPath, cursor.receiptPath);
  assert.ok(exists(cursor.receiptPath));
  assert.equal(uninstall(base).removedFiles.length, 4);
  assert.equal(exists(cursor.receiptPath), false);
  assert.ok(exists(elsewhere.receiptPath));
  assert.equal(fs.readFileSync(foreign, 'utf8'), '{"other":true}');
});

test('多个已装 Skill 须选择一个，脚本和取消零改动，交互只卸载所选目录', async t => {
  const { base, args } = setup(t);
  const first = install({ ...base, agent: 'cursor' });
  const second = install({ ...base, agent: 'vscode' });
  assert.throws(() => planInstall(base), e => e.code === 'SIZHI_AMBIGUOUS_AGENT' && e.candidates.length === 2);
  const answers = ['', '2', 'y'];
  const io = { isTTY: true, ask: () => answers.shift(), stdout: { write() {} }, stderr: { write() {} } };
  assert.equal(await runInstallCli([...args, '--yes'], 'uninstall', io), 1);
  assert.equal(await runInstallCli(args, 'uninstall', io), 1);
  assert.ok(exists(first.receiptPath) && exists(second.receiptPath));
  assert.equal(await runInstallCli(args, 'uninstall', io), 0);
  assert.equal(answers.length, 0);
  assert.ok(exists(first.receiptPath));
  assert.equal(exists(second.receiptPath), false);
});

test('共享 Skill 与旧回执只计一次，不采信损坏或被挪用的记录', t => {
  const { base } = setup(t);
  const skill = install({ ...base, agent: 'claude-code', scope: 'user' });
  const user = { ...base, scope: 'user' };
  const one = planUninstall(user);
  assert.equal(one.receiptPath, skill.receiptPath);
  const legacy = planInstall({ ...user, agent: 'claude-desktop', withMcp: true }).configPath;
  const old = JSON.parse(fs.readFileSync(skill.receiptPath));
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy + '.sizhi-install.json', JSON.stringify({ ...old, configPath: legacy }));
  const moved = path.join(base.homeDir, '.cursor', 'mcp.json.sizhi-install.json');
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.copyFileSync(skill.receiptPath, moved);
  assert.equal(planUninstall(user).receiptPath, one.receiptPath);
  fs.writeFileSync(moved, '{');
  assert.equal(uninstall(user).removedFiles.length, 4);
  assert.equal(fs.readFileSync(moved, 'utf8'), '{');
  assert.equal(exists(legacy + '.sizhi-install.json'), false);
});

test('仅安装 MCP 时使用登记过的客户端，保留未登记的配置文件', t => {
  const { base } = setup(t);
  const known = install({ ...base, agent: 'vscode', skipSkill: true });
  const external = path.join(base.projectDir, '.mcp.json');
  fs.writeFileSync(external, '{}');
  assert.equal(planInstall(base).configPath, known.configPath);
  assert.equal(planInstall(base).skipSkill, true);
  assert.equal(uninstall(base).removedEntry, true);
  assert.equal(exists(known.configPath), false);
  assert.equal(fs.readFileSync(external, 'utf8'), '{}');
});
