import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installAgentIntegration as install, planInstall, planUninstall,
  uninstallAgentIntegration as uninstall, runInstallCli } from '../../cli/install.mjs';

function setup(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-claude-'));
  const old = ['SIZHI_CONFIG_DIR', 'SIZHI_INSTALL_HOME', 'APPDATA', 'XDG_CONFIG_HOME'].map(k => [k, process.env[k]]);
  Object.assign(process.env, { SIZHI_CONFIG_DIR: path.join(homeDir, 'prefs'), SIZHI_INSTALL_HOME: homeDir,
    APPDATA: path.join(homeDir, 'roaming'), XDG_CONFIG_HOME: path.join(homeDir, '.config') });
  t.after(() => {
    for (const [k, value] of old) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    fs.rmSync(homeDir, { recursive: true, force: true });
  });
  const target = (agent, extra) => ({ scope: 'user', homeDir, agent, optionalMcp: true,
    executablePath: path.join(homeDir, 'sizhi'), ...extra });
  return { homeDir, target };
}
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));

test('Claude 新旧三个名称共用一份 Skill 回执，旧名称卸载不会留下虚假安装', t => {
  const { target } = setup(t);
  const a = install(target('claude-code'));
  const b = install(target('claude-desktop'));
  assert.equal(a.skillDir, b.skillDir);
  assert.equal(a.receiptPath, b.receiptPath);
  assert.equal(b.changed, false);
  assert.equal(install(target('claude')).receiptPath, a.receiptPath);
  assert.equal(fs.existsSync(a.configPath), false);
  assert.equal(fs.existsSync(b.configPath), false);
  assert.equal(Object.keys(read(a.receiptPath).skillFiles).length, 4);
  assert.equal(uninstall(target('claude-desktop')).removedFiles.length, 4);
  assert.equal(fs.existsSync(a.receiptPath), false);
  assert.equal(planUninstall(target('claude-code')).hasReceipt, false);
});

test('Claude 共享安装和两个 MCP 分开管理，卸载具体客户端只动该 MCP', t => {
  const { target } = setup(t);
  const shared = install(target('claude'));
  const code = install(target('claude-code', { withMcp: true }));
  const desktop = install(target('claude-desktop', { withMcp: true }));
  for (const client of [code, desktop]) {
    assert.deepEqual(read(client.receiptPath).skillFiles, {});
    assert.notEqual(client.receiptPath, shared.receiptPath);
    assert.ok(read(client.configPath).mcpServers.sizhi);
  }
  assert.notEqual(code.configPath, desktop.configPath);
  const removed = uninstall(target('claude-desktop'));
  assert.equal(removed.removedEntry, true);
  assert.equal(removed.removedFiles.length, 0);
  assert.equal(fs.existsSync(desktop.receiptPath), false);
  assert.ok(read(code.configPath).mcpServers.sizhi);
  assert.ok(fs.existsSync(path.join(shared.skillDir, 'SKILL.md')));
  assert.equal(uninstall(target('claude')).removedFiles.length, 4);
  assert.ok(read(code.configPath).mcpServers.sizhi);
  assert.equal(uninstall(target('claude-code', { skipSkill: true })).removedEntry, true);
});

test('旧回执按目录合并，预览不落盘，保留独立 MCP 和手工修改', t => {
  const { target } = setup(t);
  const first = install(target('claude'));
  const original = read(first.receiptPath);
  const code = install(target('claude-code', { skipSkill: true }));
  const desk = planInstall(target('claude-desktop', { withMcp: true }));
  const legacy = [code.configPath, desk.configPath].map(f => f + '.sizhi-install.json');
  fs.writeFileSync(legacy[0], JSON.stringify({ ...read(code.receiptPath), skillFiles: original.skillFiles, skillDir: original.skillDir }));
  fs.mkdirSync(path.dirname(legacy[1]), { recursive: true });
  fs.writeFileSync(legacy[1], JSON.stringify({ ...original, configPath: desk.configPath }));
  fs.unlinkSync(first.receiptPath);
  const raw = legacy.map(f => fs.readFileSync(f, 'utf8'));
  assert.ok(planInstall(target('claude')).receiptFound);
  assert.ok(planUninstall(target('claude-desktop')).hasReceipt);
  assert.deepEqual(legacy.map(f => fs.readFileSync(f, 'utf8')), raw);
  assert.equal(fs.existsSync(first.receiptPath), false);
  install(target('claude'));
  assert.equal(fs.existsSync(legacy[1]), false);
  assert.deepEqual(read(legacy[0]).skillFiles, {});
  assert.ok(read(code.configPath).mcpServers.sizhi);
  const edited = path.join(first.skillDir, 'SKILL.md');
  fs.appendFileSync(edited, '本地补充');
  const result = uninstall(target('claude'));
  assert.equal(result.removedFiles.length, 3);
  assert.equal(result.keptCount, 1);
  assert.ok(fs.readFileSync(edited, 'utf8').endsWith('本地补充'));
  assert.deepEqual(Object.keys(read(first.receiptPath).skillFiles), ['SKILL.md']);
});

test('Claude 仅选装 MCP 时区分客户端，脚本要求指定，交互选择 Desktop', async t => {
  const { target, homeDir } = setup(t);
  const args = ['--scope', 'user', '--agent', 'claude', '--with-mcp', '--executable', path.join(homeDir, 'sizhi')];
  const io = { isTTY: false, stdout: { write() {} }, stderr: { write() {} } };
  assert.equal(await runInstallCli([...args, '--yes'], 'install', io), 1);
  assert.deepEqual(fs.readdirSync(homeDir), []);
  const answers = ['2', 'n', 'y'];
  assert.equal(await runInstallCli(args, 'install', { ...io, isTTY: true, ask: () => answers.shift() }), 0);
  assert.equal(answers.length, 0);
  assert.ok(fs.existsSync(planInstall(target('claude-desktop')).configPath));
  assert.equal(fs.existsSync(planInstall(target('claude-code')).configPath), false);
});

test('Claude 在用户级和项目级分开管理，交互选装后才选择终端', async t => {
  const { homeDir, target } = setup(t);
  const project = path.join(homeDir, 'project');
  const projectTarget = target('claude', { scope: 'project', projectDir: project });
  const local = install(projectTarget);
  assert.equal(planInstall({ ...projectTarget, agent: 'claude-desktop' }).receiptPath, local.receiptPath);
  assert.equal(local.skillDir, path.join(project, '.claude', 'skills', 'legal-verifier'));
  const prompts = [], answers = ['y', '1', 'n', 'y'];
  const io = { isTTY: true, stdout: { write() {} }, stderr: { write() {} },
    ask(question) { prompts.push(question); return answers.shift(); } };
  const args = ['--scope', 'user', '--agent', 'claude', '--executable', path.join(homeDir, 'sizhi')];
  assert.equal(await runInstallCli(args, 'install', io), 0);
  assert.equal(prompts.length, 4);
  assert.match(prompts[0], /额外注册 MCP/);
  assert.match(prompts[1], /序号/);
  assert.ok(fs.existsSync(path.join(homeDir, '.claude.json')));
  assert.equal(fs.existsSync(path.join(project, '.mcp.json')), false);
  assert.equal(uninstall(projectTarget).removedFiles.length, 4);
  assert.ok(fs.existsSync(path.join(homeDir, '.claude', 'skills', 'legal-verifier', 'SKILL.md')));
});

test('只操作 MCP 不改动共享 Skill 回执，预览旧名称不创建记录', t => {
  const { target } = setup(t);
  const shared = install(target('claude'));
  const before = fs.readFileSync(shared.receiptPath, 'utf8');
  const specific = target('claude-desktop', { skipSkill: true });
  const client = install(specific);
  assert.equal(fs.readFileSync(shared.receiptPath, 'utf8'), before);
  assert.equal(uninstall(specific).removedEntry, true);
  assert.equal(fs.readFileSync(shared.receiptPath, 'utf8'), before);
  assert.equal(fs.existsSync(client.receiptPath), false);
  assert.equal(planInstall(target('claude-desktop')).receiptFound, true);
  assert.equal(fs.existsSync(client.receiptPath), false);
});
